# Scheduled subscription billing without a persistent worker

Owner decision, 13 December 2026: use authenticated HTTP background jobs for automatic subscription renewals instead of an always-running worker. This supersedes the renewal-worker prerequisite in the earlier registration plan. This source change does not deploy the endpoints, create hosted schedules, change secrets or activate real charges.

## Scheduler links

Configure an external HTTP scheduler with these URLs after a checked deployment:

| Job | Production | Staging | Schedule |
| --- | --- | --- | --- |
| Due card renewals | https://api.belivrhq.com/api/v1/jobs/billing/renewals | https://staging-api.belivrhq.com/api/v1/jobs/billing/renewals | Every minute |
| Payment verification and verification refunds | https://api.belivrhq.com/api/v1/jobs/billing/reconciliation | https://staging-api.belivrhq.com/api/v1/jobs/billing/reconciliation | Every minute |

Use POST (GET is also supported for schedulers that require it), a 60-second HTTP timeout, and `Authorization: Bearer <CRON_SECRET>` as a header. Checked CI now provisions the private scheduler secret from CRON_SECRET in the matching GitHub deployment environment. It also manages the charging flags from the environment variables SUBSCRIPTION_AUTORENEW_ENABLED and FLUTTERWAVE_NOAUTH_APPROVED, both defaulting to false. Change those GitHub environment variables only after merchant approval; manual Vercel flag changes would be reset on the next checked release. Configure a different, cryptographically random secret of at least 32 characters in each target's private backend environment and scheduler credential store. Never put the secret in the query string or share the live value in chat. The non-secret scheduler manifest is `config/billing-scheduler.example.json`.

These are scheduler endpoints, not browser navigation links: opening one without the header returns 401. Missing backend CRON_SECRET fails closed with 503. Do not include church IDs or payment details in the request. The job selects eligible records itself.

Vercel Hobby built-in Cron Jobs allow only daily execution; use an external scheduler for this minute-level schedule, or a supported Vercel scheduling plan. No cron block is added to root vercel.json, so this change does not inadvertently activate production jobs or violate Hobby deployment limits. Scheduled function invocations still consume Vercel function resources; no reduction in metered CPU is guaranteed merely by changing the scheduler. See https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing .

## Execution and recovery

Each request processes at most one record and awaits the work before returning. Partial database indexes keep idle polling away from completed historical payments. It never leaves a fire-and-forget promise running after the response. Provider/email network calls have bounded timeouts. Allow at least 60 seconds in the scheduler timeout and deployed function duration. Nest routes share one Vercel function, so this change does not shorten the existing API-wide duration limit. A shared PostgreSQL lease prevents overlapping instances of the same job from doing duplicate work; a crashed lease expires after 90 seconds. The original church locks, deterministic charge reference and unique mandate-period key prevent duplicate renewal dispatch across retries.

Renewal responses report `disabled`, `idle`, `busy` or `processed`, plus a processed count. Reconciliation persists its reference cursor in the database across serverless cold starts, rotates past failed records and resets after reaching the end. Unexpected failures return 503 and record last_failed; configure scheduler alerts for failure/missed runs. Inspect last_started_at/last_completed_at in billing_job_states and due-mandate backlog age. One invocation per minute provides capacity for up to 1,440 renewal attempts a day, before outages/slow requests; monitor actual backlog and increase safely before exceeding this capacity. The existing 24-hour overdue-review policy remains in effect.

No renewals run from an in-process timer anymore. The job calls the existing charge service directly and does not depend on ENABLE_QUEUE_WORKERS. Keep serverless HTTP `ENABLE_QUEUE_WORKERS=false` and `REQUIRE_QUEUE_WORKERS=false`. Other existing platform email/SMS/broadcast/queue workflows are outside these subscription job endpoints; this change does not start or replace all platform queues.

Reconciliation polls outstanding Flutterwave subscription payments and incomplete verification refunds. It remains active when new automatic charging is disabled. Signed payment webhooks continue to apply refunds, reversals and chargebacks through the existing payment controls; these endpoints do not run the broader historical donations/payment-adjustment audit worker.

## Activation order

1. Apply migration `20261213160000_billing_scheduled_jobs` after the verified-card migration; generate Prisma and deploy compatible API/web changes through the existing staging release checks.
2. Set staging CRON_SECRET privately. Configure the two staging jobs with Flutterwave test credentials; prove unauthenticated rejection, overlap exclusion, cursor recovery, test renewal/refund/cancellation and no charge after cancellation.
3. Obtain Flutterwave approval for unattended NOAUTH tokenized charges. Supply the correct live provider credentials, webhook configuration, supported currencies and the current/retained INTEGRATIONS_ENCRYPTION_KEY.
4. Configure the production scheduler privately. Enable SUBSCRIPTION_AUTORENEW_ENABLED=true and FLUTTERWAVE_NOAUTH_APPROVED=true only for the approved merchant and verified deployment. Keep both false until then. A controlled real-money acceptance test still needs explicit authorization at execution time.
5. Enable missed-run/failure/backlog alerts. To stop future unattended billing, set SUBSCRIPTION_AUTORENEW_ENABLED=false; keep reconciliation running. Customer cancellation remains available and preserves remaining access.

## Refund API

The implementation uses the documented v3 POST /transactions/{original_transaction_id}/refund with the exact verification amount. Funds come from the merchant's available balance. GET /refunds/{refund_id} polls the original refund; no duplicate refund request is issued for an uncertain response.

Flutterwave's plain `completed` refund status means initiated/pending disbursement, so it maps to submitted. Final completed-mpgs/completed-preauth and other documented final statuses map to completed. Polling accepts the documented amount_refunded field and validates the original transaction, amount and currency when supplied before changing state. Card posting time is controlled by the provider/bank. See https://developer.flutterwave.com/docs/payment-operations/refunds .

## Local verification

On 13 December 2026, 464 focused backend unit/config checks, 9 scheduled-job PostgreSQL/HTTP checks, 16 verified-card/renewal PostgreSQL checks and 14 focused web checks passed. The job HTTP tests include the real global guards and request middleware, invalid/missing credentials, no JWT lookup, GET/POST, no-store responses, cross-instance lease overlap, expired lease recovery, durable cursor rotation, refunds after cancellation, disabled charging and private database roles. API/web type checks, backend Nest build, scoped lint and whitespace checks passed. The final migration was applied only to disposable localhost test databases; hosted migration, schedule registration, environment changes and live payments remain pending.

Hosted release acceptance uses the same secret with `?dryRun=true` on each job URL. This validates the migrated job state and authentication but never acquires a lease, calls a provider, grants access or sends a receipt. A normal renewal call returns disabled while approval is pending. Initial verified-card checkout remains available with normal customer authentication; unattended charging is a separate, disabled switch, clearly disclosed at checkout and in Billing.
