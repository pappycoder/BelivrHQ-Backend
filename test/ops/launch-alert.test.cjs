const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { deliver, probe } = require('../../scripts/launch-alert.cjs');
test('alert delivery is pinned, idempotent and contains no credentials', async () => {
  let captured;
  const result = await deliver(
    {
      key: 'synthetic-secret',
      from: 'BelivrHQ <test@example.invalid>',
      subject: 'TEST',
      text: 'Controlled probe',
      incident: 'incident-id',
    },
    async (url, options) => {
      captured = { url, options };
      return { ok: true, json: async () => ({ id: 'accepted' }) };
    },
  );
  assert.equal(result.recipient, 'belivrhq@gmail.com');
  assert.equal(captured.options.headers['Idempotency-Key'], 'incident-id');
  const body = JSON.parse(captured.options.body);
  assert.deepEqual(body.to, ['belivrhq@gmail.com']);
  assert(!captured.options.body.includes('synthetic-secret'));
});
test('lost acknowledgements retry the durable incident id and recover only once', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'belivrhq-alert-test-'));
  const stateFile = path.join(directory, 'incident.json');
  const options = {
    environment: 'staging',
    stateFile,
    scope: { RESEND_API_KEY: 'fixture', RESEND_FROM: 'test@example.invalid' },
  };
  let healthy = false,
    loseAck = true;
  const sends = [];
  const transport = async (url, init) => {
    if (url.includes('/health'))
      return {
        ok: healthy,
        json: async () => ({ data: { status: healthy ? 'healthy' : 'unhealthy' } }),
      };
    sends.push(init.headers['Idempotency-Key']);
    if (loseAck) throw new Error('Synthetic timeout after provider acceptance');
    return { ok: true, json: async () => ({ id: 'accepted' }) };
  };
  try {
    await probe(options, transport);
    await probe(options, transport);
    await assert.rejects(probe(options, transport), /timeout/);
    const pending = JSON.parse(fs.readFileSync(stateFile));
    assert.equal(pending.failures, 3);
    assert.equal(pending.pending.id, sends[0]);
    assert.equal(fs.statSync(stateFile).mode & 0o077, 0);
    loseAck = false;
    await probe(options, transport);
    assert.equal(sends[0], sends[1]);
    await probe(options, transport);
    assert.equal(sends.length, 2);
    healthy = true;
    loseAck = true;
    await assert.rejects(probe(options, transport), /timeout/);
    assert.equal(JSON.parse(fs.readFileSync(stateFile)).pending.kind, 'recovery');
    loseAck = false;
    await probe(options, transport);
    assert.equal(sends[2], sends[3]);
    await probe(options, transport);
    assert.equal(sends.length, 4);
    assert.equal(JSON.parse(fs.readFileSync(stateFile)).incident, null);
    await assert.rejects(probe({ ...options, environment: 'live' }, transport), /mismatched/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test('delivery test does not reset an active incident and unsafe state is refused', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'belivrhq-alert-test-'));
  const stateFile = path.join(directory, 'incident.json');
  const state = JSON.stringify({
    environment: 'staging',
    failures: 3,
    incident: 'incident',
    pending: null,
  });
  const options = {
    environment: 'staging',
    stateFile,
    scope: { RESEND_API_KEY: 'fixture', RESEND_FROM: 'test@example.invalid' },
    test: true,
  };
  try {
    fs.writeFileSync(stateFile, state, { mode: 0o600 });
    await probe(options, async () => ({ ok: true, json: async () => ({ id: 'accepted' }) }));
    assert.equal(fs.readFileSync(stateFile, 'utf8'), state);
    fs.chmodSync(stateFile, 0o644);
    await assert.rejects(
      probe(options, () => {
        throw new Error('must not send');
      }),
      /Private regular state/,
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test('provider refusal never claims success or inbox receipt', async () => {
  await assert.rejects(
    deliver(
      {
        key: 'fixture',
        from: 'test@example.invalid',
        subject: 'test',
        text: 'test',
        incident: 'id',
      },
      async () => ({ ok: false }),
    ),
    /did not accept/,
  );
  await assert.rejects(
    deliver({ key: '', from: '', subject: 'test' }, () => {
      throw new Error('must not send');
    }),
    /configuration/,
  );
});
