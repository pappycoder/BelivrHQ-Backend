# Scheduled subscription billing without a persistent worker

Owner decision, 13 December 2026: use authenticated HTTP background jobs for automatic subscription renewals instead of an always-running worker. This supersedes the renewal-worker prerequisite in the earlier registration plan. This source change does not deploy the endpoints, create hosted schedules, change secrets or activate real charges.

## Scheduler links

Daily native Vercel cron calls are configured in vercel.json and activate with production deployment. No external scheduler is needed. These same URLs can be used by an external scheduler instead, after disabling the native schedules:

| Job | Production | Staging | Schedule |
| --- | --- | --- | --- |
| Due card renewals | https://api.belivrhq.com/api/v1/jobs/billing/renewals | https://staging-api.belivrhq.com/api/v1/jobs/billing/renewals | Daily 02:00 Lagos (01:00 UTC) |
| Payment verification and verification refunds | https://api.belivrhq.com/api/v1/jobs/billing/reconciliation | https://staging-api.belivrhq.com/api/v1/jobs/billing/reconciliation | Daily 03:00 Lagos (02:00 UTC) |

Use POST (GET is also supported for schedulers that require it), a 300-second HTTP timeout, and `Authorization: Bearer <CRON_SECRET>` as a header. Checked CI now provisions the private scheduler secret from CRON_SECRET in the matching GitHub deployment environment. It also manages the charging flags from the environment variables SUBSCRIPTION_AUTORENEW_ENABLED and FLUTTERWAVE_NOAUTH_APPROVED, both defaulting to false. Change those GitHub environment variables only after merchant approval; manual Vercel flag changes would be reset on the next checked release. Configure a different, cryptographically random secret of at least 32 characters in each target's private backend environment and scheduler credential store. Never put the secret in the query string or share the live value in chat. The non-secret scheduler manifest is `config/billing-scheduler.example.json`.

These are scheduler endpoints, not browser navigation links: opening one without the header returns 401. Missing backend CRON_SECRET fails closed with 503. Do not include church IDs or payment details in the request. The job selects eligible records itself.

Vercel Hobby built-in Cron Jobs support this daily schedule. Hobby may invoke a scheduled run anywhere within its scheduled hour. There are two scheduled invocations per day, instead of minute polling. Calls still consume function resources while executing; no always-running process or paid scheduler is introduced. Do not configure an additional external scheduler alongside the native cron jobs. See https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing .

## Execution and recovery

Each request processes at most 100 records and awaits the work before returning. Partial database indexes keep idle polling away from completed historical payments. It never leaves a fire-and-forget promise running after the response. Provider/email network calls have bounded timeouts. The function limit is 300 seconds. The batch stops starting new work after a 190-second processing window, reserving time for the final provider/verification/receipt sequence; it also stops after 100 records. Idle jobs exit immediately after indexed checks. A shared PostgreSQL lease prevents overlapping instances of the same job from doing duplicate work; a crashed lease expires after 330 seconds. The original church locks, deterministic charge reference and unique mandate-period key prevent duplicate renewal dispatch across retries.

Renewal responses report `disabled`, `idle`, `busy` or `processed`, plus a processed count. Reconciliation persists its reference cursor in the database across serverless cold starts, rotates past failed records and resets after reaching the end. Unexpected failures return 503 and record last_failed; configure scheduler alerts for failure/missed runs. Inspect last_started_at/last_completed_at in billing_job_states and due-mandate backlog age. Each daily batch handles up to 100 records and is also time bounded. When the record/time budget is reached, hasMore is reported and a warning is logged; review backlog and capacity before this becomes a recurring limit. Reconciliation saves its cursor after each record, so an interrupted or capped daily run resumes on the next invocation. The overdue-review window is 48 hours to accommodate daily scheduling and Hobby's hour-level timing. Only one authorized period is charged; no multi-period catch-up billing is introduced.

Daily timing preserves existing access-expiry rules: if a period ends before the daily job verifies renewal, the workspace can be read-only until the renewal is applied. Refund requests are still sent immediately after card verification; the daily job updates unresolved provider statuses. Bank posting time is independent of this schedule.

