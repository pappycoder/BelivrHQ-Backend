# Church subscription usage implementation

Owner specification: 13 December 2026. Local implementation and review; no hosted rollout.

## Rules

- All retained records count, including archives, inactive staff with roles, and retained soft-deleted forms/visitors. Restoration does not add another record. Confirmed hard deletion frees retained-record capacity only. Monthly usage is never refunded by deletion.
- Network record allowances are unlimited (-1); storage is 5,000,000,000 bytes. Essentials storage is 100,000,000 bytes; Community storage is 2,000,000,000 bytes. Zero is never unlimited.
- Limits are church-wide. Pending staff invitations reserve capacity without duplicating an existing staff account.
- Monthly ledger entries survive deletion and are unique per resource/entity. Subscription-month anchors persist across upgrades and annual billing, with month-end clamping in UTC.
- Free-event tickets remain an implementation detail of Community registrations; paid tickets require Network. Existing verified payment fulfillment is preserved after a plan transition, and core giving/attendance entries remain uncapped even on Enterprise.
- Quota denials tell administrators to upgrade, never to delete or archive. Staff are directed to their church administrator. Public submissions receive a neutral unavailable message without church usage details.

## Enforcement map

| Resource | Count | Table | Essentials | Community | Network |
|---|---|---|---:|---:|---:|
| Members | records | members | 100 | 300 | Unlimited |
| Visitors | records | visitors | 100 | 500 | Unlimited |
| Families / households | records | families | 100 | 300 | Unlimited |
| Staff accounts | records | profiles | 2 | 5 | Unlimited |
| Locations | records | branches | 1 | 1 | Unlimited |
| Service schedules | records | services | 5 | 15 | Unlimited |
| Custom member fields | records | custom_field_definitions | 5 | 15 | Unlimited |
| Giving categories | records | giving_categories | 10 | 30 | Unlimited |
| Recurring giving schedules | records | recurring_giving | 100 | 300 | Unlimited |
| Departments | records | departments | 0 | 10 | Unlimited |
| Cell groups | records | cell_groups | 0 | 20 | Unlimited |
| Custom staff roles | records | roles | 0 | 0 | Unlimited |
| Events created | monthly | events | 0 | 10 | Unlimited |
| Event registrations | monthly | event_registrations | 0 | 1000 | Unlimited |
| Paid tickets issued | monthly | tickets | 0 | 0 | Unlimited |
| Ticket tiers | records | event_ticket_tiers | 0 | 0 | Unlimited |
| Forms | records | forms | 0 | 10 | Unlimited |
| Fields per form | per_record | forms | 0 | 25 | Unlimited |
| Form submissions | monthly | form_submissions | 0 | 1000 | Unlimited |
| Public people intake submissions | monthly | intake_submissions | 300 | 1500 | Unlimited |
| Message templates | records | templates | 0 | 25 | Unlimited |
| Email recipient sends | monthly | messages | 0 | 3000 | Unlimited |
| SMS recipient sends | monthly | messages | 0 | 0 | Unlimited |
| WhatsApp outbound messages | monthly | messages | 0 | 0 | Unlimited |
| Sermons | records | sermons | 0 | 250 | Unlimited |
| Uploaded storage | bytes | media_assets | 100000000 | 2000000000 | 5000000000 |
| Media library entries | records | media_assets | 0 | Unlimited | Unlimited |
| Webhook endpoints | records | webhook_subscriptions | 0 | 0 | Unlimited |
| Webhook deliveries | monthly | webhook_deliveries | 0 | 0 | Unlimited |
| Pastoral notes | records | pastoral_notes | 0 | 0 | Unlimited |
| Life-event records | records | life_events | 0 | 0 | Unlimited |
| Appointments | records | appointments | 0 | 0 | Unlimited |
| Assets | records | assets | 0 | 0 | Unlimited |
| Asset categories | records | asset_categories | 0 | 0 | Unlimited |
| Asset loans | records | asset_loans | 0 | 0 | Unlimited |
| Maintenance records | records | asset_maintenance | 0 | 0 | Unlimited |
| Attendance entries | records | attendance | Unlimited | Unlimited | Unlimited |
| Giving transactions | records | transactions | Unlimited | Unlimited | Unlimited |

