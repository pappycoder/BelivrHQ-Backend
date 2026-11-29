// Never publish raw runtime logs: only emit finite, source-controlled signals.
const packages = Object.keys(require('../../package.json').dependencies);
const codes = [
  'ERR_REQUIRE_ESM', 'ERR_REQUIRE_ASYNC_MODULE', 'MODULE_NOT_FOUND',
  'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'ERR_UNKNOWN_FILE_EXTENSION',
  'SyntaxError', 'ReferenceError', 'TypeError', 'PrismaClientInitializationError',
];
const categories = {
  'missing-module': /Cannot find (?:module|package)/,
  'commonjs-in-esm': /(?:require|exports|module) is not defined/,
  'esm-in-commonjs': /Cannot use import statement outside a module|Unexpected token ['"]?export/,
  'invalid-call': /is not a function/,
  'undefined-property': /Cannot read properties of (?:undefined|null)/,
  'missing-environment': /environment variable|Environment variable|Missing.*(?:key|secret|configuration)/,
  'database-unreachable': /Can't reach database server|ECONNREFUSED|ETIMEDOUT/,
};
function classifyRuntimeLogs(raw) {
  const bounded = String(raw).slice(0, 262144);
  return {
    codes: codes.filter((code) => bounded.includes(code)),
    categories: Object.entries(categories).filter(([, pattern]) => pattern.test(bounded)).map(([name]) => name),
    packages: packages.filter((name) => bounded.includes(`node_modules/${name}/`) || bounded.includes(`'${name}'`) || bounded.includes(`"${name}"`)),
  };
}
function runtimeDiagnostics(env, deployment, vc) {
  if (!/^dpl_[a-zA-Z0-9]+$/.test(deployment)) return '';
  try {
    const raw = vc(['logs', '--deployment', deployment, '--project', env.VERCEL_PROJECT_ID,
      '--since', '15m', '--limit', '20', '--json']);
    return ` Startup diagnostics: ${JSON.stringify(classifyRuntimeLogs(raw))}.`;
  } catch {
    return ' Startup diagnostics unavailable; raw logs suppressed.';
  }
}
module.exports = { classifyRuntimeLogs, runtimeDiagnostics };
