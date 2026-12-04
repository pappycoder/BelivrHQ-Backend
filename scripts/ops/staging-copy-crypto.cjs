'use strict';
const path = require('node:path');
const { check, CopyError, configuredKeys } = require('./staging-copy.cjs');
let decryptStored;
function decryptor() {
  if (!decryptStored) {
    // Reuse the application's exact formats, salts and authenticated-data rules.
    // No Nest application, providers, workers or network clients are started.
    require('ts-node').register({
      transpileOnly: true,
      project: path.resolve(__dirname, '../../tsconfig.seed.json'),
    });
    decryptStored = require('../../src/config/stored-encryption.ts').decryptStored;
  }
  return decryptStored;
}
const PURPOSES = {
  INTEGRATIONS_ENCRYPTION_KEY: {
    table: 'integration_accounts',
    columns: 'id,church_id,provider,ciphertext',
    value: 'ciphertext',
    aad: (r) => `${r.church_id}:${r.id}:${r.provider}:v1`,
  },
  TWO_FACTOR_ENCRYPTION_KEY: {
    table: 'profile_authenticators',
    columns: 'user_id,secret_ciphertext',
    value: 'secret_ciphertext',
    aad: (r) => `churchos:totp:v1:${r.user_id}`,
  },
  PASTORAL_ENCRYPTION_KEY: {
    table: 'pastoral_notes',
    columns: 'id,content',
    value: 'content',
    aad: () => undefined,
  },
};
async function verifyCiphertexts(client, counts, values) {
  const verified = {};
  for (const [purpose, spec] of Object.entries(PURPOSES)) {
    const count = counts[purpose];
    check(
      Number.isSafeInteger(count) && count >= 0 && count <= 10000,
      'Encrypted-record inventory exceeds the reviewed bound.',
    );
    verified[purpose] = 0;
    if (!count) continue;
    const keys = configuredKeys(values, purpose);
    for (let offset = 0; offset < count; offset += 100) {
      const rows = (
        await client.query(
          `SELECT ${spec.columns} FROM public.${spec.table} ORDER BY ${spec.table === 'profile_authenticators' ? 'user_id' : 'id'} LIMIT 100 OFFSET $1`,
          [offset],
        )
      ).rows;
      for (const row of rows) {
        try {
          decryptor()(purpose, keys, row[spec.value], spec.aad(row));
        } catch {
          throw new CopyError(
            `Configured ${purpose} keys cannot authenticate existing records. Recover the correct historical key or review damaged ciphertext before copying; no plaintext was displayed.`,
          );
        }
        verified[purpose]++;
      }
    }
    check(verified[purpose] === count, 'Encrypted-record inventory changed during verification.');
  }
  return verified;
}
module.exports = { verifyCiphertexts };
