const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepare, promote, assertStagingAcceptance } = require('../../scripts/lib/release-gate.cjs');
const profile = require('../../config/releases.json').primary;
const backend = profile.main.domain.startsWith('api.');
const sha = 'a'.repeat(40),
  stagedSha = 'b'.repeat(40),
  sourceTree = 'c'.repeat(40),
  databaseTree = 'd'.repeat(40);
const env = {
  GITHUB_EVENT_NAME: 'push',
  GITHUB_REF_NAME: 'main',
  GITHUB_SHA: sha,
  GITHUB_REPOSITORY: 'example/belivrhq',
  GITHUB_RUN_ID: '123',
  GITHUB_RUN_ATTEMPT: '2',
  GH_TOKEN: 'private-github-token',
  VERCEL_TOKEN: 'private-vercel-token',
  VERCEL_PROJECT_ID: profile.projectId,
  VERCEL_ORG_ID: profile.orgId,
  WEB_RELEASE_ENABLED: 'true',
  BACKEND_RELEASE_ENABLED: 'true',
};
function fixture(options = {}) {
  const calls = [],
    waits = [];
  let routed = 'dpl_previous',
    candidateMeta = {},
    failed = false,
    postProbes = 0;
  const metadata = {
    releaseSafetyVersion: '1',
    releaseRepository: env.GITHUB_REPOSITORY,
    releaseRunId: '456',
    releaseRunAttempt: '1',
    releaseSourceTree: sourceTree,
    readinessReleaseSha: stagedSha,
    ...options.stageMeta,
  };
  const info = (id) => ({
    id,
    projectId: profile.projectId,
    readyState: 'READY',
    target: id === 'dpl_staged' || options.staging ? null : 'production',
    meta:
      id === 'dpl_staged'
        ? metadata
        : id === 'dpl_previous'
          ? { readinessReleaseSha: options.missingPreviousSha ? undefined : 'e'.repeat(40) }
          : candidateMeta,
    ...(id === 'dpl_previous'
      ? options.previousInfo
      : id === 'dpl_staged'
        ? options.stageInfo
        : {}),
  });
  const health = (staging) => ({
    success: true,
    data: backend
      ? {
          status: 'healthy',
          services: { database: 'up', redis: 'up' },
          workersRequired: false,
          queues: Object.fromEntries(
            [
              'whatsapp-outbound',
              'email-outbound',
              'sms-outbound',
              'recurring-giving',
              'nightly-jobs',
              'broadcast',
              'dead-letter',
              'webhook-delivery',
            ].map((key) => [key, { status: 'up' }]),
          ),
        }
      : {
          status: 'healthy',
          service: 'web',
          backendOrigin: (staging ? profile.staging : profile.main).backendOrigin,
          siteOrigin: `https://${(staging ? profile.staging : profile.main).domain}`,
        },
  });
  const result = (value, status = 0) => ({
    status,
    stdout: typeof value === 'string' ? value : JSON.stringify(value),
  });
  const run = (program, args, spawnOptions) => {
    calls.push({ program, args, spawnOptions });
    if (program === 'git') {
      if (args[0] === 'ls-remote') return result(`${sha}\trefs/heads/main`);
      if (args[0] === 'rev-parse')
        return result(
          args[1] === 'HEAD^{tree}' ? sourceTree : args[1] === 'HEAD:prisma' ? databaseTree : sha,
        );
      return result('');
    }
    if (program === 'gh') {
      if (options.githubFailure) return result('private-github-token private-response', 1);
      if (args[1].includes('/attempts/'))
        return result({
          id: 456,
          run_attempt: 1,
          status: 'completed',
          conclusion: 'success',
          event: 'push',
          head_branch: 'staging',
          head_sha: stagedSha,
          path: '.github/workflows/ci.yml',
          repository: { full_name: env.GITHUB_REPOSITORY },
          head_repository: { full_name: env.GITHUB_REPOSITORY },
          ...options.stageRun,
        });
      if (args[1].includes('/git/commits/'))
        return result({ sha: stagedSha, tree: { sha: options.wrongGitTree ? sha : sourceTree } });
      return result({
        truncated: false,
        tree: [{ path: 'prisma', type: 'tree', sha: options.schemaChanged ? sha : databaseTree }],
      });
    }
    if (program === 'curl') {
      const url = args.at(-1),
        staging = url.includes(profile.staging.domain);
      if (routed === 'dpl_candidate' && (!staging || options.staging)) postProbes++;
      if (
        (options.stagingUnhealthy && staging) ||
        ((options.smokeFailure ||
          options.foreignRelease ||
          options.rollbackUnhealthy ||
          options.rollbackFailure) &&
          routed === 'dpl_candidate') ||
        (options.lateFailure && postProbes > 2 && routed === 'dpl_candidate') ||
        (options.rollbackUnhealthy && failed)
      ) {
        failed = true;
        if (options.foreignRelease) routed = 'dpl_operator';
        return result('private-response\n__RELEASE_HTTP_STATUS__:503');
      }
      if (url.endsWith('/login'))
        return result(
          `${options.loginRedirect && routed === 'dpl_candidate' ? '' : '<html>Login</html>'}\n__RELEASE_HTTP_STATUS__:${options.loginRedirect && routed === 'dpl_candidate' ? 302 : 200}`,
        );
      if (url.endsWith('/profiles/me'))
        return result(
          `{"success":false}\n__RELEASE_HTTP_STATUS__:${options.authBroken && routed === 'dpl_candidate' ? 200 : 401}`,
        );
      return result(`${JSON.stringify(health(staging))}\n__RELEASE_HTTP_STATUS__:200`);
    }
    if (args[0] === 'api') {
      if (args[1].startsWith('/v4/aliases/')) {
        const domain = args[1].split('/').at(-1).split('?')[0];
        return result({
          alias: domain,
          projectId: options.aliasWrongProject ? 'prj_other' : profile.projectId,
          deploymentId:
            domain === profile.staging.domain && !options.staging ? 'dpl_staged' : routed,
        });
      }
      if (args[1].startsWith('/v13/deployments/')) return result(info(args[1].split('/').at(-1)));
      if (args[1].includes('/domains?'))
        return result({ domains: [{ name: profile.staging.domain, gitBranch: 'staging' }] });
      if (args[1].endsWith('/env')) return result({ envs: [] });
      return result({
        id: profile.projectId,
        accountId: profile.orgId,
        gitProviderOptions: { createDeployments: 'disabled' },
      });
    }
    if (args[0] === 'deploy') {
      for (let i = 0; i < args.length; i++)
        if (args[i] === '--meta') {
          const [key, value] = args[++i].split('=');
          candidateMeta[key] = value;
        }
      return result({ id: 'dpl_candidate' });
    }
    if (args[0] === 'curl')
      return result(`${JSON.stringify(health(!!options.staging))}\n__RELEASE_HTTP_STATUS__:200`);
    if (args[0] === 'promote' || args[0] === 'alias' || args[0] === 'rollback') {
      if (options.rollbackFailure && args[0] === 'rollback') return result('private-response', 1);
      if (options.promotionNoMove && args[0] === 'promote') return result('private-response', 1);
      routed = args[0] === 'alias' ? args[2] : args[1];
      if (options.promotionError && args[0] === 'promote') return result('private-response', 1);
    }
    return result('');
  };
  return { calls, waits, run, wait: async (ms) => waits.push(ms), routed: () => routed };
}
const mutations = (calls) =>
  calls.filter(({ args }) => ['deploy', 'promote', 'alias', 'rollback'].includes(args[0]));

