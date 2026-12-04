#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const {
  PROJECTS,
  KEY_NAMES,
  CopyError,
  check,
  privateDirectory,
  makePlan,
  inspect,
  execute,
} = require('./ops/staging-copy.cjs');
const { createDriver } = require('./ops/staging-copy-driver.cjs');
async function main(args = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      source: { type: 'string' },
      credentials: { type: 'string' },
      'pg-bin': { type: 'string' },
      confirm: { type: 'string' },
      maintenance: { type: 'string' },
      directory: { type: 'string' },
      'backup-key-file': { type: 'string' },
      'cost-policy': { type: 'string' },
      'vercel-env-config': { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'staging-copy <init|plan|inspect|copy> --source live [--credentials FILE] [--pg-bin DIR]\nOptional: --vercel-env-config FILE --backup-key-file FILE --cost-policy FILE --directory DIR\nDestination is always the pinned staging project; there is no --to or live restore command.\ncopy additionally needs --confirm "<plan confirmation>" --maintenance STAGING_WRITERS_AND_OUTBOUND_STOPPED. Backups require persistent storage, a separate private encryption key and RAM scratch; the cost policy must confirm Free plans within seven days.',
    );
    return;
  }
  const command = positionals[0];
  check(
    positionals.length === 1 && ['init', 'plan', 'inspect', 'copy'].includes(command),
    'Use init, plan, inspect or copy.',
  );
  const root = path.resolve(__dirname, '..');
  const file = path.resolve(
    values.credentials || path.join(root, '.ops/staging-copy.credentials.json'),
  );
  const keyFile = path.resolve(
    values['backup-key-file'] || path.join(path.dirname(file), 'staging-copy.backup-key'),
  );
  const policyFile = path.resolve(
    values['cost-policy'] || path.join(path.dirname(file), 'staging-copy.cost.json'),
  );
  if (command === 'init') {
    check(
      !values.source && !values.confirm && !values.maintenance,
      'init accepts no copy operation.',
    );
    privateDirectory(path.dirname(file));
    const config = {};
    for (const role of ['live', 'staging']) {
      config[role] = {
        DATABASE_URL: '',
        SUPABASE_URL: `https://${PROJECTS[role]}.supabase.co`,
        SUPABASE_SERVICE_ROLE_KEY: '',
        PGSSLROOTCERT: 'system',
      };
      for (const key of KEY_NAMES) {
        config[role][key] = '';
        config[role][key + '_PREVIOUS_KEYS'] = '';
      }
    }
    if (!fs.existsSync(file))
      fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    privateDirectory(path.dirname(keyFile));
    if (!fs.existsSync(keyFile))
      fs.writeFileSync(keyFile, require('node:crypto').randomBytes(32).toString('hex') + '\n', {
        flag: 'wx',
        mode: 0o600,
      });
    privateDirectory(path.dirname(policyFile));
    if (!fs.existsSync(policyFile))
      fs.writeFileSync(
        policyFile,
        JSON.stringify(
          {
            version: 1,
            runner: 'local',
            backups: 'encrypted-local',
            checkedAt: null,
            maxEstimatedTransferBytes: 256 * 1024 * 1024,
            projects: Object.fromEntries(
              ['live', 'staging'].map((role) => [role, { ref: PROJECTS[role], plan: '' }]),
            ),
          },
          null,
          2,
        ) + '\n',
        { flag: 'wx', mode: 0o600 },
      );
    console.log(
      'Prepared private credentials, backup key and unverified local cost-policy files; existing files were preserved. Confirm Free plans before copying. Never share or commit these files.',
    );
    return;
  }
  check(
    values.source === 'live',
    'Legacy is retired. Use --source live; staging is the only destination.',
  );
  const credentials = require('./ops/staging-copy-config.cjs').loadCopyConfig(
      file,
      path.resolve(values['vercel-env-config'] || path.join(root, '.env.vercel.json')),
    ),
    plan = makePlan(values.source, credentials);
  if (command === 'plan') {
    console.log(JSON.stringify({ ...plan, networkAccess: false, databaseWrites: false }, null, 2));
    return;
  }
  const driver = createDriver({
    bin: values['pg-bin'] || credentials.POSTGRES_BIN || '',
    ...(command === 'copy'
      ? { vault: require('./ops/staging-copy-vault.cjs').createVault(keyFile) }
      : {}),
  });
  if (command === 'inspect') {
    const info = await inspect(values.source, credentials, driver);
    console.log(
      JSON.stringify(
        {
          ...plan,
          sourceTables: info.sourceInfo.counts.length,
          sourceUsers: info.sourceInfo.counts.find((t) => t.schema === 'auth' && t.name === 'users')
            ?.count,
          sourceObjects: info.sourceInfo.objects.length,
          stagingUsers: info.stagingInfo.counts.find(
            (t) => t.schema === 'auth' && t.name === 'users',
          )?.count,
          stagingObjects: info.stagingInfo.objects.length,
          postgresqlMajor: info.sourceInfo.major,
          databaseWrites: false,
        },
        null,
        2,
      ),
    );
    return;
  }
  const result = await execute({
    source: values.source,
    credentials,
    confirmation: values.confirm,
    maintenance: values.maintenance,
    directory: values.directory || path.join(root, '.ops/staging-copies'),
    driver,
    costPolicy: loadCredentials(policyFile),
  });
  console.log(
    JSON.stringify(
      {
        receipt: result.receiptFile,
        stagingBackup: result.stagingBackup,
        verification: result.verification,
        legacyDeletionAllowed: false,
      },
      null,
      2,
    ),
  );
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      error instanceof CopyError
        ? error.message
        : 'Staging copy stopped; sensitive error details suppressed. No source/live write operation exists.',
    );
    process.exitCode = 1;
  });
module.exports = { main };