No renewals run from an in-process timer anymore. The job calls the existing charge service directly and does not depend on ENABLE_QUEUE_WORKERS. Keep serverless HTTP `ENABLE_QUEUE_WORKERS=false` and `REQUIRE_QUEUE_WORKERS=false`. Other existing platform email/SMS/broadcast/queue workflows are outside these subscription job endpoints; this change does not start or replace all platform queues.

Reconciliation polls outstanding Flutterwave subscription payments and incomplete verification refunds. It remains active when new automatic charging is disabled. Signed payment webhooks continue to apply refunds, reversals and chargebacks through the existing payment controls; these endpoints do not run the broader historical donations/payment-adjustment audit worker.

## Activation order

1. Apply migration `20261213160000_billing_scheduled_jobs` after the verified-card migration; generate Prisma and deploy compatible API/web changes through the existing staging release checks.
2. Set staging CRON_SECRET privately. Test the two staging endpoints with Flutterwave test credentials (native cron only runs in Production); prove unauthenticated rejection, overlap exclusion, cursor recovery, test renewal/refund/cancellation and no charge after cancellation.
3. Obtain Flutterwave approval for unattended NOAUTH tokenized charges. Supply the correct live provider credentials, webhook configuration, supported currencies and the current/retained INTEGRATIONS_ENCRYPTION_KEY.
4. The production deployment configures the two daily Vercel cron schedules. Enable SUBSCRIPTION_AUTORENEW_ENABLED=true and FLUTTERWAVE_NOAUTH_APPROVED=true only for the approved merchant and verified deployment. Keep both false until then. A controlled real-money acceptance test still needs explicit authorization at execution time.
5. Enable missed-run/failure/backlog alerts. To stop future unattended billing, set SUBSCRIPTION_AUTORENEW_ENABLED=false; keep reconciliation running. Customer cancellation remains available and preserves remaining access.

## Refund API

The implementation uses the documented v3 POST /transactions/{original_transaction_id}/refund with the exact verification amount. Funds come from the merchant's available balance. GET /refunds/{refund_id} polls the original refund; no duplicate refund request is issued for an uncertain response.

Flutterwave's plain `completed` refund status means initiated/pending disbursement, so it maps to submitted. Final completed-mpgs/completed-preauth and other documented final statuses map to completed. Polling accepts the documented amount_refunded field and validates the original transaction, amount and currency when supplied before changing state. Card posting time is controlled by the provider/bank. See https://developer.flutterwave.com/docs/payment-operations/refunds .

## Local verification

On 13 December 2026, 464 focused backend unit/config checks, 9 scheduled-job PostgreSQL/HTTP checks, 16 verified-card/renewal PostgreSQL checks and 14 focused web checks passed. The job HTTP tests include the real global guards and request middleware, invalid/missing credentials, no JWT lookup, GET/POST, no-store responses, cross-instance lease overlap, expired lease recovery, durable cursor rotation, refunds after cancellation, disabled charging and private database roles. API/web type checks, backend Nest build, scoped lint and whitespace checks passed. The final migration was applied only to disposable localhost test databases; hosted migration, schedule registration, environment changes and live payments remain pending.

Hosted release acceptance uses the same secret with `?dryRun=true` on each job URL. This validates the migrated job state and authentication but never acquires a lease, calls a provider, grants access or sends a receipt. A normal renewal call returns disabled while approval is pending. Initial verified-card checkout remains available with normal customer authentication; unattended charging is a separate, disabled switch, clearly disclosed at checkout and in Billing.

Signed upload links reserve the bucket's maximum permitted object size (50 MiB) until their three-hour reservation expires. Published bytes are counted once; unused reserved capacity remains held while a link could be reused. Expired reservations are cleaned up by subsequent upload requests, preserving published assets. This requires no additional scheduled job.

Native NestJS deployments use `framework: "nestjs"` and Fluid compute. Do not add a `functions` glob: the native framework generates the function and Vercel rejects unmatched API-directory patterns before building. The checked release configures and verifies the project-level 300-second default through the Vercel project API, without changing memory, build resources or the billing plan. This is a maximum invocation duration, not a continuously running process.
