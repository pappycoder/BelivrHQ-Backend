# Flutterwave sandbox customer emails

Two staging test transactions with different registered checkout emails returned
the same `ravesb_<20 hexadecimal characters>_<email>` customer identity from
Flutterwave's server-side verification API. This is observed sandbox behavior;
Flutterwave's public testing guide documents merchant-directed test receipts but
does not explain this verification-field substitution.

Subscription card verification and token enrollment share one email policy:

- Accept a case-insensitive match against the server-stored checkout email.
- Otherwise accept only the observed sandbox alias format, only for Flutterwave,
  with a `FLWSECK_TEST-` secret key, outside a Vercel production deployment.
- Live keys, missing keys, other gateways, missing emails and arbitrary mismatches
  remain strict. A browser request cannot select this exception.
- Preserve the registered checkout email in the payment and billing mandate;
  do not strip the alias prefix or replace the registered email with the merchant
  identity. Do not change the gateway's raw verification response.
- Reference, amount, currency, success, card token/details, ownership, consent,
  duplicate-card and refund/idempotency checks remain in force. This change does
  not enable unattended charges or NOAUTH.

Existing payments already in review remain in review. Do not reset payment
status, activate historical trials, or retry an uncertain refund as a side effect
of deploying this policy. A pending/new sandbox checkout can validate normally.

Local regressions cover shared aliases across registered emails, live and
production rejection, malformed identities, missing configuration, other
gateways, preserved account email, repeat verification and independent payment
checks. Integration tests use isolated local PostgreSQL and a mocked gateway.

Before calling live billing accepted, perform a merchant-controlled live checkout
and confirm Flutterwave returns the submitted account email. A real live mismatch
must stay under review; sandbox evidence is not a guarantee about live responses.

Provider references:

- https://developer.flutterwave.com/docs/testing
- https://developer.flutterwave.com/docs/transaction-verification
- https://developer.flutterwave.com/docs/recurring-payments/card-tokenization
