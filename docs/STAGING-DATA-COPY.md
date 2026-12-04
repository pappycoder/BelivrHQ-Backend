# Copy legacy or live into staging

Run the commands below from the **BelivrHQ-Backend** repository/feature checkout.

The operator supports exactly these routes:

| Source | Destination |
| --- | --- |
| Legacy Supabase `annljgpicybzjtdsrqrt` | Staging `knmlbctuukwsrxdwndst` |
| Live Supabase `wghdeciprsbeinglusbj` | Staging `knmlbctuukwsrxdwndst` |

There is no destination argument, live restore command, source write operation, hosted
project deletion or GitHub data upload. This tool's database and Storage write paths
refuse every identity except the pinned staging project. Direct URLs and session-pooler
usernames must match the pinned project, even if somebody labels live credentials as
staging. Unknown connection overrides and transaction pooling are refused. Database
inspection and export use read-only transactions. Production migrations and other existing
admin tools are separate; this utility cannot prevent an administrator from using SQL or
provider tools outside it. Prefer dedicated read-only source credentials at the provider
when your connection setup supports them; the direct/session-pooler identity checks here
currently expect Supabase's standard postgres username.

## Private setup

Use Node 22 and matching-major `pg_dump`, `pg_restore` and `psql`. Install dependencies with
the checked lockfile. The utilities may be selected with `--pg-bin /path/to/postgresql/bin`.

```sh
npm run db:staging -- init
```

This creates ignored `.ops/staging-copy.credentials.json` with mode 0600. Fill its three
explicitly labelled sections locally. Supply each role's database URL, API/service key,
application encryption keys and historical key lists. Do not paste secrets into chat, shell
arguments or Git. The destination URL is independently checked against the staging pin.
Use direct or session pooler connections on 5432, not transaction pooling on 6543.
TLS certificate/hostname verification is required; `PGSSLROOTCERT` defaults to `system` or
may name the provider's trusted CA file. There is no insecure TLS option.

Staging can retain independent active encryption keys. Its active/previous key sets must
cover the selected source's integration, authenticator and pastoral ciphertext keys.
Configure the existing `*_PREVIOUS_KEYS` mechanism (at most five keys per purpose) and deploy
those staging settings before copying. No key is generated, replaced or published by this
tool. Legacy archives include a private key-recovery file; do not delete the last usable
legacy environment/key configuration. Supabase JWT signing keys and provider settings are
not copied; existing sessions are deliberately invalidated and users sign in again.

## Plan and readiness

```sh
npm run db:staging -- plan --source legacy
npm run db:staging -- inspect --source legacy
npm run db:staging -- plan --source live
npm run db:staging -- inspect --source live
```

`plan` performs no network requests or database writes. `inspect` is read-only and checks
server/tool versions, Auth/Storage schema compatibility, public/Auth/Storage RLS policy compatibility, key
overlap, and source/staging inventories. It refuses unsupported foreign servers, outbound database extensions, active
replica/always DDL or table triggers, public-owned event functions or extensions, external dependencies on public, Vault/root
key usage and cron jobs requiring provider-level migration. Resolve those with a reviewed
provider migration; never force past the guard or drop source objects to satisfy it.
Origin-only provider DDL watchers remain installed and are suppressed only within the
restore transaction by `session_replication_role=replica`; no global trigger setting is changed.

## Replace staging

Agree a staging maintenance window. Stop staging API/Auth writes, workers, schedulers and
outbound processing; keep email/SMS/WhatsApp, webhooks and payments disabled or sandboxed
after copying. This operator does not pause hosted services or configure provider sandboxes.
It deliberately does not alter the live/legacy database, settings or Redis queues.

The following command replaces staging, including its current Auth users and file set.
Read the plan and use its exact source-specific confirmation:

```sh
npm run db:staging -- copy --source legacy \
  --confirm 'REPLACE STAGING knmlbctuukwsrxdwndst FROM LEGACY annljgpicybzjtdsrqrt' \
  --maintenance STAGING_WRITERS_AND_OUTBOUND_STOPPED
```

For live-to-staging, use `--source live` and the confirmation printed by that plan. A live
copy is not automatic and is not attached to deployment CI.

