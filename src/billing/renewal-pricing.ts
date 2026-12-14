import { Prisma, SubscriptionPlan, BillingCycle } from '@prisma/client';
import { SUBSCRIPTION_PLANS, SUBSCRIPTION_PRICING_REVISION } from './plans';

export const LEGACY_PRICING_REVISION = '2026-12-13';
const previousPrices = {
  essentials: { monthly: 10, annual: 108 },
  community: { monthly: 20, annual: 216 },
  network: { monthly: 40, annual: 432 },
};
/** Reduce the agreed local amount without re-fetching FX or increasing consented charges. */
export function reducedRenewalAmount(plan: SubscriptionPlan, cycle: BillingCycle, amount: number) {
  if (plan === 'enterprise') return amount;
  const adjusted = new Prisma.Decimal(amount)
    .mul(SUBSCRIPTION_PLANS[plan][cycle])
    .div(previousPrices[plan][cycle]);
  // Monthly prices halve exactly; ceil(ceil(old USD * FX) / 2) matches
  // the new catalog. Annual legacy FX rounding is ambiguous: favour the customer.
  const rounded = cycle === 'monthly' ? adjusted.ceil() : adjusted.floor();
  return Math.min(amount, Math.max(1, rounded.toNumber()));
}

/** Optimistic identity/version checks preserve concurrent cancellation, replacement and dispatch. */
export async function currentRenewalMandate(tx: Prisma.TransactionClient, churchId: string) {
  const mandate = await tx.billingMandate.findUnique({ where: { church_id: churchId } });
  if (
    !mandate ||
    mandate.pricing_revision !== LEGACY_PRICING_REVISION ||
    mandate.attempt_reference ||
    mandate.state === 'processing' ||
    mandate.plan === 'enterprise'
  )
    return mandate;
  const amount = reducedRenewalAmount(mandate.plan, mandate.cycle, mandate.amount);
  const result = await tx.billingMandate.updateMany({
    where: {
      church_id: churchId,
      id: mandate.id,
      pricing_revision: LEGACY_PRICING_REVISION,
      amount: mandate.amount,
      attempt_reference: null,
      state: mandate.state,
    },
    data: { amount, pricing_revision: SUBSCRIPTION_PRICING_REVISION, updated_at: new Date() },
  });
  return result.count === 1
    ? { ...mandate, amount, pricing_revision: SUBSCRIPTION_PRICING_REVISION }
    : tx.billingMandate.findUnique({ where: { church_id: churchId } });
}
