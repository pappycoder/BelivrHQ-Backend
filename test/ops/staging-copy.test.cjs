const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  PROJECTS,
  KEY_NAMES,
  connection,
  route,
  pgEnv,
  makePlan,
  execute,
  keyCompatibility,
  loadCredentials,
  privateDirectory,
} = require('../../scripts/ops/staging-copy.cjs');
const { createDriver } = require('../../scripts/ops/staging-copy-driver.cjs');
function credentials() {
  const out = {};
  for (const [role, ref] of Object.entries(PROJECTS)) {
    out[role] = {
      DATABASE_URL: `postgresql://postgres:private-password@db.${ref}.supabase.co:5432/postgres`,
      SUPABASE_URL: `https://${ref}.supabase.co`,
      SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_private',
    };
    for (const key of KEY_NAMES) out[role][key] = 'a'.repeat(64);
  }
  return out;
}
function fixture() {
  const calls = [],
    config = credentials(),
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-copy-test-'));
  const driver = {
    inspect: async (t) => {
      calls.push(['inspect', t.role]);
      return { role: t.role, databaseBytes: 1024, objects: [] };
    },
    compatible: async () => {},
    checkSpace: () => {},
    snapshot: async (t) => {
      calls.push(['snapshot', t.role]);
      return { directory: path.join(root, t.role), role: t.role };
    },
    verifyBundle: async (b) => {
      calls.push(['verifyBundle', b.role]);
    },
    assertUnchanged: async () => {
      calls.push(['unchanged']);
    },
    restore: async (t, b) => {
      calls.push(['restore', t.role, b.role]);
    },
    verify: async (t, b) => {
      calls.push(['verify', t.role, b.role]);
      return { database: true, auth: true, storage: true };
    },
  };
  return {
    config,
    root,
    calls,
    driver,
    input: {
      source: 'legacy',
      credentials: config,
      directory: root,
      confirmation: makePlan('legacy', config).confirmation,
      maintenance: 'STAGING_WRITERS_AND_OUTBOUND_STOPPED',
      driver,
      costPolicy: {
        version: 1,
        runner: 'local',
        backups: 'encrypted-local',
        checkedAt: new Date().toISOString(),
        projects: Object.fromEntries(
          Object.entries(PROJECTS).map(([role, ref]) => [role, { ref, plan: 'Free' }]),
        ),
        maxEstimatedTransferBytes: 1000000,
      },
    },
  };
}
test('allows exactly legacy/live sources and only the pinned staging destination', () => {
  const c = credentials();
  for (const src of ['legacy', 'live']) {
    const r = route(src, c);
    assert.equal(r.to.role, 'staging');
    assert.equal(r.to.ref, PROJECTS.staging);
  }
  for (const src of ['staging', 'production', 'main', '', null]) assert.throws(() => route(src, c));
});
test('mislabelled live credentials, arbitrary hosts, pooler aliases and connection options cannot become staging', () => {
  for (const url of [
    credentials().live.DATABASE_URL,
    credentials().legacy.DATABASE_URL,
    `postgresql://postgres:secret@evil.example/postgres`,
    `postgresql://postgres.${PROJECTS.live}:secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres`,
    `postgresql://postgres.${PROJECTS.staging}:secret@aws-0-us-east-1.pooler.supabase.com:6543/postgres`,
    credentials().staging.DATABASE_URL + '?host=db.' + PROJECTS.live + '.supabase.co',
    credentials().staging.DATABASE_URL + '?options=-cread_only=off',
  ]) {
    const c = credentials();
    c.staging.DATABASE_URL = url;
    assert.throws(() => route('live', c));
  }
  const c = credentials();
  c.staging.DATABASE_URL = `postgresql://postgres.${PROJECTS.staging}:secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres`;
  assert.equal(route('legacy', c).to.ref, PROJECTS.staging);
});
test('rejects foreign service keys and mismatched API/database projects', () => {
  const c = credentials();
  c.staging.SUPABASE_SERVICE_ROLE_KEY =
    'e30.' +
    Buffer.from(JSON.stringify({ ref: PROJECTS.live, role: 'service_role' })).toString(
      'base64url',
    ) +
    '.signature';
  assert.throws(() => route('legacy', c));
  c.staging = credentials().staging;
  c.staging.SUPABASE_URL = credentials().live.SUPABASE_URL;
  assert.throws(() => route('legacy', c));
});
test('PostgreSQL sources are read-only, TLS verified, and credentials never appear in argv/options fallback', () => {
  const c = credentials();
  for (const src of ['legacy', 'live']) {
    const t = connection(src, c[src]);
    assert.throws(() => pgEnv(t, false));
    assert.match(pgEnv(t).PGOPTIONS, /read_only=on/);
  }
  const env = pgEnv(connection('staging', c.staging), false);
  assert.equal(env.PGSSLMODE, 'verify-full');
  assert.equal(env.PGSERVICE, undefined);
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.PGHOSTADDR, undefined);
  assert.equal(env.SUPABASE_SERVICE_ROLE_KEY, undefined);
});
test('missing/different/invalid encryption keys block copying without generating keys', () => {
  for (const value of ['', 'b'.repeat(64), 'bad']) {
    const c = credentials();
    c.staging.TWO_FACTOR_ENCRYPTION_KEY = value;
    assert.throws(() =>
      keyCompatibility(connection('legacy', c.legacy), connection('staging', c.staging)),
    );
  }
});
test('requires private credentials and rejects symlink backup paths', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-files-'));
  try {
    const file = path.join(root, 'credentials.json');
    fs.writeFileSync(file, JSON.stringify(credentials()), { mode: 0o644 });
    assert.throws(() => loadCredentials(file));
    fs.chmodSync(file, 0o600);
    assert.ok(loadCredentials(file).staging);
    fs.symlinkSync(root, path.join(root, 'link'));
    assert.throws(() => privateDirectory(path.join(root, 'link', 'copy')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('both full bundles verify before any destination write; receipt never authorizes legacy deletion', async () => {
  const f = fixture();
  try {
    const result = await execute(f.input);
    const first = f.calls.findIndex((c) => c[0] === 'restore');
    assert.ok(f.calls.findIndex((c) => c[0] === 'verifyBundle' && c[1] === 'staging') < first);
    assert.deepEqual(
      f.calls.filter((c) => c[0] === 'restore'),
      [['restore', 'staging', 'legacy']],
    );
    const r = JSON.parse(fs.readFileSync(result.receiptFile));
    assert.equal(r.legacyDeletionAllowed, false);
    assert.equal(r.destination, 'staging');
    assert.equal(fs.statSync(result.receiptFile).mode & 0o077, 0);
    assert.doesNotMatch(JSON.stringify(r), /private-password|sb_secret_private|a{64}/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
test('confirmation, maintenance, key or backup failure prevents all writes', async () => {
  for (const mode of ['confirmation', 'maintenance', 'keys', 'backup', 'drift']) {
    const f = fixture();
    try {
      if (mode === 'confirmation') f.input.confirmation = 'COPY LIVE';
      if (mode === 'maintenance') f.input.maintenance = 'yes';
      if (mode === 'keys') f.config.legacy.TWO_FACTOR_ENCRYPTION_KEY = '';
      if (mode === 'backup')
        f.driver.snapshot = async (t) => {
          if (t.role === 'staging') throw new Error('backup failed');
          return { directory: 'source', role: 'legacy' };
        };
      if (mode === 'drift')
        f.driver.assertUnchanged = async () => {
          throw new Error('changed');
        };
      await assert.rejects(execute(f.input));
      assert.equal(f.calls.filter((c) => c[0] === 'restore').length, 0);
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  }
});
test('a partial database/Auth/file failure restores the previous staging bundle and fails the command', async () => {
  for (const part of ['database', 'auth', 'storage']) {
    const f = fixture();
    try {
      f.driver.verify = async (t, b) => ({
        ...{ database: true, auth: true, storage: true },
        ...(b.role === 'legacy' ? { [part]: false } : {}),
      });
      await assert.rejects(execute(f.input), /previous staging snapshot was restored/);
      assert.deepEqual(
        f.calls.filter((c) => c[0] === 'restore'),
        [
          ['restore', 'staging', 'legacy'],
          ['restore', 'staging', 'staging'],
        ],
      );
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  }
});
test('failed recovery never reports success and preserves the private backup path', async () => {
  const f = fixture();
  try {
    f.driver.restore = async () => {
      throw new Error('private-password');
    };
    await assert.rejects(
      execute(f.input),
      (error) =>
        error.message.includes('Keep staging offline') &&
        !error.message.includes('private-password'),
    );
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
test('storage writes cannot address either source; auth headers stay off redirects', async () => {
  const calls = [],
    c = credentials();
  const d = createDriver({
    transport: async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true };
    },
  });
  for (const role of ['legacy', 'live'])
    await assert.rejects(d.request(connection(role, c[role]), 'POST', '/storage/v1/bucket', '{}'));
  assert.equal(calls.length, 0);
  await d.request(connection('staging', c.staging), 'POST', '/storage/v1/bucket', '{}');
  assert.ok(calls[0].url.startsWith('https://' + PROJECTS.staging));
  assert.equal(calls[0].opts.redirect, 'error');
  await assert.rejects(d.request(connection('staging', c.staging), 'DELETE', '/v1/projects/live'));
});
test('restore SQL discards sessions, rewrites only canonical Storage URLs, and checks every copied table', () => {
  const d = createDriver(),
    c = credentials(),
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-sql-'));
  try {
    const pub = path.join(root, 'pub.sql'),
      auth = path.join(root, 'auth.sql');
    fs.writeFileSync(pub, '-- PUBLIC');
    fs.writeFileSync(auth, '-- AUTH');
    const bundle = {
      manifest: {
        project: PROJECTS.legacy,
        files: [],
        info: {
          counts: [
            { schema: 'auth', name: 'users', count: '3' },
            { schema: 'auth', name: 'sessions', count: '7' },
            { schema: 'public', name: 'profiles', count: '3' },
            { schema: 'public', name: 'verified_mfa_sessions', count: '2' },
          ],
          textColumns: [
            {
              table_schema: 'public',
              table_name: 'profiles',
              column_name: 'avatar_url',
              data_type: 'text',
            },
          ],
          columns: [],
        },
      },
    };
    const sql = d.restoreSql(connection('staging', c.staging), bundle, pub, auth, {
      eventTriggers: [],
    });
    assert.match(sql, /session_replication_role=replica/);
    assert.match(sql, /DROP SCHEMA public CASCADE/);
    assert.match(sql, /TRUNCATE auth\."users",auth\."sessions"/);
    assert.match(sql, /"auth"\."sessions"\) <> 0/);
    assert.match(sql, /DELETE FROM public.verified_mfa_sessions/);
    assert.ok(sql.includes('https://' + PROJECTS.staging + '.supabase.co/storage/v1/object/'));
    assert.doesNotMatch(sql, /DATABASE_URL|private-password/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('staging may retain its own active key while covering source ciphertext with previous keys', () => {
  const c = credentials();
  c.staging.PASTORAL_ENCRYPTION_KEY = 'staging-independent-active-passphrase';
  c.staging.PASTORAL_ENCRYPTION_KEY_PREVIOUS_KEYS = JSON.stringify([
    c.legacy.PASTORAL_ENCRYPTION_KEY,
  ]);
  assert.doesNotThrow(() =>
    keyCompatibility(connection('legacy', c.legacy), connection('staging', c.staging)),
  );
  c.staging.PASTORAL_ENCRYPTION_KEY_PREVIOUS_KEYS = '[]';
  assert.throws(() =>
    keyCompatibility(connection('legacy', c.legacy), connection('staging', c.staging)),
  );
});

test('public RLS guard preservation is narrow and excludes its source function and ACL only', () => {
  const {
    validateEvents,
    preserveBefore,
    preserveAfter,
    skipProtectedFunction,
  } = require('../../scripts/ops/staging-copy-guards.cjs');
  const guard = {
    name: 'ensure_rls',
    event: 'ddl_command_end',
    enabled: 'O',
    owner: 'postgres',
    tags: ['CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO'],
    function_oid: '123',
    function_schema: 'public',
    function_name: 'rls_auto_enable',
    function_owner: 'postgres',
    arguments: '',
    result: 'event_trigger',
    security_definer: true,
    config: ['search_path=pg_catalog'],
  };
  assert.doesNotThrow(() => validateEvents([guard], 'postgres'));
  for (const changed of [
    { name: 'other' },
    { enabled: 'A' },
    { owner: 'other' },
    { config: null },
    { tags: null },
    { arguments: 'integer' },
  ])
    assert.throws(() => validateEvents([{ ...guard, ...changed }], 'postgres'));
  assert.throws(() => validateEvents([guard, { ...guard, name: 'second' }], 'postgres'));
  assert.match(
    preserveBefore([guard]),
    /ALTER FUNCTION public.rls_auto_enable\(\) SET SCHEMA belivrhq_copy_preserve/,
  );
  assert.match(preserveAfter([guard]), /SET SCHEMA public/);
  assert.doesNotMatch(
    preserveBefore([guard]) + preserveAfter([guard]),
    /(?:DROP|CREATE|ALTER) EVENT TRIGGER/,
  );
  for (const line of [
    '22; 1255 123 FUNCTION public rls_auto_enable() postgres',
    '23; 0 0 ACL public FUNCTION rls_auto_enable() postgres',
    '24; 0 0 COMMENT public FUNCTION rls_auto_enable() postgres',
  ])
    assert.equal(skipProtectedFunction(line, [guard]), true);
  assert.equal(
    skipProtectedFunction('25; 1255 124 FUNCTION public private_value() postgres', [guard]),
    false,
  );
});

test('Free-plan, freshness and transfer-budget failures stop before snapshots or writes', async () => {
  for (const modify of [
    (f) => {
      f.input.costPolicy = undefined;
    },
    (f) => {
      f.input.costPolicy.projects.staging.plan = 'Pro';
    },
    (f) => {
      f.input.costPolicy.projects.legacy.ref = PROJECTS.live;
    },
    (f) => {
      f.input.costPolicy.checkedAt = '2020-01-01T00:00:00Z';
    },
    (f) => {
      f.input.costPolicy.runner = 'hosted';
    },
    (f) => {
      f.input.costPolicy.maxEstimatedTransferBytes = 1;
    },
  ]) {
    const f = fixture();
    try {
      modify(f);
      await assert.rejects(execute(f.input));
      assert.equal(
        f.calls.some(([name]) => ['snapshot', 'restore'].includes(name)),
        false,
      );
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  }
  const d = createDriver({ statfs: () => ({ type: 0x01021994, bavail: 1e9, bsize: 4096 }) });
  assert.throws(
    () =>
      d.checkSpace(
        '/tmp',
        { databaseBytes: 1024, objects: [] },
        { databaseBytes: 1024, objects: [] },
      ),
    /persistent local storage/,
  );
});

test('only verified empty encrypted-record tables can omit a source key', () => {
  const c = credentials();
  delete c.legacy.PASTORAL_ENCRYPTION_KEY;
  const rows = Object.fromEntries(KEY_NAMES.map((k) => [k, 0]));
  assert.doesNotThrow(() =>
    keyCompatibility(connection('legacy', c.legacy), connection('staging', c.staging), rows),
  );
  rows.PASTORAL_ENCRYPTION_KEY = 1;
  assert.throws(() =>
    keyCompatibility(connection('legacy', c.legacy), connection('staging', c.staging), rows),
  );
  delete rows.PASTORAL_ENCRYPTION_KEY;
  assert.throws(() =>
    keyCompatibility(connection('legacy', c.legacy), connection('staging', c.staging), rows),
  );
});

test('encrypted bundles authenticate after reopening, reject tampering/wrong keys and remove plaintext scratch', async () => {
  const { createVault } = require('../../scripts/ops/staging-copy-vault.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-vault-test-'));
  const key = path.join(root, 'key'),
    wrong = path.join(root, 'wrong-key');
  fs.writeFileSync(key, 'a'.repeat(64), { mode: 0o600 });
  fs.writeFileSync(wrong, 'b'.repeat(64), { mode: 0o600 });
  const vault = createVault(key),
    wrongVault = createVault(wrong);
  try {
    const scratch = vault.workspace();
    for (const [name, body] of Object.entries({
      'database.dump': 'private database payload',
      'encryption-keys.json': 'private recovery keys',
      'object-0.bin': '',
    }))
      fs.writeFileSync(path.join(scratch, name), body, { mode: 0o600 });
    const bundle = await vault.seal(
      {
        directory: scratch,
        manifest: {
          version: 2,
          role: 'staging',
          project: PROJECTS.staging,
          files: [{ file: 'object-0.bin', object: { name: 'private/member/avatar.png' } }],
        },
      },
      path.join(root, 'backups'),
    );
    assert.equal(fs.existsSync(scratch), false);
    assert.equal(fs.existsSync(path.join(bundle.encryptedDirectory, 'database.dump')), false);
    assert.equal(
      fs.readFileSync(path.join(bundle.directory, 'database.dump'), 'utf8'),
      'private database payload',
    );
    for (const name of fs.readdirSync(bundle.encryptedDirectory)) {
      const file = path.join(bundle.encryptedDirectory, name);
      assert.equal(fs.statSync(file).mode & 0o077, 0);
      assert.equal(fs.readFileSync(file).includes(Buffer.from('private database payload')), false);
    }
    await assert.rejects(wrongVault.open(bundle.encryptedDirectory), /authenticated/);
    await vault.verify(bundle);
    const file = path.join(bundle.encryptedDirectory, 'database.dump.enc'),
      cipher = fs.readFileSync(file);
    cipher[22] ^= 1;
    fs.writeFileSync(file, cipher);
    await assert.rejects(vault.verify(bundle), /changed/);
    await assert.rejects(vault.open(bundle.encryptedDirectory), /authenticated/);
    const working = bundle.directory;
    vault.cleanup();
    assert.equal(fs.existsSync(working), false);
  } finally {
    vault.cleanup();
    wrongVault.cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('new Auth tables and provider credentials fail closed; transient authorization material is never restored', () => {
  const { reviewAuthTables } = require('../../scripts/ops/staging-copy-guards.cjs');
  const { preservedAuth } = require('../../scripts/ops/staging-copy-driver.cjs');
  assert.doesNotThrow(() =>
    reviewAuthTables([{ schema: 'auth', name: 'oauth_clients', count: '0' }]),
  );
  assert.throws(
    () => reviewAuthTables([{ schema: 'auth', name: 'oauth_clients', count: '1' }]),
    /provider/,
  );
  assert.throws(
    () => reviewAuthTables([{ schema: 'auth', name: 'future_login_tokens', count: '0' }]),
    /Unreviewed/,
  );
  for (const name of [
    'oauth_client_states',
    'oauth_consents',
    'webauthn_challenges',
    'scim_tokens',
    'sessions',
  ])
    assert.equal(preservedAuth(name), false);
  for (const name of ['users', 'identities', 'mfa_factors', 'webauthn_credentials'])
    assert.equal(preservedAuth(name), true);
});

test('canonical scoped JSON supports native key histories without requiring retired legacy credentials', () => {
  const { loadCopyConfig } = require('../../scripts/ops/staging-copy-config.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-config-'));
  try {
    const c = credentials(),
      file = path.join(root, 'copy.json'),
      canonical = path.join(root, 'vercel.json');
    const shared = {};
    for (const name of KEY_NAMES) {
      shared[name] = 'a'.repeat(64);
      shared[name + '_PREVIOUS_KEYS'] = ['b'.repeat(64)];
    }
    const remote = {
      shared,
      preview: {
        DATABASE_URL: c.staging.DATABASE_URL,
        SUPABASE_URL: c.staging.SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: c.staging.SUPABASE_SERVICE_ROLE_KEY,
      },
      production: {
        DATABASE_URL: c.live.DATABASE_URL,
        SUPABASE_URL: c.live.SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: c.live.SUPABASE_SERVICE_ROLE_KEY,
      },
    };
    delete c.legacy;
    fs.writeFileSync(file, JSON.stringify(c), { mode: 0o600 });
    fs.writeFileSync(canonical, JSON.stringify(remote), { mode: 0o600 });
    const loaded = loadCopyConfig(file, canonical);
    assert.equal(loaded.legacy, undefined);
    assert.deepEqual(loaded.staging.PASTORAL_ENCRYPTION_KEY_PREVIOUS_KEYS, ['b'.repeat(64)]);
    assert.doesNotThrow(() =>
      keyCompatibility(connection('live', loaded.live), connection('staging', loaded.staging)),
    );
    assert.equal(fs.readFileSync(canonical, 'utf8'), JSON.stringify(remote));
    remote.preview.PASTORAL_ENCRYPTION_KEY_PREVIOUS_KEYS = ['c'.repeat(64)];
    fs.writeFileSync(canonical, JSON.stringify(remote));
    assert.ok(
      loadCopyConfig(file, canonical).staging.PASTORAL_ENCRYPTION_KEY_PREVIOUS_KEYS.includes(
        'c'.repeat(64),
      ),
    );
    remote.preview.DATABASE_URL = c.live.DATABASE_URL;
    fs.writeFileSync(canonical, JSON.stringify(remote));
    assert.throws(() => loadCopyConfig(file, canonical));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('readiness authenticates every stored encryption purpose with the actual application helper', async () => {
  require('ts-node').register({
    transpileOnly: true,
    project: path.resolve(__dirname, '../../tsconfig.seed.json'),
  });
  const { encryptStored } = require('../../src/config/stored-encryption.ts');
  const { verifyCiphertexts } = require('../../scripts/ops/staging-copy-crypto.cjs');
  const values = credentials().legacy;
  const rows = {
    integration_accounts: {
      id: 'account',
      church_id: 'church',
      provider: 'test',
      ciphertext: encryptStored(
        'INTEGRATIONS_ENCRYPTION_KEY',
        values.INTEGRATIONS_ENCRYPTION_KEY,
        'private credentials fixture',
        'church:account:test:v1',
      ),
    },
    profile_authenticators: {
      user_id: 'user',
      secret_ciphertext: encryptStored(
        'TWO_FACTOR_ENCRYPTION_KEY',
        values.TWO_FACTOR_ENCRYPTION_KEY,
        'private authenticator fixture',
        'churchos:totp:v1:user',
      ),
    },
    pastoral_notes: {
      id: 'note',
      content: encryptStored(
        'PASTORAL_ENCRYPTION_KEY',
        values.PASTORAL_ENCRYPTION_KEY,
        'private pastoral fixture',
      ),
    },
  };
  const counts = Object.fromEntries(KEY_NAMES.map((k) => [k, 1]));
  const client = {
    query: async (sql) => ({
      rows: [rows[Object.keys(rows).find((t) => sql.includes('public.' + t))]],
    }),
  };
  assert.deepEqual(await verifyCiphertexts(client, counts, values), counts);
  const parts = rows.pastoral_notes.content.split(':');
  const altered = Buffer.from(parts[2], 'hex');
  altered[0] ^= 1;
  parts[2] = altered.toString('hex');
  rows.pastoral_notes.content = parts.join(':');
  await assert.rejects(
    verifyCiphertexts(client, counts, values),
    (error) =>
      error.message.includes('cannot authenticate') &&
      !error.message.includes('private pastoral fixture'),
  );
  await assert.rejects(
    verifyCiphertexts(client, { ...counts, PASTORAL_ENCRYPTION_KEY: 10001 }, values),
    /bound/,
  );
});

// Normal CLI operations must never revive the retired hosted source.
test('CLI rejects legacy before opening credentials or contacting a provider', () => {
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(
    process.execPath,
    [
      path.resolve(__dirname, '../../scripts/staging-copy.cjs'),
      'copy',
      '--source',
      'legacy',
      '--credentials',
      '/does-not-exist',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Legacy is retired/);
  assert.doesNotMatch(result.stderr, /ENOENT/);
});