test('accepts identical source contents across different main and staging commit SHAs', async () => {
  const f = fixture();
  await assertStagingAcceptance(env, f.run, f.wait);
  assert.equal(mutations(f.calls).length, 0);
  assert.ok(
    f.calls.some(
      ({ program, args }) => program === 'gh' && args[1].endsWith(`/git/commits/${stagedSha}`),
    ),
  );
});
for (const [name, options] of Object.entries({
  'different source': { stageMeta: { releaseSourceTree: sha } },
  'old deployment without acceptance metadata': { stageMeta: { releaseSafetyVersion: undefined } },
  'different repository': { stageMeta: { releaseRepository: 'attacker/repo' } },
  'failed staging run': { stageRun: { conclusion: 'failure' } },
  'unfinished staging run': { stageRun: { status: 'in_progress' } },
  'wrong workflow': { stageRun: { path: '.github/workflows/other.yml' } },
  'PR run': { stageRun: { event: 'pull_request' } },
  'wrong branch': { stageRun: { head_branch: 'main' } },
  'production deployment used as staging': { stageInfo: { target: 'production' } },
  'custom environment used as staging': { stageInfo: { customEnvironment: { id: 'env_other' } } },
  'invalid run identity': { stageMeta: { releaseRunId: '../../other' } },
  'different run attempt': { stageRun: { run_attempt: 2 } },
  'different commit': { stageRun: { head_sha: sha } },
  'fork run': { stageRun: { head_repository: { full_name: 'attacker/repo' } } },
  'forged tree metadata': { wrongGitTree: true },
  'unavailable evidence': { githubFailure: true },
  'wrong domain ownership': { aliasWrongProject: true },
  'unhealthy public staging': { stagingUnhealthy: true },
}))
  test(`production refuses ${name} before uploading`, async () => {
    const f = fixture(options);
    await assert.rejects(prepare(env, f.run, f.wait), (error) => {
      assert.doesNotMatch(
        error.message,
        /private-response|private-github-token|private-vercel-token/,
      );
      return true;
    });
    assert.equal(mutations(f.calls).length, 0);
  });