The copy makes two complete private bundles before any mutation: the selected source
snapshot and a staging recovery snapshot. Each includes a consistent PostgreSQL archive,
Auth/password hashes, file bytes, object metadata, row-content fingerprints, hash manifests
and application key recovery. Source file inventory changes abort export; staging changes
after backup abort replacement. A local lock prevents two operators sharing the backup
folder from racing. Use one agreed operator/workstation; it is not a distributed lock.
Archives remain locally under `.ops/staging-copies` (0700 directories, 0600 files), consume
disk space and contain real personal data and secrets. Keep them off Git and public shares;
use your private encrypted/offsite recovery storage and retention policy.

Public schema/data/grants and Auth data are restored within a single PostgreSQL transaction
with stop-on-error. The managed Auth schema is retained and must already match. Provider
migration history remains intact; Auth sessions and application MFA approvals are not reused.
Source user IDs, password hashes, authenticator records and file ownership are preserved.
Canonical Supabase Storage URLs in text/JSON records are rewritten to staging. External
media URLs and external services are not cloned. Storage bytes use the Storage API; raw
source object versions are not installed over new target versions.

Database and object storage are not one transaction. Files are backed up before replacement.
Any copy/verification failure attempts recovery of staging's original database and files,
verifies it, and returns failure. A failed recovery requires staging to remain offline while
the retained private bundle is reviewed. Never run a recovery against live. No schema/data
migration is silently applied after a legacy copy; inspect compatibility with current staging
code and apply only reviewed staging migrations using the existing migration procedure.

Success requires row counts/content fingerprints, Auth records and all copied file
sizes/SHA-256 hashes/owners/bucket settings to verify. The private receipt still marks
application acceptance pending and does not authorize hosted deletion. Test staging sign-in,
MFA, representative encrypted records, tenant/branch denial and private uploaded-file access.
The code does not claim that SQL row verification proves application or provider acceptance.

## Retire the old web and backend

Legacy executable release profiles have been removed from both repositories. Their Vercel
IDs/domains remain only in `config/legacy-app-retirement.json` for an explicit retirement
review; primary CI cannot select a legacy profile. Existing historical local Docker volume
compatibility is retained so old local database volumes cannot be lost accidentally.

After a verified legacy-to-staging copy, retained recovery/key backups and application
acceptance, explicitly approve deletion of **only** these old Vercel projects:

- Web: `prj_hj3RJT8GwMsDNnnPxFiKYqg2ZHaq`
- Backend: `prj_DBujHySky7Y00HCzQ3C0THhDqNwf`
- Legacy team: `team_imhjLSoiFNBfDv6KzFECQ2kh`

Export their environment/key recovery material securely before removing the projects. Remove
legacy web/backend domains and unused legacy deployment secrets only after dependency review.
Retain the legacy Supabase database and Storage project as requested. Do not delete either
primary Vercel project, either primary database, the legacy Supabase project or legacy file
bytes. No hosted project was deleted while implementing this tool.

## Tests

```sh
npm run db:staging:test
RUN_STAGING_COPY_PG_TESTS=1 node --test test/ops/staging-copy-postgres.test.cjs
```

The integration test creates a disposable local PostgreSQL 18 cluster on a private Unix
socket and uses an in-memory Storage fixture. It verifies password preservation, invalidated
sessions, URL rewrite, grants, file ownership/content, source read-only behavior and staging
recovery after an injected file corruption. It never uses hosted credentials or data.

References: [Supabase migration](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore),
[Auth migration](https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects),
[Storage ownership](https://supabase.com/docs/guides/storage/security/ownership).

## Hosted readiness checked on 2026-12-04

The operator-supplied CA files in the workspace `certs/` directory verify the legacy,
staging and live PostgreSQL connections successfully. Certificate paths are configured
only in the ignored local copy credentials file. PostgreSQL 17 client tools were extracted
to `/tmp/belivrhq-pg17/usr/lib/postgresql/17/bin`; pass that path with `--pg-bin`.

Read-only metadata inspection found `ensure_rls` on all three projects. Its event function
is owned by the `public` schema, so the current schema replacement would remove its event
trigger through cascading dependencies. The copy therefore remains blocked pending a
reviewed preservation strategy and recovery test. Do not remove or disable the hosted
trigger to bypass this check. No hosted copy or legacy app deletion has been performed.
