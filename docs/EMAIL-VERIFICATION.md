# Confirmation-link email verification

Signup uses the existing Supabase `signUp` confirmation-link template and sender. The web immediately notifies the user when signup requests email confirmation. Registration still establishes billing-only access; it never grants a workspace session.

When Supabase rejects a correct password with `email_not_confirmed`, the backend checks that the profile and church are active, automatically calls `auth.resend({type: 'signup'})`, and returns a restricted confirmation-link resend capability. The frontend shows a sent notice only when Supabase accepts the request. Cooldown and delivery-failure responses stay on the verification screen without claiming a new email was sent.

The user opens the email link, then signs in normally. Supabase verifies the link. Password sign-in, existing authenticator/MFA, active-account checks and subscription gates still determine workspace access. Provider tokens returned in the login URL fragment are cleared rather than used as an application session.

The glass `/verify-email` page provides link instructions, a sixty-second resend cooldown, a return-to-sign-in link. It has no email OTP field or CAPTCHA. CAPTCHA remains on login and registration; resend uses the password-issued account-bound capability and fixed-window budgets. `POST /auth/email/resend` accepts only the opaque account-bound capability; callers cannot supply a different email address. The capability lasts ten minutes, independently of the confirmation link's provider-controlled expiry. It exists only in React memory and Redis, never browser storage or URLs. Expired capabilities require password sign-in again.

The signup OTP endpoint is removed from the backend and returns 410 at the web proxy. Old email-OTP capabilities cannot be used for the new resend path. Authenticator codes and legacy MFA migration remain supported.

Send budgets retain the fixed-window security fix: one resend per sixty seconds and ten sends per hour, with atomic expiry set only on the first increment. Rejected requests cannot extend the windows. Redis failure does not permit sending outside these budgets. No worker, new scheduler, migration or hosted template change is required.

Deploy the backend link-sending change before the web instructions. During the transition, users can open their emailed confirmation link and return to normal sign-in; the old OTP form is retired. Keep Supabase email confirmation enabled and the existing working sender/template. Tests use synthetic provider/email responses; inbox delivery and the real link exchange require an owner-controlled staging sign-in.

Billing customer-email matching is unchanged. Flutterwave card tokens are tied to their original customer email; confirmation of a BelivrHQ email cannot approve a mismatched payment or enroll a mismatched card mandate. Staging manual payment approval is a separate operator action.
