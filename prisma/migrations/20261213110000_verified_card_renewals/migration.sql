BEGIN;
CREATE TABLE billing_mandates (
 church_id TEXT PRIMARY KEY REFERENCES churches(id) ON DELETE CASCADE,
 id TEXT NOT NULL UNIQUE, enabled BOOLEAN NOT NULL DEFAULT false,
 consent_at TIMESTAMP(3) NOT NULL, consent_version TEXT NOT NULL,
 plan "SubscriptionPlan" NOT NULL, cycle "BillingCycle" NOT NULL,
 currency TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0), billing_email TEXT NOT NULL,
 token_ciphertext TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
 card_brand TEXT NOT NULL, card_last4 TEXT NOT NULL, card_expiry TEXT NOT NULL,
 verified_at TIMESTAMP(3) NOT NULL, token_expires_at TIMESTAMP(3) NOT NULL,
 next_charge_at TIMESTAMP(3) NOT NULL, cancelled_at TIMESTAMP(3),
 state TEXT NOT NULL DEFAULT 'active', attempt_reference TEXT,
 trial_started_at TIMESTAMP(3), trial_ends_at TIMESTAMP(3),
 verification_reference TEXT NOT NULL, verification_amount INTEGER NOT NULL,
 refund_state TEXT NOT NULL DEFAULT 'not_required', refund_id TEXT,
 updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX billing_mandates_due ON billing_mandates(enabled,next_charge_at);
ALTER TABLE billing_mandates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON billing_mandates FROM PUBLIC,anon,authenticated;
ALTER TABLE subscription_payments ADD COLUMN renewal_cycle_key TEXT;
CREATE UNIQUE INDEX subscription_payments_renewal_cycle_key_key ON subscription_payments(renewal_cycle_key);
COMMIT;
