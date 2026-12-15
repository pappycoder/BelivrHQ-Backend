# Email verification before workspace access

Sign-in uses the existing Supabase password check. Only `email_not_confirmed` (or its exact legacy equivalent) starts email verification; invalid credentials remain generic. An eligible active, unarchived profile and church are required. The response contains an opaque UUID challenge, a masked address, expiry and resend delay, never a workspace token.

The backend generates an existing user's Supabase **signup** code and sends it through the existing branded email delivery service. It does not disable Confirm Email, change the password, auto-confirm an address or use a magic-link/passwordless token. Supabase's supported six- or eight-digit code is shown in the same email frame as other account mail. No hosted template update, worker or new scheduled job is required.

`POST /auth/email/verify` accepts `challengeToken` and `code`. `POST /auth/email/resend` accepts only `challengeToken`. Both require the normal action-bound bot proof and public auth rate limit. Challenges last ten minutes, sends have a sixty-second cooldown and ten-per-hour account limit, and verification allows five attempts per ten-minute account window. All three budgets use atomic fixed windows: only the first increment sets the TTL, so rejected requests cannot extend a block. Resend invalidates the old challenge and does not reset failed attempts. Redis stores a code digest and account binding, not a password or Supabase session. A successful challenge is atomically consumed before Supabase verifies the signup code and email/subject binding. Failure is closed; users can sign in again to recover after an interrupted confirmation.

Successful confirmation uses the same sign-in completion as password login. Existing authenticator and legacy factor migration remain required. Only normal approved sessions can enter protected APIs. Church deletion/inactive profile checks remain in force. Email confirmation never applies, refunds or reconciles a subscription payment; existing subscription gates still decide workspace access.

The web `/verify-email` page uses the existing AuthShell, AuthFormWrapper, AuthField, buttons, theme switch, ALTCHA component and error toast. The pending challenge exists only in memory; refreshing or opening a new tab asks for sign-in again. No password, OTP or workspace credential is put into URLs or browser storage. The proxy strips tokens from pending email/MFA responses and uses HttpOnly cookies only for a completed sign-in.

## Operational rollout

Release the compatible web frontend first, then the backend, through staging; older frontends do not understand the new pending-email response. Keep Supabase email confirmation enabled and the branded email sender configured. Existing confirmation links remain valid until superseded by a newly generated code. Test with synthetic local provider/email fixtures; hosted inbox delivery and the real Supabase signup-OTP exchange require staging acceptance with an owner-controlled account. No actual email, account mutation, payment, refund or hosted configuration change is part of local verification.

## Local validation (2026-12-15)

- Backend: 195 targeted auth, authenticator, bot-protection and account-email unit tests; 786 real loopback HTTP auth/bot checks. Production build, TypeScript and scoped lint pass.
- Web: 43 session/proxy, bot-protection and middleware unit checks; 71 Chromium/mobile-WebKit registration, email verification and subscription checks. Production build and TypeScript pass; scoped lint has no errors (two existing auth effect warnings).
- Coverage includes invalid credentials, code expiry, atomic concurrent consumption/replay, resend cooldown and account attempt limits, six/eight-digit provider codes, inactive/deleting accounts, identity mismatch, delivery/cache failure, MFA continuation, HttpOnly token withholding and workspace-route denial. Payment and provider/email responses are synthetic fixtures, not real staging transactions or inbox delivery.
