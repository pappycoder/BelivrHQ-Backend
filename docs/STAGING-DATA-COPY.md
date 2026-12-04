# Copy live into staging

Run the commands below from the **BelivrHQ-Backend** repository/feature checkout.

The normal CLI supports only the active live-to-staging route. Legacy has been retired; `--source legacy` is refused before credentials are loaded or network access starts. Historical identity pins and low-level fixtures remain for archive provenance and recovery regression tests, not hosted legacy operations.

Active route:

| Source | Destination |
| --- | --- |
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

This prepares private, ignored files without replacing existing ones:

- `.ops/staging-copy.credentials.json`: pinned connection identities and CA paths.
- `.ops/staging-copy.backup-key`: a generated 32-byte backup-encryption key, kept outside the backup directory. It is separate from application encryption keys.
- `.ops/staging-copy.cost.json`: an initially unverified local-only cost policy.

The CLI reads the existing `.env.vercel.json` as the source of truth for primary Preview/staging and Production/live settings. Override its location with `--vercel-env-config FILE`. Native JSON arrays and JSON-encoded historical key lists are supported. Retired legacy credentials are not required or loaded into active source configuration. The canonical file is never modified by inspection or copying. Keep it private (0600).

Supply the live read-source and staging destination credentials and project-specific CA paths locally. Do not paste secrets into chat, shell
arguments or Git. The destination URL is independently checked against the staging pin.
Use direct or session pooler connections on 5432, not transaction pooling on 6543.
TLS certificate/hostname verification is required; `PGSSLROOTCERT` defaults to `system` or
may name the provider's trusted CA file. There is no insecure TLS option.

Readiness authenticates all application-encrypted MFA, pastoral and integration records with the application's actual encryption helper and AAD rules. It does not print plaintext. Invalid ciphertext or unavailable historical keys stop before export. The current reviewed bound is 10,000 records per encryption purpose. An empty encrypted-record table does not require an unused source key; target keys remain required.

Staging can retain independent active encryption keys. Its active/previous key sets must
cover the selected source's integration, authenticator and pastoral ciphertext keys.
Configure the existing `*_PREVIOUS_KEYS` mechanism (at most five keys per purpose) and deploy
those staging settings before copying. No key is generated, replaced or published by this
tool. Preserve encrypted archives and their separate backup encryption key. Supabase JWT signing keys and provider settings are
not copied; existing sessions are deliberately invalidated and users sign in again.

## Plan and readiness

```sh
npm run db:staging -- plan --source live
npm run db:staging -- inspect --source live
npm run db:staging -- plan --source live
npm run db:staging -- inspect --source live
```

`plan` performs no network requests or database writes. `inspect` is read-only and checks
server/tool versions, Auth/Storage schema compatibility, public/Auth/Storage RLS policy compatibility, key
overlap, ciphertext authentication and source/staging inventories. It refuses unsupported foreign servers, outbound database extensions, active
replica/always DDL or table triggers, unreviewed public event functions, global default privilege overrides, public-owned extensions, external dependencies on public, Vault/root
key usage and cron jobs requiring provider-level migration. Resolve those with a reviewed
provider migration; never force past the guard or drop source objects to satisfy it.
Origin-only provider DDL watchers remain installed and are suppressed only within the
restore transaction by `session_replication_role=replica`; no global trigger setting is changed.

The known `ensure_rls` / `public.rls_auto_enable()` guard is preserved in that same transaction: its original function is temporarily moved into a reserved schema, excluded from the source restore list, then returned to `public`. The event/function OIDs, owners, function definition fingerprint, configuration, ACL and enabled state must match the original staging baseline before commit and after restore. No event trigger is dropped/recreated and no superuser role is required. Unexpected public guards or ownership stop the copy.

Only reviewed user/account Auth tables are restored. Sessions, OAuth authorization state, SCIM bearer tokens, WebAuthn challenges and application MFA approvals are cleared. Unknown Auth tables, or nonempty provider/provisioning configuration tables, require separate review rather than being silently cloned.

## No-additional-billing and local capacity gate

Copying is local-only. No cloud runners, remote backup buckets, paid add-ons, scheduled refreshes or new database projects are created. The private cost policy must record version 1, `runner: "local"`, `backups: "encrypted-local"`, a UTC `checkedAt` within seven days and the pinned source/staging project refs with `plan: "Free"`. The operator must reconfirm this if billing settings change. The initial transfer-estimate budget is 268435456 bytes (256 MiB).

