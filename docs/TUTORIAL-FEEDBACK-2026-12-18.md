# Tutorial feedback fixes — 18 December 2026

New church registration defaults to a separate **Free trial** selection. It grants one calendar month of Essentials at NGN 0 without a payment, card mandate or registration-checkout capability. Paid Essentials, Community and Network selections retain their normal fee. NGN is the default currency; an explicit supported currency preference is retained. The trial cannot be started from subscription checkout. Historical card trials, refunds and pending payments retain reconciliation support.

The email callback validates confirmation with the authentication provider, closes only its confirmation session and requires normal password/MFA sign-in. Signup and bounded account-bound resend redirect to `/confirm-email`. Add that exact route to the staging and production provider redirect allowlists before releasing the corresponding environment. Do not use administrative email-confirmation overrides to certify this fix.

## Shared role access

Every active staff role receives `workspace:read`, `branches:read`, `account:read`, `account:update`, `notifications:read` and `notifications:update`. These grants are effective on the server even when omitted from a role save and are locked in the permission editor. Branch reading retains existing branch/HQ scope. Member, financial and administration records require their independent grants. Global template defaults remain inherited; additional church grants can be removed after reload. Permission replacement uses bulk inserts in one transaction to avoid long per-permission remote writes.

Appointment editing uses its actual form and appointment-scoped participant API. The visitor name remains visible before and after saving. The existing party/branch and update-permission policies remain enforced.

## Other fixes

- Milestone removal explicitly means permanent deletion; the member is retained.
- Receipt PDFs use statically traceable bundled fonts and logo, including the initial PDF font. Receipt delivery still depends on a configured channel.
- Staff filters include role and branch alongside status and name/email search.
- Notification preferences are persisted per profile for optional in-app categories. Mandatory security, system, billing and receipt notices remain enabled. This does not opt out of external email/SMS services.
- Sermon saves reset the saved form and branch dirty state. Church settings reset to server values and show All changes saved.
- Enterprise is not a self-service upgrade and its upgrade tutorial is skipped.

## Release and verification

Apply additive migration `20261218090000_shared_access_and_notification_preferences`. It adds the profile preferences field and missing shared permission catalog entries; existing records default to all optional in-app categories enabled. Release backend and Web together through normal staging CI/migration/promotion/smoke gates. Keep main unmerged.

Verified locally: complete backend coverage gate (173 suites / 5,367 tests; branches 80.5%, functions 82.63%, lines 87.37%, statements 86.94%), complete backend real-database suite (40 suites / 360 tests), all migrations on a fresh disposable database, 32 paid-card/historical-trial persistence regressions, production build, lint, actual isolated local signup and provider-email confirmation, UI saves with API read-back, and actual receipt download with rendered PDF inspection. Historical card-trial tests explicitly seed already-initialized pending checkouts; new paid Essentials is checked at its full fee. The unchanged security audit passes after same-major semver 6.3.2/7.8.6 patches, including pinned transitive consumers.

Web verification includes its complete unit suite (111 suites / 1,065 tests before the final proxy regression), focused proxy tests, production build and lint. Production-build browser regressions and hosted staging checks are tracked separately; local checks do not certify hosted email redirects or serverless packaging.

Review artifacts live outside the repositories in `output/fix-review-2026-12-18`. Newly unblocked tutorials must use the approved staging recording pipeline, remain strictly under two minutes and be marked Ready for review only after complete export validation. Owner approval remains separate.
