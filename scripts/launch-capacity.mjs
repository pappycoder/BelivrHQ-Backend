// Fixed staging-only rehearsal profile. Uses the reviewed load runner and private test sessions.
import { spawn } from 'node:child_process';
import { readFile, lstat } from 'node:fs/promises';
const sessions = process.argv[2];
if (!sessions)
  throw new Error(
    'Supply a private file containing 100 distinct staging test sessions. Never use customer sessions.',
  );
const stat = await lstat(sessions);
if (!stat.isFile() || stat.isSymbolicLink() || stat.mode & 0o077)
  throw new Error('Test sessions must be in a private regular file.');
const data = JSON.parse(await readFile(sessions, 'utf8'));
if (
  !Array.isArray(data) ||
  data.length < 100 ||
  data.some(
    (s) =>
      s.environment !== 'staging' ||
      !s.testFixture ||
      !String(s.churchName).startsWith('BHQ-CAPACITY-') ||
      !/^[a-f0-9-]{36}$/i.test(s.fixtureMemberId || ''),
  ) ||
  new Set(data.map((s) => s.profileId)).size < 100
)
  throw new Error('Require 100 distinct labelled staging-only fixture identities.');
const child = spawn(
  process.execPath,
  [
    'test/load/run.mjs',
    '--target=https://staging-api.belivrhq.com/api/v1',
    '--allow-remote=staging-api.belivrhq.com',
    `--sessions=${sessions}`,
    '--workload=staging-mixed',
    '--mode=users',
    '--levels=1,5,10,25,50,100',
    '--seconds=60',
    '--p95-ms=1000',
    '--p99-ms=2000',
    '--trace-events=true',
  ],
  { stdio: 'inherit' },
);
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