The estimate reserves four times the source/staging database sizes plus their file sizes, including verification/recovery allowance. This is a conservative estimate, not a provider billing meter or a guarantee that monthly quota remains. Missing file sizes, stale/paid-plan declarations or an exceeded budget block before snapshots. Free-tier quota exhaustion can still interrupt an operation; no automatic upgrade or paid fallback is performed.

Backups must use persistent local storage. Plaintext preparation/decryption must use RAM-backed `TMPDIR` with enough free space. `/tmp` on this workstation is RAM-backed and must never be the durable backup destination. A private local lock prevents concurrent operators on the same backup root.

## Replace staging

Agree a staging maintenance window. Stop staging API/Auth writes, workers, schedulers and
outbound processing; keep email/SMS/WhatsApp, webhooks and payments disabled or sandboxed
after copying. This operator does not pause hosted services or configure provider sandboxes.
It deliberately does not alter the live/legacy database, settings or Redis queues.

The following command replaces staging, including its current Auth users and file set.
Read the plan and use its exact source-specific confirmation:

```sh
npm run db:staging -- copy --source live \
  --confirm 'REPLACE STAGING knmlbctuukwsrxdwndst FROM LIVE wghdeciprsbeinglusbj' \
  --maintenance STAGING_WRITERS_AND_OUTBOUND_STOPPED
```

For live-to-staging, use `--source live` and the confirmation printed by that plan. A live
copy is not automatic and is not attached to deployment CI.

The copy makes and authenticates two complete encrypted private bundles before any hosted mutation: the selected source
snapshot and a staging recovery snapshot. Each includes a consistent PostgreSQL archive,
Auth/password hashes, file bytes, object metadata, row-content fingerprints, hash manifests
and application key recovery. Source file inventory changes abort export; staging changes
after backup abort replacement. A local lock prevents two operators sharing the backup
folder from racing. Use one agreed operator/workstation; it is not a distributed lock.
Durable AES-256-GCM encrypted files remain under `.ops/staging-copies` (0700 directories, 0600 files). Manifests, database archives, file bytes and application-key recovery files are all encrypted. Each durable bundle is reopened/authenticated before use; original plaintext preparation files are discarded. Plaintext exists only in private RAM scratch during the operation and normal completion removes it. Process interruption may leave private RAM scratch/stale locks requiring operator review.

Keep the separate backup key safe and outside the archive directory. Losing it makes these archives unreadable. Keep archives and keys off Git and public shares. No offsite backup service is configured or purchased. Retain the encrypted legacy archive and its separate key; arrange any additional copy on existing private storage.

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
migration is silently applied after a copy; inspect compatibility with current staging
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

The operator changed the retirement plan on 2026-12-04: **keep existing live and staging data, skip legacy import, back up legacy, then remove its apps and database**. This supersedes the earlier requirement to import legacy before retirement. No live/staging replacement, account reset or key rotation is authorized by this retirement.

Retired resources (operator-reported deletion on 2026-12-04, corroborated by external checks):

- Web: `prj_hj3RJT8GwMsDNnnPxFiKYqg2ZHaq`
- Backend: `prj_DBujHySky7Y00HCzQ3C0THhDqNwf`
- Legacy Vercel team scope: `team_imhjLSoiFNBfDv6KzFECQ2kh` (do not delete the team).
- Supabase database/Auth/Storage project: `annljgpicybzjtdsrqrt`.

Backup completed and verified on 2026-12-04: 107 application/Auth/Storage tables inventoried, complete PostgreSQL custom archive (976,664 bytes), and all 10 uploaded files (22,180,450 bytes). The private `receipt.json` records the exact archive path. Authenticated reopening, every file checksum and full archive decoding passed; the database/file inventory was unchanged across export. Hosted deletion is pending the operator's manual execution.

The private backup under backend `.ops/legacy-retirement/` must include a complete logical database archive plus actual uploaded file bytes, bucket/object metadata and checksums. Its separate key is backend `.ops/staging-copy.backup-key`; preserve both, and keep the key outside the archive directory. Verify independent authenticated reopening, every file hash and full PostgreSQL archive decoding before deletion. This integrity check is not a complete application restore rehearsal. PostgreSQL exports do not reproduce managed infrastructure, server runtime secrets, Edge Functions or external services.

The original keys for one MFA record and one pastoral note are unavailable. Their ciphertext is retained in the archive, but the backup cannot make those records readable. No MFA reset or record removal in live/staging is needed because legacy is not imported.

