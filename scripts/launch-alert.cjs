#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { randomUUID } = require('node:crypto');
const RECIPIENT = 'belivrhq@gmail.com';
async function deliver({ key, from, subject, text, incident }, transport = fetch) {
  if (!key || !from) throw new Error('Verified company sender configuration required.');
  const response = await transport('https://api.resend.com/emails', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': incident,
    },
    body: JSON.stringify({ from, to: [RECIPIENT], subject, text }),
  });
  if (!response.ok)
    throw Object.assign(new Error('Alert provider did not accept delivery.'), {
      code: 'PROVIDER_REJECTED',
      status: response.status,
    });
  if (!(await response.json()).id)
    throw Object.assign(new Error('Alert provider did not accept delivery.'), {
      code: 'PROVIDER_ACK_MISSING',
    });
  return { accepted: true, recipient: RECIPIENT, inboxReceipt: 'must be confirmed by operator' };
}
function saveState(file, state) {
  const temporary = path.join(path.dirname(file), `.launch-alert-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
async function probe({ environment, stateFile, scope, test = false }, transport = fetch) {
  let state = { environment, incident: null, failures: 0, pending: null };
  if (fs.existsSync(stateFile)) {
    const stat = fs.lstatSync(stateFile);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.mode & 0o077 || stat.size > 16384)
      throw new Error('Private regular state required.');
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (
      (saved.environment && saved.environment !== environment) ||
      !Number.isSafeInteger(saved.failures) ||
      saved.failures < 0 ||
      (saved.incident !== null && typeof saved.incident !== 'string') ||
      (saved.pending &&
        (!['failure', 'recovery'].includes(saved.pending.kind) ||
          typeof saved.pending.id !== 'string'))
    )
      throw new Error('Invalid or mismatched incident state.');
    state = { ...state, ...saved, environment };
  }
  if (test) {
    await deliver(
      {
        key: scope.RESEND_API_KEY,
        from: scope.RESEND_FROM,
        incident: `belivrhq-alert-test/${randomUUID()}`,
        subject: `BelivrHQ ${environment} TEST alert`,
        text: 'Controlled launch-readiness alert. Reply to the operator to confirm inbox receipt. No customer action or charge was performed.',
      },
      transport,
    );
    return {
      environment,
      healthy: null,
      alertAccepted: true,
      inboxReceipt: 'operator verification required',
      workers: 'not certified',
    };
  }
  let healthy = false;
  try {
    const response = await transport(
      environment === 'live'
        ? 'https://api.belivrhq.com/api/v1/health'
        : 'https://staging-api.belivrhq.com/api/v1/health',
      { redirect: 'error', signal: AbortSignal.timeout(10000) },
    );
    const data = await response.json();
    healthy = response.ok && (data.data ?? data).status === 'healthy';
  } catch {
    /* Probe diagnostics contain no customer records. */
  }
  // Retry an unacknowledged notification before creating a later transition.
  if (!state.pending) {
    if (healthy) {
      state.failures = 0;
      if (state.incident) state.pending = { kind: 'recovery', id: state.incident + '/recovered' };
    } else {
      state.failures++;
      if (state.failures >= 3 && !state.incident) {
        state.incident = `belivrhq-health/${environment}/${randomUUID()}`;
        state.pending = { kind: 'failure', id: state.incident };
      }
    }
  }
  // Persist the idempotency key BEFORE contacting the provider: a timeout or crash
  // after provider acceptance must retry the same notification, not invent another.
  saveState(stateFile, state);
  const pending = state.pending;
  if (pending) {
    await deliver(
      {
        key: scope.RESEND_API_KEY,
        from: scope.RESEND_FROM,
        incident: pending.id,
        subject: `BelivrHQ ${environment} health ${pending.kind === 'failure' ? 'failure' : 'recovered'}`,
        text:
          pending.kind === 'failure'
            ? 'Three consecutive core health probes failed. Review the deployment, database and Redis using the recovery runbook. Worker hosting remains separately held; this probe is not a worker-capacity certificate.'
            : 'Core health recovered. Review the incident before resuming campaigns.',
      },
      transport,
    );
    if (pending.kind === 'recovery') state.incident = null;
    state.pending = null;
    saveState(stateFile, state);
  }
  return {
    environment,
    healthy,
    alertAccepted: !!pending,
    inboxReceipt: 'operator verification required',
    workers: 'not certified',
  };
}
async function main() {
  const { values } = parseArgs({
    options: {
      config: { type: 'string' },
      state: { type: 'string' },
      environment: { type: 'string', default: 'staging' },
      test: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(
      'launch-alert --config PRIVATE_VERCEL_CONFIG --state PRIVATE_STATE_FILE --environment staging|live [--test]. One bounded health probe; deduplicates incidents. Run every minute using an existing approved scheduler. --test sends one labelled delivery check.',
    );
    return;
  }
  if (!['staging', 'live'].includes(values.environment) || !values.config || !values.state)
    throw new Error('Explicit configuration, state and environment required.');
  const stat = fs.lstatSync(values.config);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.mode & 0o077)
    throw new Error('Private regular config required.');
  const config = JSON.parse(fs.readFileSync(values.config, 'utf8'));
  const scope = {
    ...config.shared,
    ...config[values.environment === 'live' ? 'production' : 'preview'],
  };
  console.log(
    JSON.stringify(
      await probe({
        environment: values.environment,
        stateFile: values.state,
        scope,
        test: values.test,
      }),
    ),
  );
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      JSON.stringify({
        error: 'Alert probe/delivery failed; incident state was not acknowledged.',
        code: error.code === 'PROVIDER_REJECTED' ? error.code : 'CONFIGURATION_OR_TRANSPORT',
        status: error.status || null,
      }),
    );
    process.exitCode = 1;
  });
module.exports = { deliver, probe };