test('revalidates staging acceptance between preparation and promotion', async () => {
  const f = fixture(),
    manifest = await prepare(env, f.run, f.wait);
  const bad = fixture({ stageRun: { conclusion: 'failure' } });
  await assert.rejects(promote(env, manifest, bad.run, bad.wait));
  assert.equal(mutations(bad.calls).length, 0);
});
test('successful releases verify public routing and smoke across three observation rounds', async () => {
  const f = fixture(),
    manifest = await prepare(env, f.run, f.wait);
  await promote(env, manifest, f.run, f.wait);
  assert.equal(f.routed(), 'dpl_candidate');
  assert.equal(f.waits.filter((ms) => ms === 10000).length, 2);
  const publicProbes = f.calls.filter(({ program }) => program === 'curl');
  assert.ok(publicProbes.length >= 10);
  for (const { args } of publicProbes)
    assert.doesNotMatch(args.join(' '), /token|bypass|Authorization/);
});
for (const failure of ['smokeFailure', 'lateFailure', 'promotionError'])
  test(`${failure} restores only the immediate production baseline and fails CI`, async () => {
    const f = fixture({ [failure]: true }),
      manifest = await prepare(env, f.run, f.wait);
    await assert.rejects(
      promote(env, manifest, f.run, f.wait),
      /previous deployment restored and verified/,
    );
    assert.equal(f.routed(), 'dpl_previous');
    const rollback = f.calls.filter(({ args }) => args[0] === 'rollback');
    assert.equal(rollback.length, 1);
    assert.deepEqual(rollback[0].args.slice(0, 5), [
      'rollback',
      'dpl_previous',
      '--yes',
      '--timeout',
      '2m',
    ]);
  });
for (const failure of ['rollbackFailure', 'rollbackUnhealthy'])
  test(`${failure} reports manual recovery without claiming success`, async () => {
    const f = fixture({ [failure]: true }),
      manifest = await prepare(env, f.run, f.wait);
    await assert.rejects(promote(env, manifest, f.run, f.wait), /Manual recovery required/);
  });
test('never rolls back over an intervening operator deployment', async () => {
  const f = fixture({ foreignRelease: true }),
    manifest = await prepare(env, f.run, f.wait);
  await assert.rejects(promote(env, manifest, f.run, f.wait), /another deployment/);
  assert.equal(f.routed(), 'dpl_operator');
  assert.equal(f.calls.filter(({ args }) => args[0] === 'rollback').length, 0);
});
test('rejects a rollback baseline from another project before moving traffic', async () => {
  const f = fixture({ previousInfo: { projectId: 'prj_other' } }),
    manifest = await prepare(env, f.run, f.wait);
  await assert.rejects(promote(env, manifest, f.run, f.wait));
  assert.equal(f.calls.filter(({ args }) => args[0] === 'promote').length, 0);
});
test('staging failure restores its prior alias without production rollback or production acceptance', async () => {
  const f = fixture({ staging: true, smokeFailure: true }),
    stageEnv = { ...env, GITHUB_REF_NAME: 'staging' };
  const manifest = await prepare(stageEnv, f.run, f.wait);
  await assert.rejects(
    promote(stageEnv, manifest, f.run, f.wait),
    /previous deployment restored and verified/,
  );
  assert.equal(f.routed(), 'dpl_previous');
  assert.equal(f.calls.filter(({ args }) => ['promote', 'rollback'].includes(args[0])).length, 0);
});
if (backend)
  for (const option of ['schemaChanged', 'missingPreviousSha'])
    test(`${option} refuses automatic application rollback and never reverses schemas`, async () => {
      const f = fixture({ [option]: true, smokeFailure: true }),
        manifest = await prepare(env, f.run, f.wait);
      await assert.rejects(promote(env, manifest, f.run, f.wait), /schemas were not reverted/);
      assert.equal(f.calls.filter(({ args }) => args[0] === 'rollback').length, 0);
      assert.equal(
        f.calls.filter(({ program }) => ['npm', 'npx', 'psql'].includes(program)).length,
        0,
      );
    });