The source-controlled usage-catalog.json and database policy definitions are checked for exact parity. Row triggers cover normal APIs, imports, public entry, offline sync, restorations and background writers. Bulk statements roll back atomically; existing row-wise import workflows retain explicit per-row results. Legacy sync includes per-entry quota errors.

## Upload and email reservations

Uploads reserve physical bytes before issuing signed URLs or sending bytes. Finalization holds the church lock, removes the reservation and creates metadata in one transaction. Signed upload reservations are held for three hours, beyond the provider upload URL lifetime; abandoned objects are removed before their capacity is released, during subsequent upload attempts. Failed cleanup retains the reservation. Storage deletion removes provider bytes before metadata. External URLs consume no uploaded storage.

Church email recipient allowance is reserved by a pending message before provider dispatch. Internal inbox recipient creation is transactional. Accepted outbound messages remain counted; an uncertain provider timeout remains reserved with status unknown and is not silently refunded or resent. Provider charges and transport rate/concurrency limits are separate from subscription allowances.

## Total Usage

GET /api/v1/billing/usage requires JWT authentication, BillingAdminGuard and billing:read. Settings → Total Usage shows retained/archive breakdowns, monthly windows, storage reservations, unavailable features, unlimited allowances, upgrade links and capacity warnings. It uses tenant-scoped live queries; archive counts are batched. The existing shared plan dialog preserves server messages and offers View usage / Upgrade plan.

## Local verification

- test/check-usage-migration.cjs: empty local test database only; applies all 91 migrations, seeds synthetic data before the new migration, verifies archived-record/storage/monthly backfill and over-limit preservation.
- test/e2e/church-usage.e2e-spec.ts: catalogue parity across plans, record boundaries, archives/restores, durable monthly counters, concurrent last-slot writes, oversized batches, fields per form, storage reservations and UTC month-end windows.
- Existing subscription HTTP/feature/role/database regressions verify authentication, billing administration and retained payment semantics.
- Unit suites cover billing, media, email, provider dispatch, sync and visitors; browser checks exercise 390px and 1440px usage/upgrade views and staff denial.

## Before hosted rollout

Apply the additive migration and deploy backend and web together through the existing release gates. Review existing Enterprise agreements: every metered key must have an explicit nonnegative allowance or -1; missing agreement keys fail closed. Audit existing storage metadata against provider inventory, including untracked/orphaned objects. Historical monthly entries already permanently deleted before migration cannot be reconstructed from retained tables; review recoverable history or establish a disclosed starting baseline. Do not erase existing records to bring a church under capacity. No hosted database writes, provider sends, deployment or subscription-price change were performed for this implementation.

## Browser simulation

scripts/preview-church-usage.cjs is a localhost-only QA proxy pinned to the disposable usage-test database. It serves the actual web page and real UsageService results with a fictional staff session; it intercepts API traffic and does not forward writes to hosted services. Its /__preview controls switch only the fictional church plan and attempt real local database entries. Browser tests use playwright.usage.config.ts after starting the local app and this proxy.

After migrating the pinned empty local preview database, run `DATABASE_URL=postgresql://pappy-coder@127.0.0.1:55439/belivrhq_usage_test node test/seed-usage-preview.cjs`, start the web app on port 3107, then run the same DATABASE_URL with `node scripts/preview-church-usage.cjs`. Open `http://127.0.0.1:3108/__preview`. Run the web audit with `node node_modules/@playwright/test/cli.js test --config playwright.usage.config.ts`. The dedicated `.audit.ts` file is excluded from the ordinary browser suite.

Signed upload preparation allows one unfinished, unexpired reservation per requester and church, enforced under a database church lock across instances. A second preparation returns HTTP 409 with an upload-in-progress message before contacting storage. Completed uploads do not occupy this per-user slot; their physical-byte reservation remains until safe expiry/cleanup because issued signed links can remain usable. Storage still reserves the bucket maximum rather than trusting a declared length. Expired holds are only removed after confirmed storage cleanup (or preserving an already published object), so unremoved objects cannot escape the storage quota. No additional scheduled job is needed.
