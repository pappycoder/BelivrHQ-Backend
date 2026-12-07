# Launch-readiness implementation verification — 7 December 2026

Implementation covers the approved assessment items 2–8 across Backend, Web and Admin. This report records the local verification completed before staging publication. No permanent worker activation, live charge, customer message or paid resource was performed. Hosted acceptance remains pending as described below.

## Delivered

- Disabled nightly inactive-member, linked-record and audit-history deletion, with a regression protecting retention.
- Added support@belivrhq.com contact paths for public, Enterprise and account assistance.
- Added an optional registration referral question and separately consented campaign observations. Withdrawal clears browser attribution; attribution failure cannot block registration. Public events cannot assert payment or activation.
- Added the admin acquisition report with confirmed, environment-bound, read-only queries, UTC date ranges, authoritative conversion/activation data and synthetic-fixture exclusions. Existing admin schema/control-state architecture is unchanged. The backend owns the two new tables and migration in the existing application database.
- Prepared encrypted recovery snapshots, fixed-recipient health alerts to belivrhq@gmail.com, isolated acceptance instructions and a guarded staging capacity ramp through 100 fixture users.
- Kept the homepage intro once per tab and within its early-document three-second deadline. Reduced initial font/diagnostics loading; kept consent controls usable on phones. Added required Chromium and mobile WebKit journey/accessibility checks.

## Verified locally

| Area | Result and scope |
| --- | --- |
| Backend application suites | 159 suites / 3,823 tests passed initially; the seven socket/process suites blocked by sandbox permissions passed separately outside that sandbox (1,360 tests). All 166 suites covered across those runs. |
| Final registration/acquisition changes | Two targeted suites, 71 tests passed after optional-attribution resilience and DTO array validation refinements. |
| Backend build/type/lint | Production build and both typechecks passed. Lint has no errors and four existing warnings in an unchanged billing test. |
| Backend operational regressions | Release checks: 114 passed. Alert/configuration tests passed, including durable retries after a lost provider acknowledgement and recovery deduplication. |
| Web | Production build, typecheck, lint and UI audit passed. Unit suite: 108 files / 999 tests passed. Release checks: 97 passed. |
| Web browser gate | 172 checks passed: 153 Chromium and 19 mobile WebKit, including registration, consent/referral, billing recovery, intro, legal, security and accessibility. Providers/API were mocked or blocked; these are not hosted transaction receipts. |
| Admin | Production build, typecheck and lint passed. Unit/security checks: 49 passed; the ten PostgreSQL cases are verified separately in a disposable PostgreSQL cluster. |
| Actual acquisition migration | The backend migration and RLS/role restrictions were verified in disposable PostgreSQL. Admin’s ten database checks also passed; their final version uses a standalone synthetic read-contract fixture so CI does not depend on a sibling checkout. Backend’s existing modeled-table access tests cover the new tables. No Supabase data modified. |
| Admin browser suite | All 24 checks passed, including confirmation, environment switching, record refresh/counts, copy feedback and the new acquisition report on mobile. Synthetic local fixtures; no hosted records read or changed. |
| Recovery regression | Isolated PostgreSQL snapshot/restore passed, including synthetic Auth/Storage transport, file ownership, ACLs and password preservation. This is not a complete hosted Supabase restore certificate. |
| API/worker recovery | Disposable local PostgreSQL/Redis smoke passed: readiness healthy, controlled job completed, worker absence produced readiness 503 while liveness stayed 200, and restart recovered. No hosted/customer queue was started. |

The final homepage entry bundle is 236,410 gzip bytes, within the tightened 260,000-byte budget (previous assessment approximately 344,580 bytes). Help/login also pass their tightened budgets. Font preloads fell from three to two.

Controlled mobile profiling after the intro deadline fix, before the final diagnostics-loading change, measured first-visit LCP around 1.84–1.92 seconds and repeat LCP around 1.61–1.68 seconds. Under that throttling hydration occurred after the deadline, so the intro was skipped rather than restarted; DOM-ready plus overlay removal remained around six seconds. These three-sample local measurements do not certify field Core Web Vitals, INP or complete interactivity. The final browser gate covers the later diagnostics and mobile consent changes.

## Recovery copy and operational gaps

A read-only staging public/Auth/Storage snapshot was encrypted and verified locally on 6 December at 22:40:18 UTC. Its archive is in the backend's ignored private `.ops/readiness-backups` directory. Key material and contents are excluded from source control and this report. The owner has no approved off-workstation destination; nothing was uploaded. No daily backup schedule is configured, so ongoing 24-hour RPO and four-hour hosted RTO are not yet certified.

The controlled staging alert delivery attempt was rejected by Resend with HTTP 401 using the available local staging configuration. This does not establish that deployed mail or Supabase SMTP is broken. Pulling the current pinned Vercel staging environment was forbidden for the available CLI identity, including with the configured team scope. No hosting configuration was changed and no test mail was accepted. An authorized owner must refresh the private provider configuration through the existing secure configuration workflow; do not paste credentials into chat.

| Remaining operational acceptance | Required next step |
| --- | --- |
| Staging publication | Review/commit/release through existing CI; apply the backend migration before releasing Web/Admin consumers. |
| Alert delivery and scheduling | Correct authorized private provider configuration, verify the labelled mail in belivrhq@gmail.com, then configure an approved scheduler and test failure/recovery delivery. |
| Account email journeys | After staging deployment, verify confirmation/reset/invitation inbox receipt and single-use links using the authorized test recipient. |
| Support mailbox | Independently verify support@belivrhq.com delivery and response handling. |
| Sandbox payment acceptance | Complete the documented provider-sandbox journey on deployed staging. No live charge is authorized. |
| Offsite recovery | Select an approved destination, separate keys from archives, establish a daily schedule and complete an isolated full-stack recovery drill. |
| Hosted worker acceptance | Use a temporary isolated queue namespace with schedules and customer providers disabled; permanent workers remain on hold. |
| 100-user capacity | Prepare 100 distinct controlled staging identities and fixture members, verify isolation, then execute the guarded ramp and record latency/errors/throttling/pool/queue recovery. This load run has not been performed. |

The code and local evidence support review and staging rollout. The pending hosted acceptance and recovery arrangements remain requirements before a marketing launch readiness claim.
