import { readFileSync } from 'fs';
import { resolve } from 'path';
import catalog from '../../../src/billing/usage-catalog.json';
describe('Usage catalogue parity', () => {
  it('keeps database enforcement exactly aligned with the displayed catalogue', () => {
    const sql = readFileSync(
      resolve(
        __dirname,
        '../../../prisma/migrations/20261213090000_church_usage_limits/migration.sql',
      ),
      'utf8',
    );
    const section = sql
      .split('INSERT INTO plan_usage_policies(resource,definition) VALUES\n')[1]
      .split(';\n\nINSERT INTO church_usage_anchors')[0];
    const definitions = [...section.matchAll(/\('[a-z_]+','(.*?)'::jsonb\)/g)].map(
      (match) => JSON.parse(match[1].replaceAll("''", "'")) as unknown,
    );
    expect(definitions).toEqual(catalog);
    expect(new Set(catalog.map((r) => r.key)).size).toBe(catalog.length);
  });
});
