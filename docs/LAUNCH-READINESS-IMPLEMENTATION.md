# Launch readiness: items 2–8

## Architecture and rollout

The backend alone owns the new `church_acquisition` and `acquisition_daily` tables/migration in the existing Supabase databases. The admin has no new database/schema/migration system: its confirmed `acquisition-read` action uses the existing pinned environment connection and a read-only repeatable-read transaction. Apply the backend migration before releasing the web/admin consumers. Rollout follows the existing gated staging/main release workflows. Permanent worker activation and production load remain held; consult the dated report for the current deployment status.

Nightly jobs retain inactive members, related transactions and audit history. `ndprRecordsPurged` remains zero for compatibility. An explicit approved erasure/anonymization policy is separate work. Ordinary expiring sync housekeeping remains unchanged.

## Support and acquisition

Public, Enterprise and account help use support@belivrhq.com. Administrator chat retains its authorization and consent requirements. Mail links include only a fixed subject, never registration fields or tokens. Verify the mailbox independently.

The voluntary referral question does not imply analytics or marketing-email permission. Old diagnostics consent does not grant analytics permission. With analytics consent, the web captures the first validated UTM campaign in the tab session, sends allowlisted observations and clears attribution on withdrawal. Optional browser storage/network failures do not block signup/payment. The ingestion route accepts no church IDs, payment or activation events. It is rate limited; deduplication identifiers expire in Redis after 24 hours. Only daily counters and voluntarily supplied account attribution are persisted, not raw browsing histories. Campaign fields accept at most 128 restricted characters; free-form referral detail is optional, bounded and excluded from aggregate reporting.

Registration, paid conversion and activation reports derive from database facts rather than public events. Successful applied payments require a verification timestamp. Activation requires a member and attendance or successful giving within 30 days of registration; percentage denominators use mature cohorts only. Unknown attribution and consent-limited observations are explicit. Admin queries are capped at 500 groups and 366 days. Keep source/referral values separate. Never interpret an email-link click as a received enquiry.

Use `BHQ-ACCEPTANCE-`, `BHQ-CAPACITY-` or `BHQ-RESTORE-` prefixes for synthetic churches. Use the same prefix in test campaign names. Conversion cohorts exclude these fixtures; don't send production visitor events during acceptance/load rehearsals.

## Recovery and alerts

Targets: recovery point at most 24 hours old; restoration within four hours. A fresh local archive is not proof of an ongoing backup schedule or hosted recovery capability.

`npm run recovery:backup -- --help` documents a **read-only**, pinned staging/live public/Auth/Storage-file snapshot command. It reuses the reviewed encrypted vault, key inventory, object-size/hash verification, ACL inventory, Free-plan transfer bound and private RAM scratch checks. Use matching PostgreSQL major tools, a private separately stored backup key, persistent output and `TMPDIR` pointing to private RAM-backed scratch. This command has no restore or replacement operation. Storage-origin rewriting during restoration checks the target catalog before planning an UPDATE, so generated Auth fields remain read-only. Existing authenticated v2 archives remain supported; no re-export is needed for that fix. Provider configuration, deployment secrets and off-workstation storage remain separately required. Never put the decryption key alongside archives or publish archive manifests containing identities.

`npm run launch:alert -- --help` documents the bounded core-health probe. It reads a private scoped company-email configuration, accepts no arbitrary recipient and sends only to belivrhq@gmail.com. After three failed invocations it alerts, with a recovery notification when health recovers. It atomically persists the pending notification ID before sending; provider timeouts retry that same ID. State is environment-bound, and delivery tests leave active incident state unchanged. Run once per minute under an existing approved scheduler; without a scheduler it is only a prepared command. Workers remain separately uncertified while their hosting is held. Provider acceptance is not inbox receipt. `--test` sends a clearly labelled delivery test. Keep its incident state private and use one scheduler instance per environment.

For a restore drill, use an isolated local Supabase stack with outbound providers disabled. Restore database/Auth, actual object bytes, required keys and configuration; verify financial totals, decryption, private-file access, grants/RLS and tenant denial before recording achieved RPO/RTO. Do not replace staging or live to demonstrate recovery. The existing disposable PostgreSQL regression uses synthetic Auth/Storage transport and verifies full snapshot/restore, ACLs, ownership and password preservation; it is not a hosted Supabase restore certificate.

## Onboarding, workers and capacity

`scripts/launch-acceptance.json` defines the staging acceptance checklist and authorized recipient. Complete it only after this version is deployed to staging and provider sandboxes are confirmed. Use controlled identities, do not repurpose existing accounts, and verify confirmation/reset/invitation inbox receipt and one-use link behavior. No live payment, customer send or automatic schedule is permitted.

A temporary worker may process only controlled test jobs in an isolated Redis/queue namespace with automatic schedules disabled and no customer-send/charge credentials. Do not start a normal worker against existing pending staging queues. Use the disposable-loopback `readiness:smoke` harness for safe API/worker outage/recovery verification before any hosted rehearsal. Persistent workers remain on hold.

`npm run launch:capacity -- PRIVATE_SESSIONS_FILE` pins the staging API and the 1/5/10/25/50/100-user ramp, one minute per level, p95 <1s, p99 <2s and errors <1%. It requires 100 distinct labelled staging fixture identities with a fixtureMemberId and server-confirmed BHQ-CAPACITY member names. The workload uses representative reads plus one bounded fixture-member notes update every five iterations. Each account needs normal permissions and fixture data. Preserve normal rate limits and stop at the first failure. Store private sessions only in ignored files; never commit tokens. No hosted run is valid until these fixtures are prepared and provider/outbound isolation is verified. Record latency, errors, throttling, pool/queue telemetry and recovery; a mock/local result is not a production concurrency claim.

## Web verification

The required browser CI gate runs public/account/customer journeys in Chromium and targeted mobile checks in WebKit, in addition to the existing security checks. It pins backend access to closed loopback endpoints and uses mocked providers. Public accessibility checks are explicitly included despite their `.audit.ts` filename. `npx playwright install --with-deps chromium webkit` supplies runtime dependencies in CI.

The homepage intro runs once per tab session, with a three-second deadline measured from the early document script. Late hydration does not restart the deadline. Skip/focus restoration, no-JS and reduced-motion fallbacks remain. Repeat visits and unavailable storage bypass playback. Inter Tight is no longer preloaded on every route. The diagnostics SDK loads only after diagnostics consent and a configured DSN; consent is checked again after import. Mobile cookie preferences keep the Save controls visible while options scroll.

`node scripts/profile-public.mjs http://127.0.0.1:PORT` profiles an already running local production build at 390px, four-times CPU throttling, 1.6 Mbps/150 ms. It blocks external/API traffic, reports three first/repeat samples and counts font preloads/video requests. `domReadyAndIntroRemovedMs` measures DOM readiness and overlay removal, not complete application interactivity. This is lab evidence, not field CWV/INP certification.

See [the dated verification report](LAUNCH-READINESS-VERIFICATION-2026-12-07.md) for completed checks and outstanding operational acceptance. The owner selected Google Drive and chose manual upload. The private manual package contains ciphertext only and excludes the backup decryption key. A prepared ZIP does not establish offsite recovery: upload it privately, download it, compare against the original checksum, keep keys separately and complete the isolated restore drill. No automated Drive connection, daily schedule or verified offsite receipt is configured.
