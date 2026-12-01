# Checked dependency release — 1 December 2026

Integrates the original commits of Dependabot PRs #115–#119, preserving their ancestry so the upgrades reach staging and main together:

| Dependency | Before | After |
| --- | --- | --- |
| nestjs-pino | 4.6.1 | 5.3.2 |
| @types/passport-jwt | 4.0.1 | 4.0.2 |
| @nestjs/bullmq | 11.0.5 | 12.0.2 |
| pino | 10.3.1 | 10.4.0 |
| ioredis | 6.0.0 | 6.1.0 |

The BullMQ adapter and bull-shared 12 packages use native ESM. Both Jest configurations now transform only Config, BullMQ and bull-shared into Jest's CommonJS runtime. The existing deployed Node `--experimental-require-module` setting remains unchanged; the runtime regression now loads the real queue and logger exports alongside ConfigService. nestjs-pino 5 requires Node >=22.12; validation uses Node 22.23.2 and the reviewed Node 22 deployment lane. Its existing Nest 11, Pino 10 and pino-http 11 peers are satisfied.

The newly reported cross-spawn command-injection advisory GHSA-ghv9-86vm-4v8m is fixed using the publisher-patched 7.1 line, retaining older major consumers. npm and the tracked pnpm workspace override policy are synchronized. The secondary pnpm lockfile is regenerated after merge conflicts; CI/release continue using npm ci and package-lock.json.

No database migration, business-data edit, worker activation, security exception expansion or release-gate weakening. The existing reviewed Hono publisher-patch exception remains unchanged.

Local validation: production build and script TypeScript passed; 165 unit suites / 5,171 tests passed, with unchanged global coverage thresholds (87.96% statements, 80.05% branches, 83.76% functions, 88.38% lines). All 61 release/runtime checks passed. Lint passed with four existing billing-test warnings. Security audit reported no blocked advisories and only the existing publisher-patched Hono exception. Hosted PostgreSQL/Redis integration and deployment checks remain mandatory. Staging and production promotion still require all existing checks and canonical readiness verification.

Publisher references: [nestjs-pino releases](https://github.com/iamolegga/nestjs-pino/releases), [Nest BullMQ releases](https://github.com/nestjs/bull/releases), [cross-spawn advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m).
