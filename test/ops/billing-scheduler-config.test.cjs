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
test('provisions the bounded native runtime and only reviewed environment keys after the checked-head gate', async () => {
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
        calls.push({ url, method: options.method, body: JSON.parse(options.body) });
        if (options.method === 'PATCH')
          return {
            ok: true,
            json: async () => ({
              id: profile.projectId,
              accountId: profile.orgId,
              resourceConfig: { fluid: true, functionDefaultTimeout: 300 },
            }),
          };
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
    assert.equal(calls.length, 2);
    assert.equal(calls[0].method, 'PATCH');
    assert.deepEqual(calls[0].body, {
      resourceConfig: { fluid: true, functionDefaultTimeout: 300 },
    });
    assert.equal(calls[1].method, 'POST');
    assert.deepEqual(
      calls[1].body.map((row) => row.key),
      ['CRON_SECRET', 'SUBSCRIPTION_AUTORENEW_ENABLED', 'FLUTTERWAVE_NOAUTH_APPROVED'],
    );
    assert.ok(calls[1].body.every((row) => row.type === 'encrypted' && row.target[0] === target));
  }
});
test('refuses missing credentials, unreviewed projects and unapproved charging before any write', async () => {
  for (const changes of [
    { CRON_SECRET: '' },
    { VERCEL_PROJECT_ID: 'prj_other' },
    { GITHUB_REF_NAME: 'feature' },
    { SUBSCRIPTION_AUTORENEW_ENABLED: 'true' },
    { SUBSCRIPTION_FLUTTERWAVE_CURRENCIES: 'USD,BTC' },
    { SUBSCRIPTION_FLUTTERWAVE_CURRENCIES: '' },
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
  assert.equal(config.framework, 'nestjs');
  assert.equal(config.fluid, true);
  assert.equal(config.functions, undefined);
});

test('refuses unconfirmed runtime settings before provisioning secrets', async () => {
  for (const change of [
    { id: 'other' },
    { accountId: 'other' },
    { resourceConfig: { fluid: false, functionDefaultTimeout: 300 } },
    { resourceConfig: { fluid: true, functionDefaultTimeout: 800 } },
  ]) {
    let calls = 0;
    await assert.rejects(
      () =>
        configureBillingJobs(
          base,
          async () => {
            calls++;
            return {
              ok: true,
              json: async () => ({
                id: profile.projectId,
                accountId: profile.orgId,
                resourceConfig: { fluid: true, functionDefaultTimeout: 300 },
                ...change,
              }),
            };
          },
          () => {},
        ),
      /did not confirm/,
    );
    assert.equal(calls, 1);
  }
});

test('configures approved USD and NGN collections without enabling automatic charging', async () => {
  const rows = [];
  const result = await configureBillingJobs(
    { ...base, SUBSCRIPTION_FLUTTERWAVE_CURRENCIES: 'USD,NGN' },
    async (_url, options) => {
      const body = JSON.parse(options.body);
      if (options.method === 'PATCH') return { ok: true, json: async () => ({ id: profile.projectId, accountId: profile.orgId, resourceConfig: body.resourceConfig }) };
      rows.push(...body);
      return { ok: true, json: async () => ({ created: [] }) };
    },
    () => {},
  );
  assert.equal(result.automaticChargesEnabled, false);
  assert.deepEqual(rows.find(row => row.key === 'SUBSCRIPTION_FLUTTERWAVE_CURRENCIES'), {
    key: 'SUBSCRIPTION_FLUTTERWAVE_CURRENCIES', value: 'USD,NGN', type: 'encrypted', target: ['preview'],
  });
  assert.equal(rows.find(row => row.key === 'FLUTTERWAVE_NOAUTH_APPROVED').value, 'false');
});
