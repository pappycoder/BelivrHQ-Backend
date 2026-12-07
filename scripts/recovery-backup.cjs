#!/usr/bin/env node
'use strict';
// Backup only: this command has no restore, copy or destination database operation.
const path = require('node:path');
const { parseArgs } = require('node:util');
const {
  CopyError,
  connection,
  check,
  loadCredentials,
  privateDirectory,
} = require('./ops/staging-copy.cjs');
const { loadCopyConfig } = require('./ops/staging-copy-config.cjs');
const { createDriver } = require('./ops/staging-copy-driver.cjs');
const { createVault } = require('./ops/staging-copy-vault.cjs');
const { checkCost } = require('./ops/staging-copy-cost.cjs');
async function main() {
  const { values } = parseArgs({
    options: {
      environment: { type: 'string', default: 'staging' },
      credentials: { type: 'string' },
      'backup-key-file': { type: 'string' },
      'cost-policy': { type: 'string' },
      directory: { type: 'string' },
      'pg-bin': { type: 'string' },
      'vercel-env-config': { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'recovery-backup --environment staging|live --credentials PRIVATE_FILE --backup-key-file PRIVATE_KEY --cost-policy PRIVATE_FILE --directory ENCRYPTED_OFFSITE_SYNC_DIRECTORY [--pg-bin DIRECTORY]. Read-only full public/Auth/file snapshot; never replaces a database.',
    );
    return;
  }
  const environment = values.environment;
  check(['staging', 'live'].includes(environment), 'Choose staging or live.');
  for (const name of ['credentials', 'backup-key-file', 'cost-policy', 'directory'])
    check(values[name], `Explicit --${name} is required.`);
  const credentials = loadCopyConfig(
    values.credentials,
    values['vercel-env-config'] || path.resolve('.env.vercel.json'),
  );
  const target = connection(environment, credentials[environment]);
  const vault = createVault(values['backup-key-file']);
  const driver = createDriver({ bin: values['pg-bin'] || '', vault });
  try {
    const info = await driver.inspect(target);
    // Conservatively use the existing reviewed two-snapshot cost bound.
    checkCost(loadCredentials(values['cost-policy']), environment, info, info);
    driver.checkSpace(privateDirectory(path.resolve(values.directory)), info, info);
    const bundle = await driver.snapshot(target, privateDirectory(path.resolve(values.directory)));
    await driver.verifyBundle(bundle);
    console.log(
      JSON.stringify({
        status: 'verified-encrypted-snapshot',
        environment,
        backup: bundle.encryptedDirectory,
        createdAt: bundle.manifest.createdAt,
        databaseWrites: false,
        fullHostedRestore: 'not verified',
        externalConfiguration: 'separate inventory required',
      }),
    );
  } finally {
    vault.cleanup();
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      error instanceof CopyError
        ? error.message
        : 'Recovery backup stopped; private configuration/transport details suppressed. No database restore was attempted.',
    );
    process.exitCode = 1;
  });
module.exports = { main };
