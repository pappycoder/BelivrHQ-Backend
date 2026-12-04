const PROJECTS = {
  'pappycoder/BelivrHQ-Web': {
    workflow: 'BelivrHQ Web CI',
    check: 'Required web checks',
    prepare: 'Prepare checked web (primary)',
    promote: 'Promote checked web (primary)',
  },
  'pappycoder/BelivrHQ-Backend': {
    workflow: 'BelivrHQ Backend CI',
    check: 'Required backend checks',
    prepare: 'Prepare checked backend (primary)',
    promote: 'Promote checked backend (primary)',
  },
};
function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}
async function ensureStagingMainPr({ repository, runId, attempt, sha, ref, eventName, api }) {
  const project = PROJECTS[repository];
  requireThat(project, 'Repository is outside the reviewed release projects.');
  requireThat(
    eventName === 'push' && ref === 'refs/heads/staging',
    'Only staging pushes can open a main PR.',
  );
  requireThat(/^[a-f0-9]{40}$/.test(sha || ''), 'A complete checked SHA is required.');
  requireThat(
    /^[1-9][0-9]*$/.test(String(runId || '')) && /^[1-9][0-9]*$/.test(String(attempt || '')),
    'A workflow run and attempt are required.',
  );
  const prefix = `/repos/${repository}`;
  const run = await api(`${prefix}/actions/runs/${runId}/attempts/${attempt}`);
  requireThat(
    run.name === project.workflow &&
      /^\.github\/workflows\/ci\.yml(?:@[^@\s]+)?$/.test(run.path || ''),
    'Unexpected release workflow.',
  );
  requireThat(
    String(run.id) === String(runId) &&
      String(run.run_attempt) === String(attempt) &&
      run.event === 'push' &&
      run.head_branch === 'staging' &&
      run.head_sha === sha &&
      run.repository?.full_name === repository &&
      run.head_repository?.full_name === repository,
    'Release evidence does not match this repository, staging commit and attempt.',
  );
  // This job belongs to the run being inspected, which is normally still in progress.
  requireThat(
    (run.status === 'in_progress' && run.conclusion === null) ||
      (run.status === 'completed' && run.conclusion === 'success'),
    'Failed or incomplete release evidence cannot open a main PR.',
  );
  const jobs = [];
  for (let page = 1; page <= 10; page++) {
    const response = await api(
      `${prefix}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`,
    );
    requireThat(Array.isArray(response.jobs), 'Malformed release job evidence.');
    jobs.push(...response.jobs);
    if (response.jobs.length < 100) break;
    requireThat(page < 10, 'Release job evidence exceeded the pagination limit.');
  }
  for (const name of [project.check, project.prepare, project.promote]) {
    const matches = jobs.filter((job) => job.name === name);
    requireThat(
      matches.length === 1 &&
        matches[0].status === 'completed' &&
        matches[0].conclusion === 'success',
      'Required validation, candidate preparation and smoke-verified promotion must all succeed.',
    );
  }
  const currentHead = async () => {
    const branch = await api(`${prefix}/branches/staging`);
    requireThat(
      branch.commit?.sha === sha,
      'Staging moved after this accepted release; no PR was created.',
    );
  };
  await currentHead();
  const query = new URLSearchParams({
    state: 'open',
    base: 'main',
    head: `${repository.split('/')[0]}:staging`,
    per_page: '100',
  });
  const existing = async () => {
    const pulls = await api(`${prefix}/pulls?${query}`);
    requireThat(Array.isArray(pulls) && pulls.length <= 1, 'Ambiguous main PR evidence.');
    if (!pulls.length) return null;
    const pr = pulls[0];
    requireThat(
      pr.state === 'open' &&
        pr.base?.ref === 'main' &&
        pr.base?.repo?.full_name === repository &&
        pr.head?.ref === 'staging' &&
        pr.head?.repo?.full_name === repository &&
        pr.head.sha === sha &&
        Number.isSafeInteger(pr.number) &&
        pr.number > 0,
      'Main PR does not match the accepted staging head.',
    );
    return { state: 'existing', number: pr.number };
  };
  const open = await existing();
  if (open) {
    await currentHead();
    return open;
  }
  const compare = await api(`${prefix}/compare/main...${sha}`);
  requireThat(
    Number.isSafeInteger(compare.ahead_by) && compare.ahead_by >= 0 && Array.isArray(compare.files),
    'Malformed main comparison.',
  );
  if (compare.ahead_by === 0 || compare.files.length === 0) {
    await currentHead();
    return { state: 'no-changes' };
  }
  await currentHead();
  try {
    const pr = await api(`${prefix}/pulls`, {
      method: 'POST',
      body: {
        base: 'main',
        head: 'staging',
        title: 'Promote accepted staging to main',
        body: `Staging validation, deployment and post-release smoke checks passed for commit \`${sha}\` in [release run ${runId}, attempt ${attempt}](https://github.com/${repository}/actions/runs/${runId}/attempts/${attempt}).\n\nReview and merge manually using the existing branch protection rules. This automation does not approve or merge pull requests.`,
      },
    });
    requireThat(
      Number.isSafeInteger(pr.number) && pr.number > 0,
      'GitHub did not confirm main PR creation.',
    );
    await currentHead();
    return { state: 'created', number: pr.number };
  } catch (error) {
    if (error.status !== 422) throw error;
    await currentHead();
    const raced = await existing();
    if (!raced) throw error;
    return raced;
  }
}
function githubApi(token, transport = fetch) {
  requireThat(token, 'The job-scoped GitHub token is required.');
  return async (path, { method = 'GET', body } = {}) => {
    requireThat(
      path.startsWith('/repos/') &&
        !/[\r\n]/.test(path) &&
        (method === 'GET' ||
          (method === 'POST' && /^\/repos\/pappycoder\/BelivrHQ-(Web|Backend)\/pulls$/.test(path))),
      'Unsupported PR automation request.',
    );
    let response;
    try {
      response = await transport(`https://api.github.com${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new Error('GitHub PR request failed; transport details suppressed.');
    }
    if (!response.ok) {
      const error = new Error(
        `GitHub PR request failed (HTTP ${response.status}); response suppressed.`,
      );
      error.status = response.status;
      throw error;
    }
    try {
      return await response.json();
    } catch {
      throw new Error('GitHub returned invalid PR evidence; response suppressed.');
    }
  };
}
if (require.main === module) {
  ensureStagingMainPr({
    repository: process.env.GITHUB_REPOSITORY,
    runId: process.env.GITHUB_RUN_ID,
    attempt: process.env.GITHUB_RUN_ATTEMPT,
    sha: process.env.GITHUB_SHA,
    ref: process.env.GITHUB_REF,
    eventName: process.env.GITHUB_EVENT_NAME,
    api: githubApi(process.env.GH_TOKEN),
  })
    .then((result) =>
      console.log(
        `main: ${result.state}${result.number ? ` https://github.com/${process.env.GITHUB_REPOSITORY}/pull/${result.number}` : ''}`,
      ),
    )
    .catch(() => {
      console.error(
        'Staging-to-main PR creation failed. Check release evidence and the repository Actions PR-creation permission. No approval or merge was attempted.',
      );
      process.exitCode = 1;
    });
}
module.exports = { PROJECTS, ensureStagingMainPr, githubApi };
