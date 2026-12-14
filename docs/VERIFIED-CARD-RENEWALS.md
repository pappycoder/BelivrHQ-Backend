# Verified-card registration and automatic renewal

Local implementation, 13 December 2026. No hosted migration, deployment, real payment, secret change or worker activation has been performed.

## Customer journey

Your church → Your account → Select plan → Review → Verify card. Review creates a pending account and a signed, scoped registration-checkout capability, not an authenticated workspace session. Registration billing always requires verified-card recurring checkout. Workspace access begins only after server verification of reference, amount, currency, successful card payment, billing email and usable provider token. Raw PAN/CVV never enters application storage.

The authorization checkbox is required and unchecked initially. Store consent version/time, encrypted token, unique hashed provider token, masked card metadata, authorized renewal price/currency/interval and next charge date. Existing accounts stay manual until they explicitly opt in. Exact duplicate provider tokens are restricted by a unique database constraint. Flutterwave tokens are email-tied: this does **not** guarantee uniqueness of physical cards across emails. A global physical-card restriction needs a reliable provider fingerprint contract.

## Approved Essentials offer

A new church without paid history or an earlier mandate receives one free **calendar month**, on either monthly or annual Essentials. Collect the server-quoted US$1 equivalent in the chosen supported currency, then request a full refund of that exact amount. Disclose bank posting delays. First renewal after the month is the authorized monthly or annual price ($10 or $108 at current USD prices). Trial upgrades receive no monetary credit for the free period. Replacing a cancelled card preserves historical trial and refund records.

Persist refund intent before requesting it. Confirm an outstanding refund against original transaction and full amount. Unknown outcomes enter review and must not issue a second refund automatically. Verification refunds never revoke free-month access. Invalid verification receives no access and a verification refund is requested when appropriate.

## Renewal and cancellation

An authenticated scheduled HTTP job processes due renewals; no persistent worker is required. See BILLING-SCHEDULED-JOBS.md. It locks the church, validates mandate/entitlement continuity, records one deterministic reference and unique mandate-period key, then dispatches a Flutterwave saved-token charge under the same church lock used for cancellation. Grant access only after server verification. Pending or unknown provider outcomes are reconciled, never blindly charged twice. Expired tokens, held/changed plans or billing dates over 48 hours overdue require review; no mass catch-up billing.

Church administrators cancel from Plan & Billing or Settings → Billing. Cancellation is durable and idempotent, stops future dispatch, and preserves remaining paid/free access. Already-dispatched payments may settle; reconciliation preserves the cancelled state. Role and billing:update checks remain required. Cancel automatic renewal before changing plans; any new mandate requires fresh authorization.

## Operational prerequisites before rollout

Apply migration `20261213110000_verified_card_renewals` after the usage migration; generate Prisma client. Provision the existing INTEGRATIONS_ENCRYPTION_KEY and include billing tokens in normal key rotation. Initial verified-card checkout is independent of the unattended-charge switches and remains available while approval is pending, with paused-payment disclosures. Enable SUBSCRIPTION_AUTORENEW_ENABLED and FLUTTERWAVE_NOAUTH_APPROVED only after merchant approval for unattended card charges, supported currency/payment method validation, and operational scheduled HTTP jobs plus reconciliation monitoring. Both flags default false. The existing worker rollout hold remains in force for other queue workflows; it does not block these subscription HTTP jobs.

Flutterwave payment plans cannot express a one-month initial free period followed by a different annual interval, so the application schedules saved-token charges rather than creating a second independently recurring provider plan. Cancellation therefore revokes the sole scheduler's mandate. Production requires a provider test-mode rehearsal of card authentication, token return, refunds, expiry, failure/reconciliation and cancellation; local mocks do not establish merchant eligibility or real bank refund timing.

Provider references: https://developer.flutterwave.com/docs/recurring-payments/card-tokenization and https://developer.flutterwave.com/reference/charge-a-tokenized-card .

## Local review

Use the isolated localhost test database only. `test/e2e/automatic-renewal.e2e-spec.ts` exercises actual PostgreSQL transactions with a simulated provider, including monthly/annual free periods, refunds, invalid card, consent, duplicate concurrent renewal, unknown response, cancellation/in-flight settlement and token expiry. `test/e2e/platform-subscriptions.e2e-spec.ts` preserves the HTTP payment and authorization contracts.

For a fictional visual simulation, run the web dev server on 127.0.0.1:3109 with BELIVRHQ_PREVIEW_DIST_DIR=.next-registration-review; run `scripts/preview-registration.cjs` with the explicitly pinned localhost test database. Open http://127.0.0.1:3110/__demo . It uses real billing services and fictional provider responses; unlisted API writes are blocked. `BelivrHQ-Web/test/local/verified-registration.mjs` tests the five-step journey, authorization gating, annual/NGN quote, simulated verified checkout and refund, cancellation persistence, blocked charge after cancellation and mobile layout. Never submit a real card to this simulation.

## Verification recorded 13 December 2026

- 505 focused backend unit checks passed (billing, provider, auth and company email); 44 encryption/key-rotation checks passed.
- 16 verified-card/renewal PostgreSQL checks and 10 platform-subscription HTTP checks passed, including explicit cancellation authorization and exact NGN conversion/refund amount.
- 32 focused web checks passed. API and scripts TypeScript checks, web TypeScript, scoped lint and whitespace checks passed.
- Local production build passed, including all 115 static pages. It reports the Sentry Edge Runtime `process.features` warning and the Next.js middleware deprecation notice.
- The complete fictional browser journey passed on desktop with a mobile-width check. A later final replay was interrupted; the final display changes were checked directly in the visible browser. Verified the free-month badge, original verification currency, masked card, full-refund status, cancellation confirmation, persisted Off state and preserved access date. A local renewal attempt after cancellation returned 409 without changing access. No real card or Flutterwave charge was submitted.

## Pricing from 14 December 2026

Essentials, Community and Network cost USD 5, 10 and 20 monthly, or USD 57, 114 and 228 yearly (5% off twelve monthly payments). New Essentials retains its free calendar month and fully refunded USD1-equivalent verification. Historical/provider-processing payments keep their frozen amount. Existing legacy mandates receive a one-time reduction before status is shown or a future charge is prepared, using the new/old USD price ratio on their agreed local amount, with exact half-price monthly rounding; ambiguous yearly local rounding favours the customer (minimum one whole unit). This avoids a new FX lookup or any increase; the pricing revision prevents repeated reductions. Cancellation and processing attempts remain intact. Apply migration `20261214010000_subscription_pricing_revision` before the API rollout.

Subscription checkout always requests `payment_options: 'card'`. Flutterwave’s **Enable Dashboard Payment Options** override must be unchecked so per-payment options take effect. Card collection/tokenization does not enable unattended NOAUTH charging; the existing approval flags stay false until merchant approval. Only documented supported card currencies configured in `SUBSCRIPTION_FLUTTERWAVE_CURRENCIES` are offered, with USD retained for base-price display. Other church payment flows retain their own payment options.

The owner confirmed USD card collection on 2026-12-14. The checked release configures `SUBSCRIPTION_FLUTTERWAVE_CURRENCIES=USD,NGN` separately for staging and production before deploying the candidate. This changes initial/manual checkout currency availability only; unattended charging still requires the existing NOAUTH approval flags.
