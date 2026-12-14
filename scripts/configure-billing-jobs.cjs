#!/usr/bin/env node
const { settings, assertCurrentHead, ReleaseError } = require('./lib/release-gate.cjs');
async function configureBillingJobs(env, request = fetch, checkHead = assertCurrentHead) {
  const target = settings(env);
  const secret = env.CRON_SECRET;
  if (!/^[A-Za-z0-9_-]{32,512}$/.test(secret || ''))
    throw new ReleaseError('Configure CRON_SECRET in the matching GitHub deployment environment.');
  const enabled = env.SUBSCRIPTION_AUTORENEW_ENABLED || 'false',
    approved = env.FLUTTERWAVE_NOAUTH_APPROVED || 'false';
  if (
    !['true', 'false'].includes(enabled) ||
    !['true', 'false'].includes(approved) ||
    (enabled === 'true' && approved !== 'true')
  )
    throw new ReleaseError('Invalid automatic-payment approval configuration.');
  // Owner-confirmed card collection currencies; independent of NOAUTH renewal approval.
  const currencies = env.SUBSCRIPTION_FLUTTERWAVE_CURRENCIES;
  if (currencies !== undefined && !/^(USD|NGN)(,(USD|NGN))*$/.test(currencies))
    throw new ReleaseError('Invalid reviewed subscription collection currencies.');
  checkHead(env);
  const runtimeResponse = await request(
    `https://api.vercel.com/v9/projects/${env.VERCEL_PROJECT_ID}?teamId=${env.VERCEL_ORG_ID}`,
    {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${env.VERCEL_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resourceConfig: { fluid: true, functionDefaultTimeout: 300 } }),
      signal: AbortSignal.timeout(30000),
    },
  );
  const runtime = await runtimeResponse.json();
  if (!runtimeResponse.ok || runtime.error)
    throw new ReleaseError(
      `Runtime configuration failed (HTTP ${runtimeResponse.status}); provider output suppressed.`,
    );
  if (
    runtime.id !== env.VERCEL_PROJECT_ID ||
    runtime.accountId !== env.VERCEL_ORG_ID ||
    runtime.resourceConfig?.fluid !== true ||
    runtime.resourceConfig?.functionDefaultTimeout !== 300
  )
    throw new ReleaseError(
      'Runtime configuration did not confirm the reviewed project and duration.',
    );
  const data = [
    { key: 'CRON_SECRET', value: secret },
    { key: 'SUBSCRIPTION_AUTORENEW_ENABLED', value: enabled },
    { key: 'FLUTTERWAVE_NOAUTH_APPROVED', value: approved },
    ...(currencies ? [{ key: 'SUBSCRIPTION_FLUTTERWAVE_CURRENCIES', value: [...new Set(currencies.split(','))].join(',') }] : []),
  ].map((item) => ({ ...item, type: 'encrypted', target: [target.environment] }));
  const response = await request(
    `https://api.vercel.com/v10/projects/${env.VERCEL_PROJECT_ID}/env?teamId=${env.VERCEL_ORG_ID}&upsert=true`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.VERCEL_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(30000),
    },
  );
  const result = await response.json();
  if (!response.ok || result.error || result.errors?.length)
    throw new ReleaseError(
      `Scheduler environment configuration failed (HTTP ${response.status}); provider output suppressed.`,
    );
  return {
    environment: target.environment,
    schedulerConfigured: true,
    automaticChargesEnabled: enabled === 'true',
  };
}
if (require.main === module)
  configureBillingJobs(process.env)
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(
        error instanceof ReleaseError
          ? error.message
          : 'Scheduler configuration failed; values were not logged.',
      );
      process.exitCode = 1;
    });
module.exports = { configureBillingJobs };
