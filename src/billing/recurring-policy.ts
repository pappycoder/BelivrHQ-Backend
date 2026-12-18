import { ConfigService } from '@nestjs/config';
import { ServiceUnavailableException, BadRequestException } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { Prisma, SubscriptionPlan, BillingCycle } from '@prisma/client';
import { encryptStored } from '../config/stored-encryption';
import { secretKeys } from '../config/secret-keys';
import { PaymentVerifyResult } from '../giving/services/payment-gateway.interface';
import { subscriptionEnd, SUBSCRIPTION_PRICING_REVISION } from './plans';
import { reducedRenewalAmount } from './renewal-pricing';
export const RECURRING_CONSENT_VERSION = '2026-12-13';
/** Sandbox may return one merchant test identity for different checkout emails. */
export function verifiedCardEmailMatches(
  config: ConfigService,
  gateway: string,
  expected: string | null,
  returned: string,
) {
  if (!expected || !returned) return false;
  if (expected.toLowerCase() === returned.toLowerCase()) return true;
  return (
    gateway === 'flutterwave' &&
    /^FLWSECK_TEST-/.test(config.get<string>('FLUTTERWAVE_SECRET_KEY', '')) &&
    config.get<string>('VERCEL_ENV') !== 'production' &&
    /^ravesb_[a-f0-9]{20}_[^@\s]+@[^@\s]+\.[^@\s]+$/i.test(returned)
  );
}
export interface RecurringQuote {
  pricingRevision?: string;
  enabled: true;
  trial: boolean;
  renewalAmount: number;
  verificationAmount: number;
  consentVersion: string;
}
export function recurringReady(config: ConfigService) {
  return (
    config.get<string>('SUBSCRIPTION_AUTORENEW_ENABLED') === 'true' &&
    config.get<string>('FLUTTERWAVE_NOAUTH_APPROVED') === 'true'
  );
}
export function cardSetupReady(config: ConfigService) {
  try {
    secretKeys('INTEGRATIONS_ENCRYPTION_KEY', (name) => config.get(name));
    return true;
  } catch {
    return false;
  }
}
export function requireVerifiedCardSetup(config: ConfigService) {
  if (!cardSetupReady(config))
    throw new ServiceUnavailableException(
      'Verified card checkout is not yet available. Please contact BelivrHQ.',
    );
}
export async function enrollVerifiedCard(
  tx: Prisma.TransactionClient,
  config: ConfigService,
  payment: {
    reference: string;
    church_id: string;
    plan: SubscriptionPlan;
    cycle: BillingCycle;
    currency: string;
    amount: number;
    gateway: string;
    billing_email: string | null;
  },
  verified: PaymentVerifyResult,
  quote: RecurringQuote,
  consentAt: string,
  accessEnd: Date,
  accessStart: Date,
) {
  const card = verified.card;
  if (
    verified.channel !== 'card' ||
    !card?.token ||
    !/^\d{4}$/.test(card.last4) ||
    !/^\d{2}\/\d{2,4}$/.test(card.expiry) ||
    !verifiedCardEmailMatches(
      config,
      payment.gateway,
      payment.billing_email,
      verified.customerEmail,
    )
  )
    throw new BadRequestException(
      'A verified card tied to your billing email is required. Contact support with your payment reference.',
    );
  const renewalAmount =
    quote.pricingRevision === SUBSCRIPTION_PRICING_REVISION
      ? quote.renewalAmount
      : reducedRenewalAmount(payment.plan, payment.cycle, quote.renewalAmount);
  const id = randomUUID(),
    now = new Date();
  const key = secretKeys('INTEGRATIONS_ENCRYPTION_KEY', (name) => config.get(name))[0];
  const existing = await tx.billingMandate.findUnique({ where: { church_id: payment.church_id } });
  if (existing?.verification_reference === payment.reference) return;
  if (existing?.enabled)
    throw new BadRequestException('Cancel your previous automatic renewal before replacing it.');
  await tx.billingMandate.upsert({
    where: { church_id: payment.church_id },
    create: {
      church_id: payment.church_id,
      id,
      enabled: true,
      consent_at: new Date(consentAt),
      consent_version: quote.consentVersion,
      plan: payment.plan,
      cycle: payment.cycle,
      currency: payment.currency,
      amount: renewalAmount,
      pricing_revision: SUBSCRIPTION_PRICING_REVISION,
      billing_email: payment.billing_email!,
      token_ciphertext: encryptStored(
        'INTEGRATIONS_ENCRYPTION_KEY',
        key,
        card.token,
        `${payment.church_id}:${id}:billing-card:v1`,
      ),
      token_hash: createHash('sha256').update(`flutterwave:${card.token}`).digest('hex'),
      card_brand: card.brand,
      card_last4: card.last4,
      card_expiry: card.expiry,
      verified_at: now,
      token_expires_at: subscriptionEnd(now, 'annual'),
      next_charge_at: accessEnd,
      verification_reference: payment.reference,
      verification_amount: payment.amount,
      trial_started_at: quote.trial ? accessStart : null,
      trial_ends_at: quote.trial ? accessEnd : null,
      refund_state: quote.trial ? 'queued' : 'not_required',
    },
    update: {
      id,
      enabled: true,
      consent_at: new Date(consentAt),
      consent_version: quote.consentVersion,
      plan: payment.plan,
      cycle: payment.cycle,
      currency: payment.currency,
      amount: renewalAmount,
      pricing_revision: SUBSCRIPTION_PRICING_REVISION,
      billing_email: payment.billing_email!,
      token_ciphertext: encryptStored(
        'INTEGRATIONS_ENCRYPTION_KEY',
        key,
        card.token,
        `${payment.church_id}:${id}:billing-card:v1`,
      ),
      token_hash: createHash('sha256').update(`flutterwave:${card.token}`).digest('hex'),
      card_brand: card.brand,
      card_last4: card.last4,
      card_expiry: card.expiry,
      verified_at: now,
      token_expires_at: subscriptionEnd(now, 'annual'),
      next_charge_at: accessEnd,
      cancelled_at: null,
      state: 'active',
      attempt_reference: null,
      ...(existing?.trial_started_at
        ? {}
        : { verification_reference: payment.reference, verification_amount: payment.amount }),
      // Trial history is permanent, even when replacing a cancelled payment method.
      ...(quote.trial
        ? {
            trial_started_at: accessStart,
            trial_ends_at: accessEnd,
            refund_state: 'queued',
            refund_id: null,
          }
        : existing?.trial_started_at
          ? {}
          : { refund_state: 'not_required', refund_id: null }),
    },
  });
}
