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
      return { role: t.role };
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
    const sql = d.restoreSql(connection('staging', c.staging), bundle, pub, auth);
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
