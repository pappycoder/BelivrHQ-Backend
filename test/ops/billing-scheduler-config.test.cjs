const { test } = require('node:test');
const assert = require('node:assert/strict');
const { configureBillingJobs } = require('../../scripts/configure-billing-jobs.cjs');
const profile = require('../../config/releases.json').primary;
const base = {
  GITHUB_EVENT_NAME: 'push',
  GITHUB_REF_NAME: 'staging',
  GITHUB_SHA: 'a'.repeat(40),
  BACKEND_RELEASE_ENABLED: 'true',
  VERCEL_PROJECT_ID: profile.projectId,
  VERCEL_ORG_ID: profile.orgId,
  VERCEL_TOKEN: 'synthetic-vercel-token',
  CRON_SECRET: 's'.repeat(64),
};
test('provisions only reviewed environment keys after the checked-head gate', async () => {
  for (const [branch, target] of [
    ['staging', 'preview'],
    ['main', 'production'],
  ]) {
    const calls = [];
    let checked = false;
    const result = await configureBillingJobs(
      { ...base, GITHUB_REF_NAME: branch },
      async (url, options) => {
        assert.ok(checked);
        calls.push({ url, body: JSON.parse(options.body) });
        return { ok: true, json: async () => ({ created: [] }) };
      },
      () => {
        checked = true;
      },
    );
    assert.deepEqual(result, {
      environment: target,
      schedulerConfigured: true,
      automaticChargesEnabled: false,
    });
    assert.ok(calls[0].url.includes(profile.projectId));
    assert.deepEqual(
      calls[0].body.map((row) => row.key),
      ['CRON_SECRET', 'SUBSCRIPTION_AUTORENEW_ENABLED', 'FLUTTERWAVE_NOAUTH_APPROVED'],
    );
    assert.ok(calls[0].body.every((row) => row.type === 'encrypted' && row.target[0] === target));
  }
});
test('refuses missing credentials, unreviewed projects and unapproved charging before any write', async () => {
  for (const changes of [
    { CRON_SECRET: '' },
    { VERCEL_PROJECT_ID: 'prj_other' },
    { GITHUB_REF_NAME: 'feature' },
    { SUBSCRIPTION_AUTORENEW_ENABLED: 'true' },
  ])
    await assert.rejects(() =>
      configureBillingJobs(
        { ...base, ...changes },
        () => {
          throw Error('must not call provider');
        },
        () => {},
      ),
    );
});
test('does not disclose provider responses containing credential values', async () => {
  await assert.rejects(
    () =>
      configureBillingJobs(
        base,
        async () => ({
          ok: false,
          status: 403,
          json: async () => ({ error: { message: base.CRON_SECRET } }),
        }),
        () => {},
      ),
    (error) => error.message.includes('HTTP 403') && !error.message.includes(base.CRON_SECRET),
  );
});
test('native cron uses two daily Hobby-compatible calls and a bounded function duration', () => {
  const config = require('../../vercel.json');
  assert.equal(config.crons.length, 2);
  assert.deepEqual(config.crons.map((row) => row.path).sort(), [
    '/api/v1/jobs/billing/reconciliation',
    '/api/v1/jobs/billing/renewals',
  ]);
  for (const row of config.crons) assert.match(row.schedule, /^\d{1,2} \d{1,2} \* \* \*$/);
  assert.equal(config.functions['src/main.ts'].maxDuration, 300);
});
