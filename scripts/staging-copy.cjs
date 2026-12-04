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
  loadCredentials,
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
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'staging-copy <init|plan|inspect|copy> --source <legacy|live> [--credentials FILE] [--pg-bin DIR]\nDestination is always the pinned staging project; there is no --to or live restore command.\ncopy additionally needs --confirm "<plan confirmation>" --maintenance STAGING_WRITERS_AND_OUTBOUND_STOPPED.',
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
  if (command === 'init') {
    check(
      !values.source && !values.confirm && !values.maintenance,
      'init accepts no copy operation.',
    );
    privateDirectory(path.dirname(file));
    const config = {};
    for (const role of Object.keys(PROJECTS)) {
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
    fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(
      'Created private copy credentials template. Fill it locally; never paste credentials into chat or commit it.',
    );
    return;
  }
  const credentials = loadCredentials(file),
    plan = makePlan(values.source, credentials);
  if (command === 'plan') {
    console.log(JSON.stringify({ ...plan, networkAccess: false, databaseWrites: false }, null, 2));
    return;
  }
  const driver = createDriver({ bin: values['pg-bin'] || '' });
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
