const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const config = require('../../vercel.json');
const probe = `try {
  const { ConfigService } = require('@nestjs/config');
  const { BullModule, getQueueToken } = require('@nestjs/bullmq');
  const { LoggerModule } = require('nestjs-pino');
  if (!BullModule.forRoot || !LoggerModule.forRoot || getQueueToken('startup-probe') !== 'BullQueue_startup-probe') process.exit(3);
  if (new ConfigService({ startupProbe: true }).get('startupProbe') !== true) process.exit(2);
} catch (error) { process.stdout.write(error.code || 'unknown'); process.exitCode = 1; }`;
function load(options) {
  return spawnSync(process.execPath, ['-e', probe], {
    encoding: 'utf8', timeout: 15000, env: { ...process.env, NODE_OPTIONS: options },
  });
}
test('serverless default reproduces native ESM config startup failure', () => {
  const result = load('--no-experimental-require-module');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, 'ERR_REQUIRE_ESM');
});
test('versioned Vercel runtime opt-in loads the real config dependency', () => {
  assert.equal(config.env.NODE_OPTIONS, '--experimental-require-module');
  const result = load(`--no-experimental-require-module ${config.env.NODE_OPTIONS}`);
  assert.equal(result.status, 0, 'Real config dependency must load with the deployed runtime options');
});
