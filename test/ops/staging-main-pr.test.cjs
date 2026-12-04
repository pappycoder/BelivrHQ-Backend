const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const yaml = require('js-yaml');
const { PROJECTS, ensureStagingMainPr, githubApi } = require('../../scripts/staging-main-pr.cjs');
function fixture(repository = 'pappycoder/BelivrHQ-Web') {
  const sha = 'a'.repeat(40),
    project = PROJECTS[repository];
  const state = {
    run: {
      id: 123,
      run_attempt: 2,
      name: project.workflow,
      path: '.github/workflows/ci.yml@refs/heads/staging',
      event: 'push',
      head_branch: 'staging',
      head_sha: sha,
      status: 'in_progress',
      conclusion: null,
      repository: { full_name: repository },
      head_repository: { full_name: repository },
    },
    jobs: [project.check, project.prepare, project.promote].map((name) => ({
      name,
      status: 'completed',
      conclusion: 'success',
    })),
    head: sha,
    open: [],
    compare: { ahead_by: 2, files: [{ filename: 'scripts/release.cjs' }] },
    calls: [],
    created: [],
  };
  const pr = () => ({
    number: 42,
    state: 'open',
    draft: true,
    body: 'Manual notes',
    base: { ref: 'main', repo: { full_name: repository } },
    head: { ref: 'staging', sha, repo: { full_name: repository } },
  });
  const api = async (path, options = {}) => {
    state.calls.push({ path, ...options });
    if (path.includes('/jobs?')) return { jobs: state.jobs };
    if (path.includes('/actions/runs/')) return state.run;
    if (path.endsWith('/branches/staging')) return { commit: { sha: state.head } };
    if (path.includes('/pulls?')) return state.open;
    if (path.includes('/compare/')) {
      if (state.moveOnCompare) state.head = 'b'.repeat(40);
      return state.compare;
    }
    if (path.endsWith('/pulls') && options.method === 'POST') {
      if (state.race) {
        state.open = [pr()];
        const error = new Error('duplicate');
        error.status = 422;
        throw error;
      }
      if (state.createError) throw state.createError;
      state.created.push(options.body);
      if (state.moveOnCreate) state.head = 'b'.repeat(40);
      return { number: 42 };
    }
    throw new Error('Unexpected API operation');
  };
  return {
    state,
    pr,
    input: {
      repository,
      runId: '123',
      attempt: '2',
      sha,
      ref: 'refs/heads/staging',
      eventName: 'push',
      api,
    },
  };
}
for (const repository of Object.keys(PROJECTS))
  test(`opens only a main PR after validated staging promotion: ${repository}`, async () => {
    const { input, state } = fixture(repository);
    assert.deepEqual(await ensureStagingMainPr(input), { state: 'created', number: 42 });
    assert.equal(state.created.length, 1);
    assert.equal(state.created[0].head, 'staging');
    assert.equal(state.created[0].base, 'main');
    assert.match(state.created[0].body, /attempt 2/);
    assert.ok(state.created[0].body.includes(input.sha));
    assert.ok(state.calls.some((call) => call.path.includes('/attempts/2/jobs?')));
    assert.ok(state.calls.every((call) => !/\/(merge|reviews)(\?|$)/.test(call.path)));
    assert.ok(
      state.calls.every(
        (call) => !call.method || (call.method === 'POST' && call.path.endsWith('/pulls')),
      ),
    );
  });
