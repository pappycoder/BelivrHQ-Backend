const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classifyRuntimeLogs, runtimeDiagnostics } = require('../../scripts/lib/runtime-diagnostics.cjs');
test('startup diagnostics expose allowlisted signals while excluding credentials and arbitrary messages', () => {
  const secret = 'synthetic-private-credential';
  const raw = `Error: Cannot find module './config.module.js' MODULE_NOT_FOUND\n/var/task/node_modules/@nestjs/config/dist/index.js\n${secret}\npostgresql://private:password@host/db`;
  assert.deepEqual(classifyRuntimeLogs(raw), { codes: ['MODULE_NOT_FOUND'], categories: ['missing-module'], packages: ['@nestjs/config'] });
  const report = runtimeDiagnostics({}, 'dpl_test', () => raw);
  for (const value of [secret, 'postgresql', 'password', 'config.module.js']) assert.equal(report.includes(value), false);
});
test('diagnostic collection failures do not replace readiness refusal or expose errors', () => {
  assert.equal(runtimeDiagnostics({}, 'https://canonical.example', () => { throw Error('must not run'); }), '');
  assert.match(runtimeDiagnostics({}, 'dpl_test', () => { throw Error('private'); }), /unavailable/);
  assert.equal(runtimeDiagnostics({}, 'dpl_test', () => { throw Error('private'); }).includes('private'), false);
});
