// Dependency-free release safety; mirrored in both application repositories.
const { spawnSync } = require('node:child_process');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function createReleaseSafety({
  ReleaseError,
  execute,
  settings,
  command,
  healthy,
  profiles,
  backend,
}) {
  const hash = (value) => /^[a-f0-9]{40}$/.test(value || '');
  const id = (value) => /^dpl_[a-zA-Z0-9]+$/.test(value || '');
  const number = (value) => /^[1-9][0-9]*$/.test(String(value || ''));
  function context(env) {
    if (
      !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY || '') ||
      !number(env.GITHUB_RUN_ID) ||
      !number(env.GITHUB_RUN_ATTEMPT)
    )
      throw new ReleaseError('Release requires a repository and workflow run/attempt identity.');
  }
  function tree(env, runner, path = 'HEAD^{tree}') {
    const value = execute('git', ['rev-parse', path], runner).trim();
    if (!hash(value)) throw new ReleaseError('Cannot verify release source tree.');
    return value;
  }
  function metadata(env, runner) {
    context(env);
    return {
      releaseSafetyVersion: '1',
      releaseRepository: env.GITHUB_REPOSITORY,
      releaseRunId: env.GITHUB_RUN_ID,
      releaseRunAttempt: env.GITHUB_RUN_ATTEMPT,
      releaseSourceTree: tree(env, runner),
      ...(backend ? { releaseDatabaseTree: tree(env, runner, 'HEAD:prisma') } : {}),
    };
  }
  function github(env, runner, path) {
    context(env);
    if (!env.GH_TOKEN)
      throw new ReleaseError('Staging acceptance requires the read-only workflow token.');
    try {
      return JSON.parse(
        execute(
          'gh',
          ['api', `repos/${env.GITHUB_REPOSITORY}/${path}`],
          (program, args, options) => {
            const childEnv = { ...process.env, GH_TOKEN: env.GH_TOKEN };
            delete childEnv.VERCEL_TOKEN;
            return runner(program, args, {
              ...options,
              timeout: 30000,
              maxBuffer: 1048576,
              env: childEnv,
            });
          },
        ),
      );
    } catch {
      throw new ReleaseError('Cannot verify GitHub release evidence; response suppressed.');
    }
  }
  function alias(env, domain, vc) {
    const value = JSON.parse(
      vc(['api', `/v4/aliases/${domain}?projectId=${env.VERCEL_PROJECT_ID}`]),
    );
    if (
      value.alias !== domain ||
      value.projectId !== env.VERCEL_PROJECT_ID ||
      !id(value.deploymentId) ||
      value.redirect ||
      value.microfrontends
    )
      throw new ReleaseError('Cannot verify canonical domain deployment ownership.');
    return value.deploymentId;
  }
  function deployment(env, deploymentId, vc, production) {
    if (!id(deploymentId)) throw new ReleaseError('Invalid release deployment identity.');
    const info = JSON.parse(vc(['api', `/v13/deployments/${deploymentId}`]));
    if (
      info.id !== deploymentId ||
      info.projectId !== env.VERCEL_PROJECT_ID ||
      info.readyState !== 'READY' ||
      (production
        ? info.target !== 'production'
        : ![null, undefined, 'preview'].includes(info.target) || !!info.customEnvironment)
    )
      throw new ReleaseError('Cannot verify release deployment project, state or environment.');
    return info;
  }
  function probe(env, runner, domain, path) {
    // Public routing must work without deployment-protection bypass credentials.
    const output = execute(
      'curl',
      [
        '--silent',
        '--show-error',
        '--max-time',
        '20',
        '--max-filesize',
        '1048576',
        '--header',
        'Cache-Control: no-cache',
        '--write-out',
        '\n__RELEASE_HTTP_STATUS__:%{http_code}',
        `https://${domain}${path}`,
      ],
      runner,
    );
    const status = /\n__RELEASE_HTTP_STATUS__:(\d{3})\s*$/.exec(output);
    if (!status) throw new ReleaseError('Smoke response has no HTTP status.');
    return { status: Number(status[1]), body: output.slice(0, status.index) };
  }
  async function smoke(env, target, expected, vc, runner, wait, rounds = 3) {
    for (let round = 0; round < rounds; round++) {
      let passed = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          if (alias(env, target.domain, vc) !== expected) throw new Error();
          const ready = probe(
            env,
            runner,
            target.domain,
            backend ? '/api/v1/health/ready' : '/api/health/ready',
          );
          if (ready.status !== 200 || !healthy(JSON.parse(ready.body), target)) throw new Error();
          const page = probe(
            env,
            runner,
            target.domain,
            backend ? '/api/v1/profiles/me' : '/login',
          );
          if (
            backend
              ? page.status !== 401 ||
                !JSON.parse(page.body) ||
                JSON.parse(page.body).success === true
              : page.status !== 200 || !/<html[\s>]/i.test(page.body)
          )
            throw new Error();
          if (alias(env, target.domain, vc) !== expected) throw new Error();
          passed = true;
          break;
        } catch {
          /* Never print public bodies, CLI output or provider errors. */
        }
        if (attempt < 2) await wait(2000);
      }
      if (!passed)
        throw new ReleaseError(
          'Public release smoke checks failed (routing, readiness or application contract).',
        );
      if (round < rounds - 1) await wait(10000);
    }
  }
  async function assertStagingAcceptance(env, runner = spawnSync, wait = delay) {
    if (settings(env).environment !== 'production') return;
    context(env);
    const vc = command(env, runner);
    const staging = profiles[env.RELEASE_PROFILE || 'primary'].staging;
    const candidate = alias(env, staging.domain, vc);
    const info = deployment(env, candidate, vc, false);
    const meta = info.meta || {};
    if (
      meta.releaseSafetyVersion !== '1' ||
      meta.releaseRepository !== env.GITHUB_REPOSITORY ||
      !number(meta.releaseRunId) ||
      !number(meta.releaseRunAttempt) ||
      !hash(meta.readinessReleaseSha) ||
      meta.releaseSourceTree !== tree(env, runner)
    )
      throw new ReleaseError(
        'Production requires an accepted staging deployment with identical source contents.',
      );
    const run = github(
      env,
      runner,
      `actions/runs/${meta.releaseRunId}/attempts/${meta.releaseRunAttempt}`,
    );
    if (
      run.status !== 'completed' ||
      run.conclusion !== 'success' ||
      run.event !== 'push' ||
      run.head_branch !== 'staging' ||
      run.head_sha !== meta.readinessReleaseSha ||
      String(run.id) !== String(meta.releaseRunId) ||
      String(run.run_attempt) !== String(meta.releaseRunAttempt) ||
      !/^\.github\/workflows\/ci\.yml(?:@[^@\s]+)?$/.test(run.path || '') ||
      run.repository?.full_name !== env.GITHUB_REPOSITORY ||
      run.head_repository?.full_name !== env.GITHUB_REPOSITORY
    )
      throw new ReleaseError(
        'Staging acceptance requires a successful staging CI release run and attempt.',
      );
    const commit = github(env, runner, `git/commits/${meta.readinessReleaseSha}`);
    if (commit.sha !== meta.readinessReleaseSha || commit.tree?.sha !== meta.releaseSourceTree)
      throw new ReleaseError('Staging evidence does not match the checked source tree.');
    await smoke(env, staging, candidate, vc, runner, wait, 1);
  }
  function databaseCompatible(env, previous, runner) {
    if (!backend) return true;
    // Includes migrations, schema and reference seed. Missing evidence is not permission to roll back.
    const sha = previous.meta?.readinessReleaseSha;
    if (!hash(sha)) return false;
    const root = github(env, runner, `git/trees/${sha}`);
    return (
      root.truncated === false &&
      Array.isArray(root.tree) &&
      root.tree.some(
        (entry) =>
          entry.path === 'prisma' &&
          entry.type === 'tree' &&
          entry.sha === tree(env, runner, 'HEAD:prisma'),
      )
    );
  }
  async function release(env, manifest, vc, runner, wait) {
    const target = settings(env);
    const production = target.environment === 'production';
    const previousId = alias(env, target.domain, vc);
    if (previousId === manifest.deployment)
      throw new ReleaseError(
        'Candidate already serves this domain; refusing to lose the rollback baseline.',
      );
    const previous = deployment(env, previousId, vc, production);
    const compatible = databaseCompatible(env, previous, runner);
    // Recheck immediately before changing traffic; never overwrite an intervening operator release.
    if (alias(env, target.domain, vc) !== previousId)
      throw new ReleaseError('Canonical deployment changed before promotion; release stopped.');
    try {
      if (production) vc(['promote', manifest.deployment, '--yes']);
      else vc(['alias', 'set', manifest.deployment, target.domain]);
      await smoke(env, target, manifest.deployment, vc, runner, wait);
    } catch {
      let current;
      try {
        current = alias(env, target.domain, vc);
      } catch {
        throw new ReleaseError('Release failed; routing is unknown. Manual recovery required.');
      }
      if (current === previousId)
        throw new ReleaseError('Release failed; the previous deployment still serves the domain.');
      if (current !== manifest.deployment)
        throw new ReleaseError(
          'Release failed; another deployment now serves the domain. Manual recovery required.',
        );
      if (!compatible)
        throw new ReleaseError(
          'Release failed; database definition changed or rollback evidence is missing. Manual recovery required; schemas were not reverted.',
        );
      try {
        deployment(env, previousId, vc, production);
        if (alias(env, target.domain, vc) !== manifest.deployment) throw new Error();
        if (production) vc(['rollback', previousId, '--yes', '--timeout', '2m']);
        else vc(['alias', 'set', previousId, target.domain]);
        await smoke(env, target, previousId, vc, runner, wait, 1);
      } catch {
        throw new ReleaseError(
          'Release failed and rollback could not be verified. Manual recovery required.',
        );
      }
      throw new ReleaseError(
        'Release smoke checks failed; previous deployment restored and verified. CI remains failed.',
      );
    }
  }
  return { metadata, assertStagingAcceptance, release };
}
module.exports = { createReleaseSafety };
