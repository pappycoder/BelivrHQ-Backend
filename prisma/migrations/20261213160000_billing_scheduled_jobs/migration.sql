BEGIN;
CREATE TABLE billing_job_states (
 job_key TEXT PRIMARY KEY,
 cursor TEXT NOT NULL DEFAULT '',
 lease_token TEXT,
 lease_until TIMESTAMP(3),
 last_started_at TIMESTAMP(3),
 last_completed_at TIMESTAMP(3),
 last_failed BOOLEAN NOT NULL DEFAULT false
);
INSERT INTO billing_job_states(job_key) VALUES ('renewals'),('reconciliation');
ALTER TABLE billing_job_states ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON billing_job_states FROM PUBLIC, anon, authenticated;
CREATE INDEX billing_job_open_payments ON subscription_payments(reference)
 WHERE gateway='flutterwave' AND status IN ('pending','failed');
CREATE INDEX billing_job_rejected_verifications ON subscription_payments(reference)
 WHERE gateway='flutterwave' AND intent='card_verification' AND status='success' AND application_status='review';
CREATE INDEX billing_job_pending_refunds ON billing_mandates(verification_reference)
 WHERE trial_started_at IS NOT NULL AND refund_state <> 'completed';
COMMIT;