test('requires successful validation, preparation and smoke-verified promotion individually', async () => {
  for (let index = 0; index < 3; index++) {
    for (const conclusion of ['failure', 'cancelled', 'skipped', null]) {
      const { input, state } = fixture();
      state.jobs[index].conclusion = conclusion;
      await assert.rejects(ensureStagingMainPr(input));
      assert.equal(state.created.length, 0);
    }
    for (const status of ['in_progress', 'queued']) {
      const { input, state } = fixture();
      state.jobs[index].status = status;
      await assert.rejects(ensureStagingMainPr(input));
      assert.equal(state.created.length, 0);
    }
    for (const mode of ['missing', 'duplicate']) {
      const { input, state } = fixture();
      if (mode === 'missing') state.jobs.splice(index, 1);
      else state.jobs.push(state.jobs[index]);
      await assert.rejects(ensureStagingMainPr(input));
      assert.equal(state.created.length, 0);
    }
  }
});
test('rejects untrusted events, refs, repositories and malformed CI identities before API calls', async () => {
  for (const change of [
    { repository: 'attacker/fork' },
    { eventName: 'pull_request' },
    { ref: 'refs/heads/main' },
    { ref: 'refs/heads/feature' },
    { sha: 'bad' },
    { runId: '../123' },
    { attempt: 0 },
  ]) {
    const { input, state } = fixture();
    await assert.rejects(ensureStagingMainPr({ ...input, ...change }));
    assert.equal(state.calls.length, 0);
  }
});
test('rejects foreign or unsuccessful workflow evidence and rerun-attempt mismatches', async () => {
  for (const change of [
    { id: 124 },
    { run_attempt: 1 },
    { name: 'Other' },
    { path: '.github/workflows/other.yml' },
    { event: 'pull_request' },
    { head_branch: 'main' },
    { head_sha: 'b'.repeat(40) },
    { status: 'queued' },
    { conclusion: 'failure' },
    { status: 'completed', conclusion: null },
    { head_repository: { full_name: 'attacker/fork' } },
    { repository: { full_name: 'attacker/fork' } },
  ]) {
    const { input, state } = fixture();
    Object.assign(state.run, change);
    await assert.rejects(ensureStagingMainPr(input));
    assert.equal(state.created.length, 0);
  }
});
test('can recheck a completed successful run without bypassing promotion evidence', async () => {
  const { input, state } = fixture();
  state.run.status = 'completed';
  state.run.conclusion = 'success';
  assert.equal((await ensureStagingMainPr(input)).state, 'created');
});
test('reuses an existing PR without changing human notes, draft state, review or merge settings', async () => {
  const { input, state, pr } = fixture();
  state.open = [pr()];
  assert.deepEqual(await ensureStagingMainPr(input), { state: 'existing', number: 42 });
  assert.equal(state.open[0].body, 'Manual notes');
  assert.equal(state.open[0].draft, true);
  assert.equal(state.created.length, 0);
  assert.ok(state.calls.every((call) => !call.method));
});
test('rejects malformed, duplicate, forked or stale existing PR matches', async () => {
  for (const change of [
    { head: { ref: 'staging', sha: 'b'.repeat(40) } },
    { base: { ref: 'other' } },
    { state: 'closed' },
    { number: 0 },
  ]) {
    const { input, state, pr } = fixture();
    state.open = [{ ...pr(), ...change }];
    await assert.rejects(ensureStagingMainPr(input));
    assert.equal(state.created.length, 0);
  }
  const { input, state, pr } = fixture();
  state.open = [pr(), pr()];
  await assert.rejects(ensureStagingMainPr(input));
});
test('skips an empty main diff and still checks that staging has not moved', async () => {
  for (const compare of [
    { ahead_by: 0, files: [] },
    { ahead_by: 3, files: [] },
  ]) {
    const { input, state } = fixture();
    state.compare = compare;
    assert.deepEqual(await ensureStagingMainPr(input), { state: 'no-changes' });
    assert.equal(state.created.length, 0);
  }
});
test('refuses a stale staging head before creation, including a move during comparison', async () => {
  for (const field of ['head', 'moveOnCompare']) {
    const { input, state } = fixture();
    state[field] = field === 'head' ? 'b'.repeat(40) : true;
    await assert.rejects(ensureStagingMainPr(input), /Staging moved/);
    assert.equal(state.created.length, 0);
  }
  const { input, state } = fixture();
  state.moveOnCreate = true;
  await assert.rejects(ensureStagingMainPr(input), /Staging moved/);
});
test('handles duplicate-creation races but does not hide unrelated permission failures', async () => {
  const { input, state } = fixture();
  state.race = true;
  assert.deepEqual(await ensureStagingMainPr(input), { state: 'existing', number: 42 });
  const f = fixture();
  f.state.createError = Object.assign(new Error('denied'), { status: 403 });
  await assert.rejects(ensureStagingMainPr(f.input), /denied/);
});
test('bounds job pagination and rejects malformed comparison/job evidence', async () => {
  const f = fixture();
  f.state.compare = { ahead_by: 1 };
  await assert.rejects(ensureStagingMainPr(f.input));
  assert.equal(f.state.created.length, 0);
  const g = fixture();
  const base = g.input.api;
  await assert.rejects(
    ensureStagingMainPr({
      ...g.input,
      api: (path, opts) => (path.includes('/jobs?') ? {} : base(path, opts)),
    }),
  );
  let pages = 0;
  const h = fixture();
  const api = h.input.api;
  await assert.rejects(
    ensureStagingMainPr({
      ...h.input,
      api: (path, opts) => {
        if (!path.includes('/jobs?')) return api(path, opts);
        pages++;
        return { jobs: Array.from({ length: 100 }, () => ({ name: 'other' })) };
      },
    }),
    /pagination/,
  );
  assert.equal(pages, 10);
});
test('API transport suppresses errors, refuses redirects and cannot approve reviews or merge', async () => {
  const calls = [];
  const api = githubApi('private-token', async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ number: 42 }) };
  });
  await api('/repos/pappycoder/BelivrHQ-Web/pulls', {
    method: 'POST',
    body: { head: 'staging', base: 'main' },
  });
  assert.equal(calls[0].options.redirect, 'error');
  assert.ok(calls[0].options.signal instanceof AbortSignal);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer private-token');
  for (const path of [
    '/repos/pappycoder/BelivrHQ-Web/pulls/42/reviews',
    '/repos/pappycoder/BelivrHQ-Web/pulls/42/merge',
  ])
    await assert.rejects(api(path, { method: 'POST', body: {} }));
  assert.equal(calls.length, 1);
  await assert.rejects(
    githubApi('private-token', async () => {
      throw new Error('private-token');
    })('/repos/test/repo'),
    (error) => !error.message.includes('private-token'),
  );
  await assert.rejects(
    githubApi('private-token', async () => ({ ok: false, status: 403 }))('/repos/test/repo'),
    /HTTP 403/,
  );
  await assert.rejects(
    githubApi('private-token', async () => ({
      ok: true,
      json: async () => {
        throw new Error('private-token');
      },
    }))('/repos/test/repo'),
    /invalid PR evidence/,
  );
});
test('workflow runs only after staging promotion and exposes no deployment credentials or merge action', () => {
  const workflow = yaml.load(fs.readFileSync('.github/workflows/ci.yml', 'utf8'));
  const job = workflow.jobs['staging-pr'];
  assert.equal(job.needs, 'promote');
  assert.equal(job.if, "github.event_name == 'push' && github.ref == 'refs/heads/staging'");
  assert.deepEqual(job.permissions, {
    contents: 'read',
    actions: 'read',
    'pull-requests': 'write',
  });
  assert.equal(job.concurrency['cancel-in-progress'], false);
  assert.equal(job['continue-on-error'], undefined);
  assert.equal(job.environment, undefined);
  const checkout = job.steps.find((s) => s.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.with.ref, '${{ github.sha }}');
  assert.equal(checkout.with['persist-credentials'], false);
  const execution = job.steps.find((s) => s.run === 'node scripts/staging-main-pr.cjs');
  assert.deepEqual(execution.env, { GH_TOKEN: '${{ github.token }}' });
  assert.ok(job.steps.every((s) => !s.run || !/npm|gh pr merge|--auto|approve/.test(s.run)));
});