The operator reports that all three resources were deleted. Verification on 2026-12-04 found that the legacy Supabase API/database hostnames no longer resolve and its database connection fails; all four legacy Vercel aliases return HTTP 404 with `DEPLOYMENT_NOT_FOUND`. Both primary Vercel project IDs remain accessible (HTTP 200), both API `/api/v1/health/ready` endpoints pass the existing release health contract with HTTP 200, both primary databases connect in read-only mode, the live web responds HTTP 200 and staging web retains its existing Vercel authentication redirect. The private `.ops/legacy-retirement/deletion-verification.json` stores evidence. Legacy authenticated inventory remains unavailable (Vercel HTTP 403 and no Supabase management token), so provider deletion is operator-confirmed with external corroboration. Both inventory files now record `databaseRetained: false` with this verification limit.

The encrypted database/file archive was independently reopened again after deletion, and all file hashes still pass. Retain it and the separate key. No legacy import, live/staging data replacement, reset, environment rotation, deployment or paid resource was performed. Canonical `.env.vercel.json` and deployed environment settings remain unchanged. Normal CLI initialization creates only live/staging credential and policy slots; archived legacy pins stay for provenance. Stale backend `.env` legacy URL/key entries and the private credential/policy legacy slots were encrypted into `.ops/legacy-retirement/retired-local-settings.enc` before removal from active local settings. The canonical environment file and live/staging credential slots were checked byte-for-byte/structurally unchanged. To run local development, explicitly select the canonical Preview configuration; retired connection defaults are no longer present.

## Tests

```sh
npm run db:staging:test
OPS_TEST_PG_BIN=/path/to/postgresql/17/bin RUN_STAGING_COPY_PG_TESTS=1 \
  node --test test/ops/staging-copy-postgres.test.cjs
```

The integration test creates a disposable local PostgreSQL cluster (17 matching hosted databases, or 18 by default) on a private Unix
socket and uses an in-memory Storage fixture. It verifies password preservation, invalidated
sessions, URL rewrite, grants, file ownership/content, source read-only behavior and staging
recovery after injected file corruption and a PostgreSQL transaction failure. The operator is deliberately non-superuser, all three application encryption purposes are exercised, and trigger identity/definition/ACLs are checked through success and failure. A separate vault instance reopens the durable recovery bundle. It never uses hosted credentials or data.

References: [Supabase migration](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore),
[Auth migration](https://supabase.com/kb/troubleshooting/migrating-auth-users-between-projects),
[Storage ownership](https://supabase.com/docs/guides/storage/security/ownership).

## Historical readiness evidence before retirement on 2026-12-04

- Operator confirms that all organizations containing legacy/staging/live are on Supabase Free. No provider billing setting was changed. GitHub's December Actions usage report currently shows a zero net amount; this is not proof of unused compute allowance or a hard spending cap. No new hosted CI was triggered for this local work.
- Aggregate read-only inventory: legacy database about 21.6 MB, application/Auth tables about 9.1 MB and 10 files totaling about 22.2 MB; staging/live each about 16.4 MB with no files. Recheck before replacement. The initial legacy/staging transfer estimate is about 240.7 MB, below the 256 MiB local policy limit.
- Workstation persistent free space was about 27.5 GB; RAM scratch about 14.6 GB. Source and staging backup estimates fit; the copying operation still rechecks live capacity.
- Operator-supplied CA files under workspace `certs/` verify all three PostgreSQL connections. Server major is 17. Matching official PostgreSQL 17 tools were downloaded and hash-verified for local tests; `--pg-bin` or private `POSTGRES_BIN` selects them.
- The public-owned RLS trigger blocker is resolved by the tested transactional preservation path. Supabase's managed role accepts transaction-local replica mode even where `has_parameter_privilege` returns false; inspection now probes that setting in a read-only transaction and restores it immediately.
- Legacy has one application MFA record and one encrypted pastoral note. The currently configured keys do not authenticate them; historical keys or data-recovery review are required. Do not replace active keys, reset MFA, discard records or weaken authentication to force a copy.
- The operator completed BelivrHQ Vercel CLI sign-in. The two primary projects are accessible, but the old legacy project/team still is not. Primary Preview/Production exports were saved privately; encryption variables are typed `sensitive` and export unreadable placeholders, so they cannot recover historical keys. The canonical `.env.vercel.json` was preserved. Retrieve original keys from an existing private backup/password manager, or the old project's owner if readable copies remain; authenticate them against ciphertext before adding them to Preview's previous-key lists. Preserve current active and Production settings. Vercel [Secret variables](https://vercel.com/changelog/environment-variables-now-use-config-and-secret-types) cannot be retrieved after saving; replacing a key cannot decrypt older records.

Legacy deletion was subsequently completed manually as recorded above. No hosted data replacement, new paid resource, runner activation or production/main merge occurred. Maintenance controls and application acceptance remain required for any future live-to-staging copy. BelivrHQ-Admin remains a later, separate local-first project.
