'use strict';
const fs = require('node:fs');
const { KEY_NAMES, check, connection, loadCredentials } = require('./staging-copy.cjs');
function loadCopyConfig(file, canonicalFile) {
  const credentials = loadCredentials(file);
  if (!fs.existsSync(canonicalFile)) return credentials;
  const canonical = loadCredentials(canonicalFile);
  check(
    canonical.shared && canonical.preview && canonical.production,
    'Expected shared, preview and production scopes in .env.vercel.json.',
  );
  const cryptoFields = KEY_NAMES.flatMap((name) => [name, name + '_PREVIOUS_KEYS']);
  for (const [role, scope] of [
    ['staging', 'preview'],
    ['live', 'production'],
  ]) {
    const values = { ...canonical.shared, ...canonical[scope] };
    for (const name of [
      'DATABASE_URL',
      'SUPABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
      ...cryptoFields,
    ])
      if (Object.hasOwn(values, name)) credentials[role][name] = values[name];
    connection(role, credentials[role]);
  }
  return credentials;
}
module.exports = { loadCopyConfig };
