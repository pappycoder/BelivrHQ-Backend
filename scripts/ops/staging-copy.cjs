'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const PROJECTS = Object.freeze({
  legacy: 'annljgpicybzjtdsrqrt',
  live: 'wghdeciprsbeinglusbj',
  staging: 'knmlbctuukwsrxdwndst',
});
const KEY_NAMES = [
  'INTEGRATIONS_ENCRYPTION_KEY',
  'TWO_FACTOR_ENCRYPTION_KEY',
  'PASTORAL_ENCRYPTION_KEY',
];
class CopyError extends Error {}
function check(ok, message) {
  if (!ok) throw new CopyError(message);
}
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
function connection(role, values) {
  check(Object.hasOwn(PROJECTS, role), 'Unknown database role.');
  let url;
  try {
    url = new URL(values?.DATABASE_URL);
  } catch {
    throw new CopyError(`Configure ${role}.DATABASE_URL in the private credentials file.`);
  }
  const ref = PROJECTS[role],
    user = decodeURIComponent(url.username);
  check(
    ['postgres:', 'postgresql:'].includes(url.protocol) &&
      url.port !== '6543' &&
      (!url.port || url.port === '5432') &&
      url.pathname === '/postgres' &&
      !url.hash,
    'Use the Supabase direct or session-pooler PostgreSQL connection on port 5432.',
  );
  const direct = url.hostname === `db.${ref}.supabase.co` && user === 'postgres';
  const pooler =
    /^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) &&
    user === `postgres.${ref}`;
  check(
    direct || pooler,
    `The ${role} connection does not match its pinned Supabase project. A live destination is forbidden.`,
  );
  for (const key of url.searchParams.keys())
    check(
      [
        'sslmode',
        'sslrootcert',
        'schema',
        'pgbouncer',
        'connection_limit',
        'pool_timeout',
      ].includes(key),
      'Unsupported connection option.',
    );
  check(
    !url.searchParams.has('schema') || url.searchParams.get('schema') === 'public',
    'Unexpected database schema.',
  );
  check(
    !url.searchParams.has('pgbouncer') || url.searchParams.get('pgbouncer') === 'false',
    'Transaction pooling is not supported.',
  );
  check(
    url.password && values?.SUPABASE_SERVICE_ROLE_KEY,
    `Configure the ${role} database password and Supabase service key.`,
  );
  if (values.SUPABASE_URL)
    check(
      values.SUPABASE_URL.replace(/\/$/, '') === `https://${ref}.supabase.co`,
      'Supabase API and database identities differ.',
    );
  const key = values.SUPABASE_SERVICE_ROLE_KEY;
  check(typeof key === 'string' && !/[\r\n]/.test(key), 'Invalid service key.');
  if (key.split('.').length === 3) {
    let claims;
    try {
      claims = JSON.parse(Buffer.from(key.split('.')[1], 'base64url'));
    } catch {
      throw new CopyError('Malformed service key.');
    }
    check(
      claims.ref === ref && claims.role === 'service_role',
      'Service key belongs to another project or is not a service-role key.',
    );
  } else check(key.startsWith('sb_secret_'), 'Use a Supabase secret or service-role key.');
  return {
    role,
    ref,
    url,
    values,
    api: `https://${ref}.supabase.co`,
    ca: values.PGSSLROOTCERT || url.searchParams.get('sslrootcert') || 'system',
    writable: role === 'staging',
  };
}
function route(source, credentials) {
  check(
    ['legacy', 'live'].includes(source),
    'The source must be legacy or live. Staging is the only destination.',
  );
  const from = connection(source, credentials[source]),
    to = connection('staging', credentials.staging);
  check(
    from.ref !== to.ref && ![PROJECTS.live, PROJECTS.legacy].includes(to.ref),
    'Refusing to copy into a source/live database.',
  );
  return { from, to };
}
function pgEnv(target, readOnly = true) {
  check(
    readOnly || (target.role === 'staging' && target.ref === PROJECTS.staging),
    'Production database writes are forbidden.',
  );
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    LANG: 'C.UTF-8',
    PGHOST: target.url.hostname,
    PGPORT: '5432',
    PGDATABASE: 'postgres',
    PGUSER: decodeURIComponent(target.url.username),
    PGPASSWORD: decodeURIComponent(target.url.password),
    PGCONNECT_TIMEOUT: '10',
    PGSSLMODE: 'verify-full',
    PGSSLROOTCERT: target.ca,
    PGOPTIONS: `-c default_transaction_read_only=${readOnly ? 'on' : 'off'} -c statement_timeout=600000 -c lock_timeout=10000`,
  };
}
function configuredKeys(values, name) {
  const normalize = (key) => {
    check(
      typeof key === 'string' &&
        (name === 'PASTORAL_ENCRYPTION_KEY' ? key.length >= 16 : /^[a-f0-9]{64}$/i.test(key)),
      `Configure a valid ${name}; existing ciphertext keys cannot be regenerated.`,
    );
    return name === 'PASTORAL_ENCRYPTION_KEY' ? key : key.toLowerCase();
  };
  const active = normalize(values[name]);
  let previous = [];
  try {
    const raw = values[name + '_PREVIOUS_KEYS'];
    previous = Array.isArray(raw) ? raw : raw ? JSON.parse(raw) : [];
  } catch {
    throw new CopyError(`Invalid ${name}_PREVIOUS_KEYS JSON.`);
  }
  check(
    Array.isArray(previous) && previous.length <= 5,
    `${name}_PREVIOUS_KEYS must contain at most five keys.`,
  );
  return [...new Set([active, ...previous.map(normalize)])];
}
function keyCompatibility(from, to, encryptedRows) {
  for (const name of KEY_NAMES) {
    const staging = configuredKeys(to.values, name);
    check(
      name !== 'PASTORAL_ENCRYPTION_KEY' || !staging.includes('dev-only-change-in-production-32b'),
      'Development fallback keys cannot be used by staging; use reviewed re-encryption instead.',
    );
    if (encryptedRows !== undefined) {
      check(
        Number.isSafeInteger(encryptedRows[name]) && encryptedRows[name] >= 0,
        'Missing encrypted-record inventory.',
      );
      if (encryptedRows[name] === 0) continue;
    }
    const source = configuredKeys(from.values, name);
    check(
      source.every((key) => staging.includes(key)),
      `Staging ${name} active/previous keys do not cover the source key set. Configure staging key overlap before copying; no keys were changed.`,
    );
  }
}
function privateDirectory(directory) {
  const resolved = path.resolve(directory);
  let current = path.parse(resolved).root;
  for (const part of resolved.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    check(
      !fs.existsSync(current) || !fs.lstatSync(current).isSymbolicLink(),
      'Copy/backup directories cannot traverse symlinks.',
    );
  }
  fs.mkdirSync(resolved, { recursive: true, mode: 0o700 });
  fs.chmodSync(resolved, 0o700);
  return resolved;
}
function loadCredentials(file) {
  const stat = fs.lstatSync(file);
  check(
    stat.isFile() && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0,
    'Credentials must be a regular private file (chmod 600).',
  );
  let values;
  try {
    values = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new CopyError('Cannot parse the private credentials file.');
  }
  return values;
}
function makePlan(source, credentials) {
  const { from, to } = route(source, credentials);
  return {
    version: 1,
    source,
    sourceProject: from.ref,
    destination: 'staging',
    destinationProject: to.ref,
    scope: [
      'public schema and grants',
      'Auth users/password hashes and identities',
      'Storage bytes and ownership',
    ],
    replaceStaging: true,
    sourceWrites: false,
    sourceSessionsReused: false,
    confirmation: `REPLACE STAGING ${to.ref} FROM ${source.toUpperCase()} ${from.ref}`,
  };
}
async function inspect(source, credentials, driver) {
  const { from, to } = route(source, credentials);
  const sourceInfo = await driver.inspect(from),
    stagingInfo = await driver.inspect(to);
  await driver.compatible(sourceInfo, stagingInfo);
  keyCompatibility(from, to, sourceInfo.encryptedRows);
  return { ...makePlan(source, credentials), sourceInfo, stagingInfo };
}
async function execute({
  source,
  credentials,
  confirmation,
  maintenance,
  directory,
  driver,
  costPolicy,
}) {
  const plan = makePlan(source, credentials);
  check(
    confirmation === plan.confirmation,
    'Exact staging replacement confirmation is required. Nothing was changed.',
  );
  check(
    maintenance === 'STAGING_WRITERS_AND_OUTBOUND_STOPPED',
    'Stop staging API/Auth writes, workers, cron and outbound integrations first.',
  );
  const root = privateDirectory(directory);
  const lock = path.join(root, '.copy.lock');
  let fd;
  try {
    fd = fs.openSync(lock, 'wx', 0o600);
  } catch {
    throw new CopyError('Another copy is active, or a stale lock needs operator review.');
  }
  let backup,
    mutated = false;
  try {
    const evidence = await inspect(source, credentials, driver);
    const { from, to } = route(source, credentials);
    const cost = require('./staging-copy-cost.cjs').checkCost(
      costPolicy,
      source,
      evidence.sourceInfo,
      evidence.stagingInfo,
    );
    driver.checkSpace(root, evidence.sourceInfo, evidence.stagingInfo);
    // Both complete bundles (database, Auth, file bytes, key recovery) must verify before any write.
    const sourceBundle = await driver.snapshot(from, root);
    backup = await driver.snapshot(to, root);
    await driver.verifyBundle(sourceBundle);
    await driver.verifyBundle(backup);
    await driver.assertUnchanged(to, backup);
    mutated = true;
    await driver.restore(to, sourceBundle, { stagingBackup: backup });
    const verification = await driver.verify(to, sourceBundle, { stagingBackup: backup });
    check(
      verification.database && verification.auth && verification.storage,
      'Copy verification did not pass in full.',
    );
    const receipt = {
      ...plan,
      completedAt: new Date().toISOString(),
      cost,
      verification,
      sourceBundle: sourceBundle.encryptedDirectory || sourceBundle.directory,
      stagingBackup: backup.encryptedDirectory || backup.directory,
      applicationAcceptance:
        'pending: sign-in, tenant isolation, MFA/decryption and private file access',
      legacyDeletionAllowed: false,
    };
    const receiptFile = path.join(root, `receipt-${crypto.randomUUID()}.json`);
    fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    return {
      receiptFile,
      verification,
      stagingBackup: backup.encryptedDirectory || backup.directory,
      evidence,
    };
  } catch (error) {
    if (mutated && backup) {
      try {
        const { to } = route(source, credentials);
        await driver.verifyBundle(backup);
        await driver.restore(to, backup, { stagingBackup: backup });
        const result = await driver.verify(to, backup, { stagingBackup: backup });
        check(result.database && result.auth && result.storage, 'Incomplete staging recovery.');
      } catch {
        throw new CopyError(
          `Copy failed and staging recovery requires manual review. Keep staging offline. Private backup: ${backup.encryptedDirectory || backup.directory}`,
        );
      }
      throw new CopyError(
        'Copy failed; the previous staging snapshot was restored and verified. Source/live was never a write target.',
      );
    }
    throw error;
  } finally {
    driver.cleanupBundles?.();
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}
module.exports = {
  PROJECTS,
  KEY_NAMES,
  CopyError,
  check,
  digest,
  connection,
  route,
  pgEnv,
  keyCompatibility,
  configuredKeys,
  privateDirectory,
  loadCredentials,
  makePlan,
  inspect,
  execute,
};
