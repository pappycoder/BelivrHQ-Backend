'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { Readable, Transform } = require('node:stream');
const { PROJECTS, KEY_NAMES, CopyError, check, digest, pgEnv } = require('./staging-copy.cjs');
const {
  AUTH_PERSISTENT,
  AUTH_EPHEMERAL,
  reviewAuthTables,
  EVENTS_SQL,
  PRESERVE_SCHEMA,
  publicEvents,
  validateEvents,
  preserveBefore,
  preserveAfter,
  skipProtectedFunction,
} = require('./staging-copy-guards.cjs');
const q = (value) => '"' + value.replaceAll('"', '""') + '"';
const literal = (value) =>
  value == null ? 'NULL' : "'" + String(value).replaceAll("'", "''") + "'";
const EPHEMERAL = AUTH_EPHEMERAL;
const preservedAuth = (name) => AUTH_PERSISTENT.has(name);
function storageRewriteSql(col, oldOrigin, newOrigin) {
  const name = q(col.column_name);
  const cast = ['json', 'jsonb'].includes(col.data_type) ? `::${col.data_type}` : '';
  const update = `UPDATE ${q(col.table_schema)}.${q(col.table_name)} SET ${name}=replace(${name}::text,${literal(oldOrigin)},${literal(newOrigin)})${cast} WHERE strpos(${name}::text,${literal(oldOrigin)})>0;`;
  // Older authenticated manifests include generated Auth fields such as
  // identities.email. Even a WHERE clause matching no rows cannot make an
  // UPDATE of that field legal. Check the restored catalog before planning it.
  const body = `BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=${literal(col.table_schema)} AND table_name=${literal(col.table_name)} AND column_name=${literal(col.column_name)} AND is_generated='NEVER') THEN EXECUTE ${literal(update)}; END IF; END;`;
  return `DO ${literal(body)};\n`;
}
async function hashFile(file) {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}
function createDriver({
  bin = '',
  transport = fetch,
  connect,
  runner = spawnSync,
  vault,
  statfs = fs.statfsSync,
} = {}) {
  const executable = (name) => (bin ? path.join(bin, name) : name);
  function command(name, args, target, write = false) {
    check(
      !write || (target.role === 'staging' && target.ref === PROJECTS.staging),
      'Live writes are forbidden.',
    );
    const result = runner(executable(name), args, {
      env: pgEnv(target, !write),
      encoding: 'utf8',
      shell: false,
      timeout: 1800000,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error || result.status !== 0)
      throw new CopyError(
        `${name} failed; provider output suppressed. Check PostgreSQL tools, privileges, TLS and connection settings.`,
      );
    return result.stdout || '';
  }
  async function db(target, task) {
    let client,
      disconnected = false;
    try {
      if (connect) client = await connect(target);
      else {
        const { Client } = require('pg');
        client = new Client({
          host: target.url.hostname,
          port: 5432,
          database: 'postgres',
          user: decodeURIComponent(target.url.username),
          password: decodeURIComponent(target.url.password),
          ssl: {
            rejectUnauthorized: true,
            ...(target.ca && target.ca !== 'system' ? { ca: fs.readFileSync(target.ca) } : {}),
          },
          connectionTimeoutMillis: 10000,
          query_timeout: 600000,
          options:
            '-c default_transaction_read_only=on -c statement_timeout=600000 -c lock_timeout=10000',
        });
        await client.connect();
      }
      client.on('error', () => {
        disconnected = true;
      });
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const result = await task(client);
      check(!disconnected, 'Database disconnected during consistent export.');
      await client.query('COMMIT');
      return result;
    } catch (error) {
      if (error instanceof CopyError) throw error;
      const code =
        typeof error.code === 'string' &&
        /^(?:[0-9A-Z]{5}|ENOTFOUND|ENETUNREACH|ECONNREFUSED|ECONNRESET|ETIMEDOUT|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_HAS_EXPIRED)$/.test(
          error.code,
        )
          ? error.code
          : 'unclassified';
      throw new CopyError(
        `Read-only database inspection failed (${target.role}; ${code}); connection and provider details suppressed.`,
      );
    } finally {
      if (client) await client.end().catch(() => {});
    }
  }
  async function inventory(client, values) {
    await client.query("SET LOCAL TimeZone='UTC'");
    const major = Math.floor(
      Number((await client.query('SHOW server_version_num')).rows[0].server_version_num) / 10000,
    );
    check(
      (await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only === 'on',
      'Source/inspection connection must be read-only.',
    );
    const currentUser = (await client.query('SELECT current_user AS name')).rows[0].name;
    const eventTriggers = (await client.query(EVENTS_SQL)).rows;
    validateEvents(eventTriggers, currentUser);
    check(
      !(
        await client.query(
          'SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1) AS present',
          [PRESERVE_SCHEMA],
        )
      ).rows[0].present,
      'Reserved preservation schema already exists; manual recovery review required.',
    );
    const outbound = (
      await client.query(
        "SELECT extname FROM pg_extension WHERE extname IN ('pg_net','http','dblink','postgres_fdw','wrappers','plv8','plpython3u')",
      )
    ).rows;
    check(
      outbound.length === 0,
      'Outbound database extensions require separate migration review before a copy.',
    );
    const tables = (
      await client.query(
        "SELECT n.nspname AS schema,c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','auth') AND c.relkind IN ('r','p') ORDER BY 1,2",
      )
    ).rows;
    check(
      tables.some((t) => t.schema === 'auth' && t.name === 'users'),
      'Auth users schema is missing.',
    );
    const databaseBytes = Number(
      (await client.query('SELECT pg_database_size(current_database())::text AS size')).rows[0]
        .size,
    );
    check(
      tables.filter((t) => t.schema === 'auth').every((t) => /^[a-z_][a-z0-9_]*$/.test(t.name)),
      'Custom Auth table names require manual restore review.',
    );
    const encryptedRows = {};
    for (const [purpose, table] of Object.entries({
      INTEGRATIONS_ENCRYPTION_KEY: 'integration_accounts',
      TWO_FACTOR_ENCRYPTION_KEY: 'profile_authenticators',
      PASTORAL_ENCRYPTION_KEY: 'pastoral_notes',
    })) {
      // Every row in these encrypted-record tables requires its existing key.
      encryptedRows[purpose] = tables.some((t) => t.schema === 'public' && t.name === table)
        ? Number(
            (await client.query(`SELECT count(*)::text AS count FROM public.${q(table)}`)).rows[0]
              .count,
          )
        : 0;
    }
    const encryptionVerified = await require('./staging-copy-crypto.cjs').verifyCiphertexts(
      client,
      encryptedRows,
      values,
    );
    const globalDefaults = (
      await client.query(
        'SELECT count(*)::text AS count FROM pg_default_acl WHERE defaclnamespace=0 AND defaclrole=(SELECT oid FROM pg_roles WHERE rolname=current_user)',
      )
    ).rows[0].count;
    check(
      Number(globalDefaults) === 0,
      'Global default privileges require separate restore review to prevent unintended grants.',
    );
    const counts = [];
    for (const table of tables) {
      let normalized = 'to_jsonb(t)::text';
      for (const ref of Object.values(PROJECTS))
        normalized = `replace(${normalized},${literal('https://' + ref + '.supabase.co/storage/v1/object/')},'__COPY_STORAGE_ORIGIN__/')`;
      const row = (
        await client.query(
          `SELECT count(*)::text AS count,encode(sha256(convert_to(COALESCE(string_agg(h,'' ORDER BY h),''),'UTF8')),'hex') AS hash FROM (SELECT encode(sha256(convert_to(${normalized},'UTF8')),'hex') h FROM ${q(table.schema)}.${q(table.name)} t) rows`,
        )
      ).rows[0];
      counts.push({ ...table, count: row.count, hash: row.hash });
    }
    reviewAuthTables(counts);
    const columns = (
      await client.query(
        "SELECT table_schema,table_name,column_name,ordinal_position,data_type,udt_name,is_nullable,column_default FROM information_schema.columns WHERE table_schema IN ('auth','storage') ORDER BY table_schema,table_name,ordinal_position",
      )
    ).rows;
    const policies = (
      await client.query(
        "SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname IN ('public','auth','storage') ORDER BY schemaname,tablename,policyname",
      )
    ).rows;
    const unsafe = (
      await client.query(
        "SELECT (SELECT count(*) FROM pg_foreign_server)+(SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','auth','storage') AND t.tgenabled IN ('R','A'))+(SELECT count(*) FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE n.nspname='public') AS count",
      )
    ).rows[0].count;
    check(
      Number(unsafe) === 0,
      'Foreign servers, replica/always table triggers or public-owned extensions require a reviewed provider restore.',
    );
    const external = (
      await client.query(
        "SELECT count(*) AS count FROM pg_depend d CROSS JOIN LATERAL pg_identify_object(d.refclassid,d.refobjid,d.refobjsubid) p CROSS JOIN LATERAL pg_identify_object(d.classid,d.objid,d.objsubid) c WHERE p.schema='public' AND c.schema IS NOT NULL AND c.schema NOT IN ('public','information_schema') AND c.schema NOT LIKE 'pg_%'",
      )
    ).rows[0].count;
    check(
      Number(external) === 0,
      'Objects outside public depend on the application schema; review those dependencies before replacement.',
    );
    for (const table of ['vault.secrets', 'pgsodium.key', 'cron.job']) {
      const exists = (await client.query('SELECT to_regclass($1)::text AS name', [table])).rows[0]
        .name;
      if (exists) {
        const count = (await client.query(`SELECT count(*)::text AS count FROM ${table}`)).rows[0]
          .count;
        check(
          Number(count) === 0,
          'Vault/pgsodium keys or cron jobs need separate provider-level migration review.',
        );
      }
    }
    const buckets = (
      await client.query(
        'SELECT id,name,public,file_size_limit,allowed_mime_types FROM storage.buckets ORDER BY id',
      )
    ).rows;
    const objects = (
      await client.query(
        'SELECT to_jsonb(o) AS object FROM storage.objects o ORDER BY bucket_id,name LIMIT 100001',
      )
    ).rows.map((r) => r.object);
    check(
      objects.length <= 100000,
      'Object inventory exceeds the reviewed bound; use an explicitly sized migration.',
    );
    for (const object of objects)
      check(
        typeof object.bucket_id === 'string' &&
          typeof object.name === 'string' &&
          !object.name.split('/').some((p) => !p || p === '.' || p === '..') &&
          !/[\x00-\x1f]/.test(object.name),
        'Unsupported Storage object path.',
      );
    const textColumns = (
      await client.query(
        "SELECT table_schema,table_name,column_name,data_type FROM information_schema.columns WHERE table_schema IN ('public','auth') AND data_type IN ('text','character varying','json','jsonb') ORDER BY 1,2,3",
      )
    ).rows;
    return {
      major,
      databaseBytes,
      counts,
      columns,
      policies,
      buckets,
      objects,
      textColumns,
      eventTriggers,
      encryptedRows,
      encryptionVerified,
    };
  }
  function tools(major) {
    for (const name of ['pg_dump', 'pg_restore', 'psql']) {
      const r = runner(executable(name), ['--version'], {
        encoding: 'utf8',
        timeout: 10000,
        shell: false,
      });
      check(
        !r.error && r.status === 0 && Number(r.stdout.match(/(\d+)\./)?.[1]) === major,
        `Install matching PostgreSQL ${major} pg_dump, pg_restore and psql (use --pg-bin).`,
      );
    }
  }
  async function inspect(target) {
    const info = await db(target, async (client) => {
      const info = await inventory(client, target.values);
      if (target.role === 'staging') {
        // Managed Supabase roles can set this through supautils even when the
        // standard has_parameter_privilege catalog reports false. Probe it inside
        // this read-only transaction and restore it immediately.
        await client.query('SET LOCAL session_replication_role=replica');
        await client.query('SET LOCAL session_replication_role=origin');
      }
      return info;
    });
    tools(info.major);
    return info;
  }
  async function compatible(a, b) {
    check(
      publicEvents(a.eventTriggers).length === publicEvents(b.eventTriggers).length,
      'Source/staging public event-trigger configuration differs; review before copying.',
    );
    check(a.major === b.major, 'Source and staging PostgreSQL majors differ.');
    check(
      digest(JSON.stringify(a.columns)) === digest(JSON.stringify(b.columns)),
      'Managed Auth/Storage schemas differ; align provider versions first.',
    );
    check(
      digest(JSON.stringify(a.policies)) === digest(JSON.stringify(b.policies)),
      'Source/staging RLS policies differ; review them before copying.',
    );
  }
  async function request(target, method, suffix, body, headers = {}) {
    check(
      method === 'GET' || (target.role === 'staging' && target.ref === PROJECTS.staging),
      'Source/live HTTP mutations are forbidden.',
    );
    check(suffix.startsWith('/storage/v1/'), 'Unsupported Storage endpoint.');
    let response;
    try {
      response = await transport(target.api + suffix, {
        method,
        body,
        duplex: body ? 'half' : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(300000),
        headers: {
          apikey: target.values.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${target.values.SUPABASE_SERVICE_ROLE_KEY}`,
          ...headers,
        },
      });
    } catch {
      throw new CopyError('Storage transport failed; response and credentials suppressed.');
    }
    check(response.ok, `Storage request failed (HTTP ${response.status}); response suppressed.`);
    return response;
  }
  const objectPath = (object) =>
    '/storage/v1/object/' +
    encodeURIComponent(object.bucket_id) +
    '/' +
    object.name.split('/').map(encodeURIComponent).join('/');
  async function snapshot(target, root) {
    check(vault, 'Configure encrypted local backups before copying.');
    const directory = vault.workspace();
    const info = await db(target, async (client) => {
      const info = await inventory(client, target.values);
      tools(info.major);
      const snapshot = (await client.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
      check(/^[0-9A-Fa-f-]+$/.test(snapshot), 'Invalid snapshot identity.');
      command(
        'pg_dump',
        [
          '--no-password',
          '--format=custom',
          '--no-owner',
          '--schema=public',
          '--schema=auth',
          '--snapshot',
          snapshot,
          '--file',
          path.join(directory, 'database.dump'),
        ],
        target,
      );
      return info;
    });
    for (const file of ['database.dump']) fs.chmodSync(path.join(directory, file), 0o600);
    command('pg_restore', ['--list', path.join(directory, 'database.dump')], target);
    const files = [];
    for (let index = 0; index < info.objects.length; index++) {
      const object = info.objects[index],
        file = `object-${index}.bin`,
        dest = path.join(directory, file);
      const expectedSize = Number(object.metadata?.size);
      check(
        object.metadata?.size != null && Number.isSafeInteger(expectedSize) && expectedSize >= 0,
        'Unknown object size; no file was downloaded.',
      );
      const response = await request(target, 'GET', objectPath(object));
      let received = 0;
      const bound = new Transform({
        transform(chunk, encoding, callback) {
          received += chunk.length;
          callback(
            received > expectedSize
              ? new CopyError('Object size exceeded its verified inventory; export stopped.')
              : null,
            chunk,
          );
        },
      });
      await pipeline(
        Readable.fromWeb(response.body),
        bound,
        fs.createWriteStream(dest, { flags: 'wx', mode: 0o600 }),
      );
      const size = fs.statSync(dest).size;
      if (object.metadata?.size !== undefined)
        check(size === Number(object.metadata.size), 'Source object size changed during export.');
      files.push({ file, size, sha256: await hashFile(dest), object });
    }
    // Storage is not transactionally versioned with PostgreSQL: reject any inventory change while exporting.
    const current = await inspect(target);
    check(
      digest(JSON.stringify(current.objects)) === digest(JSON.stringify(info.objects)),
      'Storage changed during export; no destination was written.',
    );
    const keys = {};
    for (const key of KEY_NAMES) {
      keys[key] = target.values[key] || '';
      keys[`${key}_PREVIOUS_KEYS`] = target.values[`${key}_PREVIOUS_KEYS`] || '';
    }
    fs.writeFileSync(path.join(directory, 'encryption-keys.json'), JSON.stringify(keys), {
      flag: 'wx',
      mode: 0o600,
    });
    const manifest = {
      version: 2,
      role: target.role,
      project: target.ref,
      createdAt: new Date().toISOString(),
      info,
      files,
      dumpSha256: await hashFile(path.join(directory, 'database.dump')),
      keysSha256: await hashFile(path.join(directory, 'encryption-keys.json')),
    };
    fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest), {
      flag: 'wx',
      mode: 0o600,
    });
    return vault.seal({ directory, manifest }, root);
  }
  async function verifyBundle(bundle) {
    check(vault, 'Encrypted backup verification is required.');
    await vault.verify(bundle);
    const { directory, manifest: m } = bundle;
    check(
      fs.lstatSync(directory).isDirectory() && !fs.lstatSync(directory).isSymbolicLink(),
      'Invalid snapshot directory.',
    );
    check(
      m.version === 2 && Array.isArray(m.info.eventTriggers) && PROJECTS[m.role] === m.project,
      'Unrecognized snapshot provenance.',
    );
    for (const [name, hash] of [
      ['database.dump', m.dumpSha256],
      ['encryption-keys.json', m.keysSha256],
      ...m.files.map((f) => [f.file, f.sha256]),
    ]) {
      check(
        /^(database\.dump|encryption-keys\.json|object-[0-9]+\.bin)$/.test(name),
        'Unsafe snapshot file path.',
      );
      const file = path.join(directory, name),
        stat = fs.lstatSync(file);
      check(
        stat.isFile() && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0,
        'Snapshot files must be private regular files.',
      );
      check((await hashFile(file)) === hash, 'Snapshot integrity verification failed.');
    }
  }
  async function assertUnchanged(target, bundle) {
    const now = await inspect(target);
    check(
      digest(JSON.stringify(now)) === digest(JSON.stringify(bundle.manifest.info)),
      'Staging changed after backup; stop writers and retry.',
    );
  }
  function restoreSql(target, bundle, publicSql, authSql, stagingInfo) {
    const info = bundle.manifest.info,
      auth = info.counts.filter((t) => t.schema === 'auth' && t.name !== 'schema_migrations');
    check(auth.length > 0, 'No Auth tables in snapshot.');
    const events = stagingInfo.eventTriggers;
    let sql =
      "SET LOCAL lock_timeout='10s';\nSET LOCAL session_replication_role=replica;\n" +
      preserveBefore(events) +
      'DROP SCHEMA public CASCADE;\n';
    sql += `TRUNCATE ${auth.map((t) => 'auth.' + q(t.name)).join(',')} RESTART IDENTITY RESTRICT;\n`;
    sql += fs.readFileSync(authSql, 'utf8') + '\n' + fs.readFileSync(publicSql, 'utf8') + '\n';
    if (info.counts.some((t) => t.schema === 'public' && t.name === 'verified_mfa_sessions'))
      sql += 'DELETE FROM public.verified_mfa_sessions;\n';
    const oldOrigin = `https://${bundle.manifest.project}.supabase.co/storage/v1/object/`,
      newOrigin = target.api + '/storage/v1/object/';
    for (const col of info.textColumns) {
      if (col.table_schema === 'auth' && !preservedAuth(col.table_name)) continue;
      sql += storageRewriteSql(col, oldOrigin, newOrigin);
    }
    const storageNames = new Set(
      info.columns
        .filter((c) => c.table_schema === 'storage' && c.table_name === 'objects')
        .map((c) => c.column_name),
    );
    for (const { object } of bundle.manifest.files) {
      const sets = ['owner', 'owner_id']
        .filter((c) => storageNames.has(c))
        .map((c) => q(c) + '=' + literal(object[c]));
      if (sets.length)
        sql += `UPDATE storage.objects SET ${sets.join(',')} WHERE bucket_id=${literal(object.bucket_id)} AND name=${literal(object.name)};\n`;
    }
    for (const table of info.counts) {
      if (table.schema === 'auth' && table.name === 'schema_migrations') continue;
      const expected =
        (table.schema === 'auth' && !preservedAuth(table.name)) ||
        (table.schema === 'public' && table.name === 'verified_mfa_sessions')
          ? '0'
          : table.count;
      check(/^[0-9]+$/.test(expected), 'Invalid snapshot row count.');
      sql += `DO $copy$ BEGIN IF (SELECT count(*) FROM ${q(table.schema)}.${q(table.name)}) <> ${expected} THEN RAISE EXCEPTION 'Copy row-count verification failed'; END IF; END $copy$;\n`;
    }
    sql += preserveAfter(events) + 'SET LOCAL session_replication_role=origin;\n';
    return sql;
  }
  async function restore(target, bundle, { stagingBackup } = {}) {
    check(
      target.role === 'staging' && target.ref === PROJECTS.staging,
      'Only staging may be restored.',
    );
    check(
      stagingBackup?.manifest?.project === PROJECTS.staging &&
        stagingBackup.manifest.role === 'staging',
      'A verified staging recovery baseline is required.',
    );
    await verifyBundle(bundle);
    await verifyBundle(stagingBackup);
    const stagingInfo = stagingBackup.manifest.info;
    const current = await inspect(target);
    check(
      JSON.stringify(current.eventTriggers) === JSON.stringify(stagingInfo.eventTriggers),
      'Staging event-trigger protection changed since backup.',
    );
    const existingBuckets = new Set(current.buckets.map((b) => b.id));
    for (const bucket of bundle.manifest.info.buckets) {
      const existing = existingBuckets.has(bucket.id);
      const opts = JSON.stringify({
        ...(!existing ? { id: bucket.id, name: bucket.name } : {}),
        public: bucket.public,
        file_size_limit: bucket.file_size_limit,
        allowed_mime_types: bucket.allowed_mime_types,
      });
      await request(
        target,
        existing ? 'PUT' : 'POST',
        '/storage/v1/bucket' + (existing ? '/' + encodeURIComponent(bucket.id) : ''),
        opts,
        { 'Content-Type': 'application/json' },
      );
    }
    for (const file of bundle.manifest.files)
      await request(
        target,
        'POST',
        objectPath(file.object),
        fs.createReadStream(path.join(bundle.directory, file.file)),
        {
          'Content-Type': file.object.metadata?.mimetype || 'application/octet-stream',
          'x-upsert': 'true',
          'Cache-Control': String(file.object.metadata?.cacheControl || '3600'),
        },
      );
    const pubList = path.join(bundle.directory, 'restore-public.list'),
      pub = path.join(bundle.directory, 'restore-public.sql'),
      auth = path.join(bundle.directory, 'restore-auth.sql'),
      list = path.join(bundle.directory, 'restore-auth.list'),
      script = path.join(bundle.directory, 'restore-stage.sql');
    const toc = command(
      'pg_restore',
      ['--list', path.join(bundle.directory, 'database.dump')],
      target,
    );
    const publicEntries = toc
      .split('\n')
      .filter((line) => {
        if (line.startsWith(';')) return true;
        if (skipProtectedFunction(line, stagingInfo.eventTriggers)) return false;
        const parts = line
          .slice(line.indexOf(';') + 1)
          .trim()
          .split(/\s+/);
        const index = parts.findIndex(
          (word, i) => i >= 2 && ['public', 'auth', '-'].includes(word),
        );
        return (
          parts[index] === 'public' ||
          (parts[index] === '-' &&
            parts.includes('SCHEMA') &&
            (parts[index + 1] === 'public' ||
              (parts[index + 1] === 'SCHEMA' && parts[index + 2] === 'public')))
        );
      })
      .join('\n');
    fs.writeFileSync(pubList, publicEntries, { mode: 0o600 });
    command(
      'pg_restore',
      [
        '--no-owner',
        '--use-list',
        pubList,
        '--file',
        pub,
        path.join(bundle.directory, 'database.dump'),
      ],
      target,
    );
    const selected = toc
      .split('\n')
      .filter((line) => {
        if (line.startsWith(';')) return true;
        const match = line.match(/ (?:TABLE DATA|SEQUENCE SET) auth ([^ ]+) /);
        return !!match && preservedAuth(match[1].replace(/^"|"$/g, ''));
      })
      .join('\n');
    fs.writeFileSync(list, selected, { mode: 0o600 });
    command(
      'pg_restore',
      [
        '--no-owner',
        '--data-only',
        '--use-list',
        list,
        '--file',
        auth,
        path.join(bundle.directory, 'database.dump'),
      ],
      target,
    );
    for (const file of [pub, auth]) fs.chmodSync(file, 0o600);
    fs.writeFileSync(script, restoreSql(target, bundle, pub, auth, stagingInfo), { mode: 0o600 });
    command(
      'psql',
      [
        '--no-password',
        '--no-psqlrc',
        '--single-transaction',
        '--set',
        'ON_ERROR_STOP=1',
        '--file',
        script,
      ],
      target,
      true,
    );
    const after = await inspect(target);
    check(
      JSON.stringify(after.eventTriggers) === JSON.stringify(stagingInfo.eventTriggers),
      'Staging event-trigger protection was not preserved.',
    );
    const wanted = new Set(
      bundle.manifest.files.map((f) => f.object.bucket_id + '\0' + f.object.name),
    );
    for (const object of after.objects)
      if (!wanted.has(object.bucket_id + '\0' + object.name))
        await request(
          target,
          'DELETE',
          '/storage/v1/object/' + encodeURIComponent(object.bucket_id),
          JSON.stringify({ prefixes: [object.name] }),
          { 'Content-Type': 'application/json' },
        );
    for (const bucket of after.buckets)
      if (!bundle.manifest.info.buckets.some((b) => b.id === bucket.id))
        await request(target, 'DELETE', '/storage/v1/bucket/' + encodeURIComponent(bucket.id));
  }
  async function verify(target, bundle, { stagingBackup } = {}) {
    const info = await inspect(target),
      expected = bundle.manifest.info;
    check(
      stagingBackup?.manifest?.project === PROJECTS.staging &&
        JSON.stringify(info.eventTriggers) ===
          JSON.stringify(stagingBackup.manifest.info.eventTriggers),
      'Staging event-trigger verification failed.',
    );
    let database = true,
      auth = true,
      storage = true;
    for (const table of expected.counts) {
      if (table.schema === 'auth' && table.name === 'schema_migrations') continue;
      const actual = info.counts.find((t) => t.schema === table.schema && t.name === table.name);
      const n =
        (table.schema === 'auth' && !preservedAuth(table.name)) ||
        (table.schema === 'public' && table.name === 'verified_mfa_sessions')
          ? '0'
          : table.count;
      const expectedHash = n === '0' ? digest('') : table.hash;
      if (!actual || actual.count !== n || actual.hash !== expectedHash) {
        if (table.schema === 'auth') auth = false;
        else database = false;
      }
    }
    if (
      info.objects.length !== bundle.manifest.files.length ||
      digest(JSON.stringify(info.buckets)) !== digest(JSON.stringify(expected.buckets))
    )
      storage = false;
    for (const file of bundle.manifest.files) {
      const object = info.objects.find(
        (o) => o.bucket_id === file.object.bucket_id && o.name === file.object.name,
      );
      if (
        !object ||
        object.owner_id !== file.object.owner_id ||
        object.owner !== file.object.owner
      ) {
        storage = false;
        continue;
      }
      const response = await request(target, 'GET', objectPath(file.object)),
        hash = crypto.createHash('sha256');
      let size = 0;
      for await (const chunk of Readable.fromWeb(response.body)) {
        size += chunk.length;
        check(size <= file.size, 'Storage verification response exceeded the backed-up size.');
        hash.update(chunk);
      }
      if (size !== file.size || hash.digest('hex') !== file.sha256) storage = false;
    }
    return { database, auth, storage };
  }
  function checkSpace(root, a, b) {
    const stat = statfs(root);
    check(
      stat.type !== 0x01021994 && stat.type !== 0x858458f6,
      'Backups must be on persistent local storage, not tmpfs/ramfs.',
    );
    const needed =
      6 * (a.databaseBytes + b.databaseBytes) +
      [...a.objects, ...b.objects].reduce((n, o) => n + Number(o.metadata?.size || 0), 0) +
      512 * 1024 * 1024;
    const scratch = statfs(require('node:os').tmpdir());
    check(
      [0x01021994, 0x858458f6].includes(scratch.type),
      'Private plaintext scratch must be RAM-backed; configure TMPDIR before copying.',
    );
    check(
      scratch.bavail * scratch.bsize > needed,
      'Insufficient private scratch capacity for authenticated backup preparation.',
    );
    check(
      Number.isFinite(needed) && stat.bavail * stat.bsize > needed,
      'Insufficient free space for complete snapshots and staging recovery.',
    );
  }
  return {
    cleanupBundles: () => vault?.cleanup(),
    inspect,
    compatible,
    checkSpace,
    snapshot,
    verifyBundle,
    assertUnchanged,
    restore,
    verify,
    restoreSql,
    request,
    db,
    command,
  };
}
module.exports = { createDriver, EPHEMERAL, preservedAuth, hashFile, storageRewriteSql };