test('release evidence credentials are scoped to their child process and never argv', async () => {
  const f = fixture(),
    manifest = await prepare(env, f.run, f.wait);
  await promote(env, manifest, f.run, f.wait);
  for (const { program, args, spawnOptions } of f.calls) {
    assert.doesNotMatch(args.join(' '), /private-github-token|private-vercel-token/);
    if (program === 'gh') {
      assert.equal(spawnOptions.env.GH_TOKEN, env.GH_TOKEN);
      assert.equal(spawnOptions.env.VERCEL_TOKEN, undefined);
    }
    if (program === 'vercel') {
      assert.equal(spawnOptions.env.GH_TOKEN, undefined);
      assert.equal(spawnOptions.env.GITHUB_TOKEN, undefined);
    }
  }
});

test('a promotion error before traffic moves never invokes rollback', async () => {
  const f = fixture({ promotionNoMove: true }),
    manifest = await prepare(env, f.run, f.wait);
  await assert.rejects(promote(env, manifest, f.run, f.wait), /previous deployment still serves/);
  assert.equal(f.calls.filter(({ args }) => args[0] === 'rollback').length, 0);
});
test('application smoke catches login redirects or a protected API returning success', async () => {
  const f = fixture(backend ? { authBroken: true } : { loginRedirect: true });
  const manifest = await prepare(env, f.run, f.wait);
  await assert.rejects(
    promote(env, manifest, f.run, f.wait),
    /previous deployment restored and verified/,
  );
});
test('missing GitHub token fails closed before any upload', async () => {
  const f = fixture();
  await assert.rejects(
    prepare({ ...env, GH_TOKEN: '' }, f.run, f.wait),
    /read-only workflow token/,
  );
  assert.equal(mutations(f.calls).length, 0);
});

test('accepts the GitHub API workflow path with its ref suffix', async () => {
  const f = fixture({ stageRun: { path: '.github/workflows/ci.yml@refs/heads/staging' } });
  await assertStagingAcceptance(env, f.run, f.wait);
});

test('preflight acceptance supplies a real default runner when invoked by the CLI', async () => {
  const { createReleaseSafety } = require('../../scripts/lib/release-safety.cjs');
  let sawDefaultRunner = false;
  const safety = createReleaseSafety({
    ReleaseError: Error,
    settings: () => ({ environment: 'production' }),
    profiles: { primary: { staging: profile.staging } },
    backend,
    healthy: () => true,
    command: (actualEnv, runner) => {
      sawDefaultRunner = typeof runner === 'function';
      return (args) =>
        JSON.stringify(
          args[1].startsWith('/v4/aliases/')
            ? {
                alias: profile.staging.domain,
                projectId: env.VERCEL_PROJECT_ID,
                deploymentId: 'dpl_stage',
              }
            : {
                id: 'dpl_stage',
                projectId: env.VERCEL_PROJECT_ID,
                readyState: 'READY',
                meta: {
                  releaseSafetyVersion: '1',
                  releaseRepository: env.GITHUB_REPOSITORY,
                  releaseRunId: '456',
                  releaseRunAttempt: '1',
                  readinessReleaseSha: stagedSha,
                  releaseSourceTree: sourceTree,
                },
              },
        );
    },
    execute: (program, args) => {
      if (program === 'git') return sourceTree;
      if (program === 'curl')
        return args.at(-1).endsWith('/profiles/me')
          ? '{}\n__RELEASE_HTTP_STATUS__:401'
          : args.at(-1).endsWith('/login')
            ? '<html>Login</html>\n__RELEASE_HTTP_STATUS__:200'
            : '{}\n__RELEASE_HTTP_STATUS__:200';
      return JSON.stringify(
        args[1].includes('/attempts/')
          ? {
              id: 456,
              run_attempt: 1,
              status: 'completed',
              conclusion: 'success',
              event: 'push',
              head_branch: 'staging',
              head_sha: stagedSha,
              path: '.github/workflows/ci.yml',
              repository: { full_name: env.GITHUB_REPOSITORY },
              head_repository: { full_name: env.GITHUB_REPOSITORY },
            }
          : { sha: stagedSha, tree: { sha: sourceTree } },
      );
    },
  });
  await safety.assertStagingAcceptance(env);
  assert.equal(sawDefaultRunner, true);
});
