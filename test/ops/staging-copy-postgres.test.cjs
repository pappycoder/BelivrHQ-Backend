const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { PROJECTS, KEY_NAMES, makePlan, execute } = require('../../scripts/ops/staging-copy.cjs');
const { createDriver } = require('../../scripts/ops/staging-copy-driver.cjs');
test(
  'full snapshot, Auth/password preservation, file ownership, public ACLs and real PostgreSQL restore',
  { skip: process.env.RUN_STAGING_COPY_PG_TESTS !== '1', timeout: 120000 },
  async () => {
    const clients = [];
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'belivrhq-stage-pg-')),
      bin = process.env.OPS_TEST_PG_BIN || '/usr/lib/postgresql/18/bin',
      data = path.join(root, 'data');
    let started = false;
    const local = (program, args) => {
      const r = spawnSync(path.join(bin, program), args, { encoding: 'utf8', timeout: 30000 });
      assert.equal(r.status, 0, `${program} fixture failed`);
      return r.stdout;
    };
    try {
      local('initdb', [
        '-D',
        data,
        '-A',
        'trust',
        '-U',
        'fixture_admin',
        '--no-locale',
        '-E',
        'UTF8',
      ]);
      local('pg_ctl', [
        '-D',
        data,
        '-l',
        path.join(root, 'postgres.log'),
        '-o',
        `-k ${root} -h ''`,
        '-w',
        'start',
      ]);
      started = true;
      const { Client } = require('pg');
      const dbName = { legacy: 'source_test', live: 'live_test', staging: 'staging_test' };
      const client = async (role, readonly = false) => {
        const c = new Client({
          host: root,
          user: role === 'bootstrap' ? 'fixture_admin' : 'postgres',
          database: dbName[role] || 'postgres',
          options: readonly ? '-c default_transaction_read_only=on' : '',
        });
        c.on('error', () => {});
        await c.connect();
        clients.push(c);
        return c;
      };
      let admin = await client('bootstrap');
      await admin.query('CREATE ROLE postgres SUPERUSER LOGIN');
      await admin.query('CREATE ROLE anon');
      for (const name of Object.values(dbName))
        await admin.query(`CREATE DATABASE ${name} OWNER postgres`);
      await admin.end();
      require('ts-node').register({
        transpileOnly: true,
        project: path.resolve(__dirname, '../../tsconfig.seed.json'),
      });
      const { encryptStored } = require('../../src/config/stored-encryption.ts');
      const users = {
          legacy: crypto.randomUUID(),
          live: crypto.randomUUID(),
          staging: crypto.randomUUID(),
        },
        files = { legacy: new Map(), live: new Map(), staging: new Map() };
      for (const role of Object.keys(PROJECTS)) {
        const c = await client(role);
        await c.query(
          `CREATE SCHEMA auth;CREATE TABLE auth.schema_migrations(version text PRIMARY KEY);INSERT INTO auth.schema_migrations VALUES ('provider-version');CREATE TABLE auth.users(id uuid PRIMARY KEY,encrypted_password text);CREATE TABLE auth.identities(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id),identity_data jsonb,email text GENERATED ALWAYS AS (identity_data->>'email') STORED);CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id));CREATE TABLE public.profiles(user_id uuid PRIMARY KEY REFERENCES auth.users(id),name text,avatar_url text);CREATE TABLE public.verified_mfa_sessions(user_id uuid,session_id uuid);ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;CREATE POLICY owner_only ON public.profiles FOR SELECT USING (false);CREATE FUNCTION public.private_value() RETURNS integer LANGUAGE sql SECURITY DEFINER AS 'SELECT 1';REVOKE ALL ON FUNCTION public.private_value() FROM PUBLIC;CREATE SCHEMA storage;CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);CREATE TABLE storage.objects(id uuid PRIMARY KEY,bucket_id text REFERENCES storage.buckets(id),name text,owner uuid,owner_id text,metadata jsonb,version text,UNIQUE(bucket_id,name));`,
        );
        // Source bodies intentionally differ; the original staging function must win.
        await c.query(
          `CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN /* ${role} */ IF current_setting('session_replication_role')='replica' THEN RAISE EXCEPTION 'RLS watcher fired in restore'; END IF; END$$; REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC; CREATE EVENT TRIGGER ensure_rls ON ddl_command_end WHEN TAG IN ('CREATE TABLE','CREATE TABLE AS','SELECT INTO') EXECUTE FUNCTION public.rls_auto_enable();`,
        );
        const uid = users[role],
          name = uid + '/avatar.png',
          body = Buffer.from(role + '-private-avatar');
        files[role].set('uploads/' + name, body);
        await c.query('INSERT INTO auth.users VALUES ($1,$2)', [uid, 'bcrypt-preserved-' + role]);
        await c.query('INSERT INTO auth.identities(id,user_id,identity_data) VALUES ($1,$1,$2)', [
          uid,
          { email: role + '@test.invalid' },
        ]);
        await c.query('INSERT INTO auth.sessions VALUES ($1,$1)', [uid]);
        await c.query('INSERT INTO public.verified_mfa_sessions VALUES ($1,$1)', [uid]);
        await c.query(
          'CREATE TABLE public.profile_authenticators(user_id uuid PRIMARY KEY REFERENCES auth.users(id),secret_ciphertext text);CREATE TABLE public.pastoral_notes(id uuid PRIMARY KEY,content text);CREATE TABLE public.integration_accounts(id uuid PRIMARY KEY,church_id text,provider text,ciphertext text)',
        );
        await c.query('INSERT INTO public.profile_authenticators VALUES ($1,$2)', [
          uid,
          encryptStored(
            'TWO_FACTOR_ENCRYPTION_KEY',
            'a'.repeat(64),
            'synthetic-factor',
            'churchos:totp:v1:' + uid,
          ),
        ]);
        await c.query('INSERT INTO public.pastoral_notes VALUES ($1,$2)', [
          uid,
          encryptStored('PASTORAL_ENCRYPTION_KEY', 'a'.repeat(64), 'synthetic-note'),
        ]);
        await c.query('INSERT INTO public.integration_accounts VALUES ($1,$2,$3,$4)', [
          uid,
          role,
          'test',
          encryptStored(
            'INTEGRATIONS_ENCRYPTION_KEY',
            'a'.repeat(64),
            'synthetic-account',
            `${role}:${uid}:test:v1`,
          ),
        ]);

        await c.query('INSERT INTO public.profiles VALUES ($1,$2,$3)', [
          uid,
          role,
          `https://${PROJECTS[role]}.supabase.co/storage/v1/object/public/uploads/${name}`,
        ]);
        await c.query(
          "INSERT INTO storage.buckets VALUES ('uploads','uploads',false,1000000,ARRAY['image/png'])",
        );
        await c.query('INSERT INTO storage.objects VALUES ($1,$2,$3,$4,$5,$6,$7)', [
          crypto.randomUUID(),
          'uploads',
          name,
          uid,
          uid,
          { size: body.length, mimetype: 'image/png' },
          'original',
        ]);
        await c.end();
      }
      const credentials = {};
      for (const [role, ref] of Object.entries(PROJECTS)) {
        credentials[role] = {
          DATABASE_URL: `postgresql://postgres:secret@db.${ref}.supabase.co/postgres`,
          SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_' + role,
        };
        for (const key of KEY_NAMES) credentials[role][key] = 'a'.repeat(64);
      }
      const operations = [];
      let injectDatabaseFailure = false,
        injectCorruption = false,
        corruptNextStageRead = false;
      const runner = (program, args, options = {}) => {
        if (args.includes('--version'))
          return spawnSync(program, args, { ...options, encoding: 'utf8' });
        const role = Object.keys(PROJECTS).find(
          (r) => options.env?.PGHOST === `db.${PROJECTS[r]}.supabase.co`,
        );
        assert.ok(role);
        if (options.env.PGOPTIONS.includes('read_only=off')) assert.equal(role, 'staging');
        operations.push([role, path.basename(program), options.env.PGOPTIONS]);
        if (injectDatabaseFailure && path.basename(program) === 'psql') {
          injectDatabaseFailure = false;
          const script = args[args.indexOf('--file') + 1];
          fs.appendFileSync(
            script,
            "\nDO $fixture$ BEGIN RAISE EXCEPTION 'injected database failure'; END $fixture$;\n",
          );
        }
        const r = spawnSync(program, args, {
          ...options,
          env: {
            ...options.env,
            PGHOST: root,
            PGDATABASE: dbName[role],
            PGUSER: 'postgres',
            PGSSLMODE: 'disable',
            PGSSLROOTCERT: undefined,
          },
        });
        if (r.status !== 0)
          console.error('LOCAL FIXTURE ' + path.basename(program) + ': ' + r.stderr);
        if (injectCorruption && path.basename(program) === 'psql' && r.status === 0) {
          injectCorruption = false;
          corruptNextStageRead = true;
        }
        return r;
      };
      const transport = async (url, opts) => {
        const u = new URL(url),
          role = Object.keys(PROJECTS).find((r) => u.hostname === PROJECTS[r] + '.supabase.co');
        assert.ok(role);
        assert.equal(opts.headers.apikey, 'sb_secret_' + role);
        if (opts.method !== 'GET') assert.equal(role, 'staging');
        const suffix = decodeURIComponent(u.pathname.slice('/storage/v1/'.length));
        if (opts.method === 'GET') {
          if (role === 'staging' && corruptNextStageRead) {
            corruptNextStageRead = false;
            return new Response('corrupted');
          }
          const bytes = files[role].get(suffix.slice('object/'.length));
          return new Response(bytes || '', { status: bytes ? 200 : 404 });
        }
        const c = await client('staging');
        try {
          if (suffix.startsWith('bucket')) {
            const b = JSON.parse(opts.body);
            if (opts.method === 'PUT') {
              b.id = suffix.slice('bucket/'.length);
              b.name = b.id;
            }
            await c.query(
              'INSERT INTO storage.buckets VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO UPDATE SET public=excluded.public',
              [b.id, b.name, b.public, b.file_size_limit, b.allowed_mime_types],
            );
          } else if (opts.method === 'POST') {
            const name = suffix.slice('object/'.length),
              slash = name.indexOf('/'),
              bucket = name.slice(0, slash),
              object = name.slice(slash + 1);
            const chunks = [];
            for await (const chunk of opts.body) chunks.push(chunk);
            const bytes = Buffer.concat(chunks);
            files.staging.set(name, bytes);
            await c.query(
              'INSERT INTO storage.objects VALUES ($1,$2,$3,NULL,NULL,$4,$5) ON CONFLICT(bucket_id,name) DO UPDATE SET metadata=excluded.metadata,owner=NULL,owner_id=NULL,version=excluded.version',
              [
                crypto.randomUUID(),
                bucket,
                object,
                { size: bytes.length, mimetype: 'image/png' },
                'new-version',
              ],
            );
          } else if (opts.method === 'DELETE') {
            const bucket = suffix.slice('object/'.length);
            for (const name of JSON.parse(opts.body).prefixes) {
              files.staging.delete(bucket + '/' + name);
              await c.query('DELETE FROM storage.objects WHERE bucket_id=$1 AND name=$2', [
                bucket,
                name,
              ]);
            }
          }
        } finally {
          await c.end();
        }
        return new Response('{}', { status: 200 });
      };
      const keyFile = path.join(root, 'backup.key');
      fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
      const vault = require('../../scripts/ops/staging-copy-vault.cjs').createVault(keyFile);
      // Synthetic test data only: pretend this fixture volume is durable. Production uses real statfs.
      const driver = createDriver({
        bin,
        runner,
        transport,
        connect: (t) => client(t.role, true),
        vault,
        statfs: (p) => ({
          ...fs.statfsSync(p),
          type: path.resolve(p) === path.resolve(os.tmpdir()) ? 0x01021994 : 0xef53,
        }),
      });
      const costPolicy = {
        version: 1,
        runner: 'local',
        backups: 'encrypted-local',
        checkedAt: new Date().toISOString(),
        maxEstimatedTransferBytes: 1024 * 1024 * 1024,
        projects: Object.fromEntries(
          Object.entries(PROJECTS).map(([role, ref]) => [role, { ref, plan: 'Free' }]),
        ),
      };
      // Managed origin-only DDL watchers must remain installed without firing during restore.
      const triggerAdmin = await client('staging');
      await triggerAdmin.query('ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon');
      await assert.rejects(
        driver.inspect(
          require('../../scripts/ops/staging-copy.cjs').connection('staging', credentials.staging),
        ),
        /Global default privileges/,
      );
      await triggerAdmin.query('ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM anon');
      await triggerAdmin.query(
        "CREATE SCHEMA provider; CREATE FUNCTION provider.reject_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'DDL watcher fired during restore'; END$$; CREATE EVENT TRIGGER provider_watch ON ddl_command_end EXECUTE FUNCTION provider.reject_ddl()",
      );
      await driver.inspect({
        ...require('../../scripts/ops/staging-copy.cjs').connection('staging', credentials.staging),
      });
      await triggerAdmin.query('ALTER EVENT TRIGGER provider_watch ENABLE ALWAYS');
      await assert.rejects(
        driver.inspect(
          require('../../scripts/ops/staging-copy.cjs').connection('staging', credentials.staging),
        ),
        /replica\/always.*triggers/i,
      );
      await triggerAdmin.query('ALTER EVENT TRIGGER provider_watch ENABLE');
      const protectionBefore = (
        await driver.inspect(
          require('../../scripts/ops/staging-copy.cjs').connection('staging', credentials.staging),
        )
      ).eventTriggers;
      await triggerAdmin.query(
        'GRANT SET ON PARAMETER session_replication_role TO postgres; ALTER ROLE postgres NOSUPERUSER',
      );
      assert.equal(
        (await triggerAdmin.query('SELECT rolsuper FROM pg_roles WHERE rolname=current_user'))
          .rows[0].rolsuper,
        false,
      );
      await triggerAdmin.end();
      await assert.rejects(
        driver.inspect(
          require('../../scripts/ops/staging-copy.cjs').connection('legacy', {
            ...credentials.legacy,
            PASTORAL_ENCRYPTION_KEY: 'b'.repeat(64),
          }),
        ),
        /cannot authenticate/,
      );
      for (const operation of ['restore', 'verify']) {
        const original = driver[operation];
        driver[operation] = async (...args) => {
          try {
            return await original(...args);
          } catch (error) {
            console.error('LOCAL FIXTURE ' + operation + ': ' + error.message);
            throw error;
          }
        };
      }
      const result = await execute({
        source: 'legacy',
        credentials,
        confirmation: makePlan('legacy', credentials).confirmation,
        maintenance: 'STAGING_WRITERS_AND_OUTBOUND_STOPPED',
        directory: path.join(root, 'copies'),
        driver,
        costPolicy,
      });
      assert.ok(fs.existsSync(path.join(result.stagingBackup, 'manifest.enc')));
      assert.ok(!fs.existsSync(path.join(result.stagingBackup, 'database.dump')));
      const independentVault = require('../../scripts/ops/staging-copy-vault.cjs').createVault(
        keyFile,
      );
      const reopened = await independentVault.open(result.stagingBackup);
      assert.equal(reopened.manifest.role, 'staging');
      independentVault.cleanup();
      assert.deepEqual(result.verification, { database: true, auth: true, storage: true });
      const stage = await client('staging');
      assert.equal(
        (
          await stage.query(
            "SELECT evtenabled FROM pg_event_trigger WHERE evtname='provider_watch'",
          )
        ).rows[0].evtenabled,
        'O',
      );
      assert.equal(
        (await stage.query('SELECT encrypted_password FROM auth.users')).rows[0].encrypted_password,
        'bcrypt-preserved-legacy',
      );
      assert.equal((await stage.query('SELECT count(*) FROM auth.sessions')).rows[0].count, '0');
      assert.equal(
        (await stage.query('SELECT count(*) FROM public.verified_mfa_sessions')).rows[0].count,
        '0',
      );
      assert.ok(
        (await stage.query('SELECT avatar_url FROM public.profiles')).rows[0].avatar_url.includes(
          PROJECTS.staging,
        ),
      );
      assert.equal(
        (
          await stage.query(
            "SELECT has_function_privilege('anon','public.private_value()','EXECUTE') AS allowed",
          )
        ).rows[0].allowed,
        false,
      );
      assert.equal(
        (await stage.query('SELECT owner_id FROM storage.objects')).rows[0].owner_id,
        users.legacy,
      );
      assert.deepEqual(
        (
          await driver.inspect(
            require('../../scripts/ops/staging-copy.cjs').connection(
              'staging',
              credentials.staging,
            ),
          )
        ).eventTriggers,
        protectionBefore,
      );
      assert.equal(
        (
          await stage.query(
            "SELECT has_function_privilege('anon','public.rls_auto_enable()','EXECUTE') AS allowed",
          )
        ).rows[0].allowed,
        false,
      );
      await stage.end();
      injectCorruption = true;
      await assert.rejects(
        execute({
          source: 'live',
          credentials,
          confirmation: makePlan('live', credentials).confirmation,
          maintenance: 'STAGING_WRITERS_AND_OUTBOUND_STOPPED',
          directory: path.join(root, 'copies'),
          driver,
          costPolicy,
        }),
        /previous staging snapshot was restored and verified/,
      );
      injectDatabaseFailure = true;
      await assert.rejects(
        execute({
          source: 'live',
          credentials,
          confirmation: makePlan('live', credentials).confirmation,
          maintenance: 'STAGING_WRITERS_AND_OUTBOUND_STOPPED',
          directory: path.join(root, 'copies'),
          driver,
          costPolicy,
        }),
        /previous staging snapshot was restored and verified/,
      );
      const recovered = await client('staging');
      assert.equal(
        (await recovered.query('SELECT name FROM public.profiles')).rows[0].name,
        'legacy',
      );
      assert.equal(
        (await recovered.query('SELECT encrypted_password FROM auth.users')).rows[0]
          .encrypted_password,
        'bcrypt-preserved-legacy',
      );
      assert.deepEqual(
        (
          await driver.inspect(
            require('../../scripts/ops/staging-copy.cjs').connection(
              'staging',
              credentials.staging,
            ),
          )
        ).eventTriggers,
        protectionBefore,
      );
      assert.equal(
        (
          await recovered.query(
            "SELECT count(*) FROM pg_namespace WHERE nspname='belivrhq_copy_preserve'",
          )
        ).rows[0].count,
        '0',
      );
      await recovered.end();
      assert.deepEqual([...files.staging.values()], [Buffer.from('legacy-private-avatar')]);
      const live = await client('live');
      assert.equal((await live.query('SELECT name FROM public.profiles')).rows[0].name, 'live');
      await live.end();
      assert.ok(
        operations.filter((o) => o[0] !== 'staging').every((o) => o[2].includes('read_only=on')),
      );
    } finally {
      for (const c of clients) await c.end().catch(() => {});
      if (started) local('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);
