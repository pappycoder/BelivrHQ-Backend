# Account deletion

Owner-approved rule: deleting a church removes its owned records, uploaded files and Auth identities exclusive to it. Deleting an Auth identity removes its login/profile data and personal memberships; the church, directory member and shared business history remain. Missing Auth identities, including legacy orphan profiles, are treated as already removed. Archived records are included.

The backend owns `20261214230000_account_deletion_cascades`. It adds tenant ownership cascades, indirect ownership cascades and Auth cleanup triggers. Nonownership references keep their restrictive semantics, deferred to transaction end so a root cascade can finish. Attendance is removed before intermediate SET NULL actions; church deletion does not recreate audit/outbox rows. New FK edges are NOT VALID to tolerate pre-existing unrelated orphans, while enforcing new writes and cascading matching rows. The schema does not silently repair orphan data from other accounts.

Multi-church SQL deletes retain each approved root context until the transaction ends, including queued cascade, audit and outbox triggers. Quota writers use `FOR NO KEY UPDATE` so they stay serialized without upgrading against deletion/FK `KEY SHARE` checks; deletion start retains `FOR UPDATE`.

The forward migration `20261215120000_deletion_side_effect_guards` stops recurring giving at freeze. Both dispatch and execution skip archived/tombstoned churches. A charge holds the church lock through receipt/schedule commit so deletion cannot freeze those writes after a card charge; gateway configuration is resolved before the transaction, and all receipt/schedule queries share its connection. No new scheduler is introduced.

Ordinary event and ticket-tier deletion refuses events with priced tickets or payment references and directs staff to archive. Database guards enforce the same rule, exempting only the approved context for that church; account erasure still removes the owned financial history. Event-delete audit data includes the removed ticket identifiers and amounts.

Upload folders cannot be church UUIDs. Deletion inventory prefers media/reservation ownership over path hints and excludes unregistered files owned by another church's profile. The second tenant path segment takes precedence over the legacy first segment, so an old foreign-UUID folder cannot block the victim's deletion. Genuinely conflicting recorded ownership or unregistered owner/tenant mismatches still require reassignment through Storage before the owning account is erased.

## Admin operation

Deploy the backend migration before the companion Admin change. The Admin Account deletion view requires owner access, fresh MFA and typed, single-use, session/environment/payload-bound confirmation for previews, record listings and every mutation. Live mutations additionally require the existing explicit live unlock. Generic table deletion cannot remove churches or profiles.

1. Choose Church or Auth user and its UUID. Review per-table delete/detach counts and paginated primary-key identifiers. No private record content or provider credentials are exposed.
2. Start permanent deletion with the approved preview digest. Changed record identities/versions or Storage inventory require a new review. Shared identities are retained; cross-church incoming references, shared user-owned files and unresolved checkout/renewal attempts block unsafe deletion.
3. Starting archives/freezes the church, deactivates its profiles and disables both its renewal mandate and member recurring-giving schedules, or deactivates the selected user's profiles. New database writes and authenticated Storage writes are fenced. Existing signed-upload leases must expire before cleanup; the UI displays the UTC wait time. In-flight authenticated file writes serialize with the freeze.
4. Remove files through the real Supabase Storage API in batches of at most 100 keys from one bucket. The environment's existing service key is required; the server fixes the provider host. The database inventory must confirm removal. Provider errors or partial results leave the operation unfinished and resumable. Production SQL never deletes `storage.objects` metadata to pretend physical bytes were removed.
5. Remove up to 1,000 database records per confirmed step, then finalize. Leaf-first batching and identity/member snapshots preserve cleanup scope after profiles disappear. Closing the browser pauses progress; use Review existing deletion or Resume a deletion to continue. Starting is permanent; there is no undo.

No worker, cron, timer or Vercel background loop is introduced. The owner explicitly advances bounded steps. Direct privileged SQL root deletion also cascades, but refuses remaining Storage, unexpired signed authorizations, financial or ownership blockers. Large accounts should use the bounded Admin flow.

`account_deletions` retains a minimal operational tombstone: target UUID, kind, operator, status, digest and dates. Identity/member snapshots are cleared at completion. These tombstones prevent late writes and stale-JWT Storage access. Separate Admin control audit records remain. Third-party payment/email provider histories are outside the application database cascade.

## Local verification

Use PostgreSQL 18 and an **empty disposable local database** with `test` in its name. Set `ACCOUNT_DELETION_TEST_DATABASE_URL`; only loopback hosts and the documented task-owned `/tmp/belivrhq-account-delete-pg...` socket are accepted. The preparation script refuses any nonempty database and never resets one:

```sh
npm run test:account-deletion:prepare
npm run test:account-deletion
```

Preparation replays every real migration with synthetic Auth and Storage schema fixtures. Tests cover all 74 seeded public tables, missing Auth before migration and normal Auth-first deletion, other churches/global rows, shared history/identities, full record-ID previews, stale confirmations, blockers, leases, bounded cleanup, replay, client ACLs, stale JWTs and concurrent authenticated uploads, frozen recurring schedules, paid-ticket/tier guards and foreign-prefix storage. The recurring-deletion E2E tests exercise the actual charge service with a fake gateway, real freeze locks and a one-connection pool. Provider file removal is simulated only by deleting synthetic fixture metadata; no hosted data or provider API is contacted.

The companion Admin has an opt-in real-database contract test using the same environment variable, unit authorization/provider-failure tests and a synthetic browser flow at 320/1440 pixels in both themes. Validate provider-specific Auth schema dependencies and Storage service-key configuration in staging before any selected live deletion. Applying or exercising hosted deletion is a separate operator action.
