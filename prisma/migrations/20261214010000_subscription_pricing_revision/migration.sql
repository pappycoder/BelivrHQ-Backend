-- Runtime lowers legacy renewal amounts once, before a future payment is prepared.
-- Do not rewrite historical payments or an already-processing provider attempt.
ALTER TABLE billing_mandates ADD COLUMN pricing_revision TEXT NOT NULL DEFAULT '2026-12-13';
