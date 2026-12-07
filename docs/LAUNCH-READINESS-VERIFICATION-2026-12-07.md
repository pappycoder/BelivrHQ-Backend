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
| Backend application suites | Hosted PR CI subsequently passed all 166 suites / 5,182 tests in one coverage run: statements 87.98%, branches 81.61%, functions 83.76%, lines 88.39%. Earlier local sandbox-limited runs are superseded by this complete result. |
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

A read-only staging public/Auth/Storage snapshot was encrypted and verified locally on 6 December at 22:40:18 UTC. Its archive is in the backend's ignored private `.ops/readiness-backups` directory. Key material and contents are excluded from source control and this report. At initial verification there was no approved off-workstation destination. The owner subsequently selected Google Drive and chose manual upload. A ZIP containing only authenticated ciphertext, a checksum and upload instructions is prepared in the private workspace folder `../BelivrHQ-Recovery-Upload`; upload/download verification is not yet confirmed. The backup decryption key is excluded. No daily backup schedule is configured, so ongoing 24-hour RPO and four-hour hosted RTO are not yet certified.

The controlled staging alert delivery attempt was rejected by Resend with HTTP 401 using the available local staging configuration. This does not establish that deployed mail or Supabase SMTP is broken. Pulling the current pinned Vercel staging environment was forbidden for the available CLI identity, including with the configured team scope. No hosting configuration was changed and no test mail was accepted. Follow-up: the distinct existing Admin staging company-sender configuration succeeded. Resend accepted one labelled staging test and the owner confirmed inbox receipt at belivrhq@gmail.com. The local Backend preview configuration now uses that verified existing configuration; production and hosted environment settings were not changed. The owner is restoring Vercel access so deployed staging settings can be checked.

| Remaining operational acceptance | Required next step |
| --- | --- |
| Staging publication | Review/commit/release through existing CI; apply the backend migration before releasing Web/Admin consumers. |
| Alert delivery and scheduling | Controlled test delivery and inbox receipt passed using the existing Admin staging company sender. Verify deployed configuration after Vercel access is restored, then configure an approved scheduler and test failure/recovery delivery. |
| Account email journeys | After staging deployment, verify confirmation/reset/invitation inbox receipt and single-use links using the authorized test recipient. |
| Support mailbox | Independently verify support@belivrhq.com delivery and response handling. |
| Sandbox payment acceptance | Complete the documented provider-sandbox journey on deployed staging. No live charge is authorized. |
| Offsite recovery | Google Drive selected; manual upload package prepared. Complete upload/download checksum verification, separately secure the decryption key, establish daily backups and complete an isolated full-stack recovery drill. |
| Hosted worker acceptance | Use a temporary isolated queue namespace with schedules and customer providers disabled; permanent workers remain on hold. |
| 100-user capacity | Prepare 100 distinct controlled staging identities and fixture members, verify isolation, then execute the guarded ramp and record latency/errors/throttling/pool/queue recovery. This load run has not been performed. |

The code and local evidence support review and staging rollout. The pending hosted acceptance and recovery arrangements remain requirements before a marketing launch readiness claim.

## Staging rollout follow-up

- Backend PR #132 merged to staging at `39b5aeb9a9df9d1dd3e7ccde09132f9e2fd29aaa`; checked migration, candidate readiness, promotion and canonical smoke checks passed. A separate pinned read-only query confirmed both new tables have RLS enabled and deny browser roles, and the migration is finished. The deployed API returned health 200, accepted a labelled consented fixture observation with 202, deduplicated a repeated submission to one stored count, and rejected string false consent with 400.
- Admin PR #23 merged to staging at `e5c4465b1ec49bb908262357318fd42ab4b44227`; all required CI checks, candidate readiness, promotion and authenticated smoke checks passed. Public staging access remains Vercel protected (302 to vercel.com), as configured; this is not a health failure.
- Web PR #145 passed 171 of 172 hosted browser checks; WebKit exposed a disabled-JavaScript intro fallback defect. Commit `2420102` adds explicit noscript hiding and a stronger regression. Production build, budgets and all 24 targeted local Chromium/WebKit intro checks pass. The complete hosted rerun passed all 172 browser checks. PR #145 then merged to staging at `d1c131fb024ed6601e4547523e83d4cb6da61937`; required checks, candidate readiness, promotion and authenticated smoke checks passed. An unauthenticated browser reaches Vercel login on the protected staging domain; that is not an application failure.
- The owner selected manual Google Drive upload and confirmed the labelled staging alert in belivrhq@gmail.com. The private upload ZIP authenticates against the existing backup key and passes its local checksum; no offsite upload/download receipt or daily schedule is yet confirmed.
- Main/production has not been promoted.

Further follow-up: Vercel access was restored. Preview email metadata confirms a protected key exists (its absence from env pull is intentional for sensitive variables), but the sender domain was not belivrhq.com. Updated only Preview RESEND_API_KEY and RESEND_FROM to the previously verified existing company sender; production settings were not changed. A full checked staging backend workflow rerun is in progress so the new settings take effect. Docker Desktop was updated by the owner to 4.101.0; installed status, engine 29.10.1 and existing container health were verified. The full local recovery rehearsal is in progress and is not yet certified.

Recovery follow-up: the actual archive rehearsal exposed a generated Auth-column UPDATE in the storage-origin rewrite. The driver now checks information_schema before dynamically planning each UPDATE, supporting older v2 archives without changing generated fields. All 21 recovery guard tests pass; a new real PostgreSQL generated-text/JSON regression and the full encrypted PostgreSQL/Auth-password/file-ownership/ACL copy test also pass. The real local archive has restored with matching public and persistent Auth fingerprints, but full Auth/Storage service acceptance is still in progress. The separately prepared manual Drive ZIP is unchanged. The checked staging backend redeployment with the company sender completed successfully.
