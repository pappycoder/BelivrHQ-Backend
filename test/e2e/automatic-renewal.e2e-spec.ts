import { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../src/prisma/prisma.service';
import { BillingService } from '../../src/billing/billing.service';
import { AutomaticRenewalService } from '../../src/billing/automatic-renewal.service';
import { RECURRING_CONSENT_VERSION } from '../../src/billing/recurring-policy';
import { PaymentVerifyResult } from '../../src/giving/services/payment-gateway.interface';
import { subscriptionEnd } from '../../src/billing/plans';

describe('Paid card setup, historical trial reconciliation and automatic renewals (local PostgreSQL)', () => {
  const prisma = new PrismaService();
  const config = new ConfigService({
    WEB_URL: 'http://localhost:3107',
    NODE_ENV: 'test',
    SUBSCRIPTION_AUTORENEW_ENABLED: 'true',
    FLUTTERWAVE_NOAUTH_APPROVED: 'true',
    INTEGRATIONS_ENCRYPTION_KEY: 'ab'.repeat(32),
  });
  const quotes = new Map<string, unknown>();
  const verified = new Map<string, PaymentVerifyResult>();
  let provider: {
    isConfigured: jest.Mock;
    initializeTransaction: jest.Mock;
    verifyTransaction: jest.Mock;
    refundVerification: jest.Mock;
    verificationRefundStatus: jest.Mock;
    chargeSavedCard: jest.Mock;
  };
  let billing: BillingService;
  let worker: AutomaticRenewalService;
  let id: string;
  let transaction = 100;
  let exchangeRate = 1;
  beforeEach(async () => {
    config.set('FLUTTERWAVE_SECRET_KEY', '');
    config.set('VERCEL_ENV', 'preview');
    id = randomUUID();
    exchangeRate = 1;
    await prisma.church.create({ data: { id, name: 'Grace Community Church' } });
    await prisma.platformSubscription.create({
      data: { church_id: id, plan: 'essentials', cycle: 'monthly' },
    });
    provider = {
      isConfigured: jest.fn(() => true),
      initializeTransaction: jest.fn(async (_email, _amount, ref) => ({
        authorizationUrl: 'https://checkout.flutterwave.com/test',
        reference: ref,
      })),
      verifyTransaction: jest.fn(async (ref) => verified.get(ref)),
      refundVerification: jest.fn(async () => ({ id: '900', state: 'pending' })),
      verificationRefundStatus: jest.fn(async () => ({
        status: 'completed-mpgs',
        amount: 1,
        tx_id: transaction,
      })),
      chargeSavedCard: jest.fn(async (input) => {
        verified.set(input.reference, {
          reference: input.reference,
          currency: input.currency,
          amount: input.amount,
          status: 'success',
          channel: 'card',
          customerEmail: input.email,
          paidAt: new Date().toISOString(),
          providerTransactionId: String(++transaction),
        });
        return {};
      }),
    };
    Object.assign(provider, { name: 'flutterwave' });
    const pricing = {
      exchange: jest.fn(async () => ({ rate: exchangeRate, updatedAt: null })),
      assertGatewayCurrency: jest.fn(),
      gatewayCurrencies: jest.fn(() => ['USD']),
      saveQuote: jest.fn(async (_church, payload) => {
        const key = 'BHQQUOTE_' + randomUUID().replaceAll('-', '');
        quotes.set(key, payload);
        return key;
      }),
      getQuote: jest.fn(async (_church, key) => quotes.get(key)),
    };
    billing = new BillingService(
      prisma,
      config,
      {} as never,
      provider as never,
      pricing as never,
      { enqueueSubscription: jest.fn(), dispatch: jest.fn() } as never,
    );
    worker = new AutomaticRenewalService(prisma, config, provider as never, billing);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });
  async function checkout(
    plan: 'essentials' | 'community' = 'essentials',
    cycle: 'monthly' | 'annual' = 'monthly',
    currency = 'USD',
  ) {
    const dto = {
      plan,
      cycle,
      currency,
      gateway: 'flutterwave' as const,
      autoRenew: true,
      recurringConsentVersion: RECURRING_CONSENT_VERSION,
    };
    const quote = await billing.quote(id, dto);
    const result = await billing.checkout(id, 'grace@example.test', {
      ...dto,
      quoteId: quote.quoteId,
      callbackOrigin: 'http://localhost:3107',
    });
    const payment = {
      reference: result.reference,
      currency,
      amount: quote.amount,
      status: 'success' as const,
      channel: 'card',
      customerEmail: 'grace@example.test',
      paidAt: new Date().toISOString(),
      providerTransactionId: String(++transaction),
      card: { token: 'flw-test-' + id, brand: 'VISA', last4: '4242', expiry: '12/30' },
    };
    verified.set(result.reference, payment);
    return { quote, result, payment };
  }
  // Historical provider checkouts were initialized before registration-only trials.
  // Seed that durable pending ledger explicitly; never request a new card trial.
  async function initializedLegacyTrial(cycle: 'monthly' | 'annual' = 'monthly', currency = 'USD') {
    const reference = 'BHQSUB_' + randomUUID().replaceAll('-', '');
    const quote = {
      ...(await billing.quote(id, {
        plan: 'essentials',
        cycle,
        currency,
        gateway: 'flutterwave',
        autoRenew: true,
      })),
      amount: exchangeRate,
      usdAmount: 1,
      renewBy: subscriptionEnd(new Date(), 'monthly').toISOString(),
    };
    quote.recurring = { ...quote.recurring!, trial: true };
    await prisma.subscriptionPayment.create({
      data: {
        church_id: id,
        reference,
        billing_email: 'grace@example.test',
        gateway: 'flutterwave',
        plan: 'essentials',
        cycle,
        currency,
        amount: quote.amount,
        intent: 'card_verification',
        base_plan: 'essentials',
        status: 'pending',
        checkout_url: 'https://checkout.flutterwave.com/test',
        pricing_snapshot: {
          ...quote,
          consentAt: new Date().toISOString(),
        } as unknown as Prisma.InputJsonValue,
      },
    });
    const result = await billing.checkout(id, 'grace@example.test', {
      plan: 'essentials',
      cycle,
      currency,
      gateway: 'flutterwave',
      autoRenew: true,
      quoteId: quote.quoteId,
      recurringConsentVersion: RECURRING_CONSENT_VERSION,
      callbackOrigin: 'http://localhost:3107',
    });
    expect(result.reference).toBe(reference);
    expect(provider.initializeTransaction).not.toHaveBeenCalled();
    const payment: PaymentVerifyResult = {
      reference,
      currency,
      amount: quote.amount,
      status: 'success',
      channel: 'card',
      customerEmail: 'grace@example.test',
      paidAt: new Date().toISOString(),
      providerTransactionId: String(++transaction),
      card: { token: 'flw-test-' + id, brand: 'VISA', last4: '4242', expiry: '12/30' },
    };
    verified.set(reference, payment);
    return { quote, result, payment };
  }
  it.each(['monthly', 'annual'] as const)(
    'charges paid Essentials %s at its full fee without a new trial',
    async (cycle) => {
      const { quote, result } = await checkout('essentials', cycle);
      expect(quote.amount).toBe(cycle === 'annual' ? 57 : 5);
      expect(quote.recurring?.trial).toBe(false);
      await billing.verify(id, result.reference);
      expect(provider.refundVerification).not.toHaveBeenCalled();
      const status = await billing.status(id);
      expect(status.active).toBe(true);
      expect(status.renewal?.trialEndsAt).toBeFalsy();
    },
  );
  async function makeDue(ageMs = 1000) {
    const due = new Date(Date.now() - ageMs);
    const current = await prisma.platformSubscription.findUniqueOrThrow({
      where: { church_id: id },
    });
    const grants = (current.access_grants as unknown as { grants: { end: string }[] }).grants;
    await prisma.platformSubscription.update({
      where: { church_id: id },
      data: {
        paid_until: due,
        access_grants: { grants: grants.map((g) => ({ ...g, end: due.toISOString() })) },
      },
    });
    await prisma.billingMandate.update({ where: { church_id: id }, data: { next_charge_at: due } });
    return due;
  }
  it('accepts a sandbox customer alias while retaining the registered email and refund idempotency', async () => {
    config.set('FLUTTERWAVE_SECRET_KEY', 'FLWSECK_TEST-fixture');
    const { result, payment } = await initializedLegacyTrial();
    verified.set(result.reference, {
      ...payment,
      customerEmail: 'ravesb_0123456789abcdef0123_merchant@example.test',
    });
    await billing.verify(id, result.reference);
    await billing.verify(id, result.reference);
    const mandate = await prisma.billingMandate.findUniqueOrThrow({ where: { church_id: id } });
    expect(mandate.billing_email).toBe('grace@example.test');
    expect((await billing.status(id)).active).toBe(true);
    expect(provider.refundVerification).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['FLWSECK-live-fixture', 'preview', 'ravesb_0123456789abcdef0123_merchant@example.test'],
    ['FLWSECK_TEST-fixture', 'production', 'ravesb_0123456789abcdef0123_merchant@example.test'],
    ['FLWSECK_TEST-fixture', 'preview', 'unrelated@example.test'],
  ])('keeps mismatches under review for %s / %s / %s', async (key, environment, email) => {
    config.set('FLUTTERWAVE_SECRET_KEY', key);
    config.set('VERCEL_ENV', environment);
    const { result, payment } = await initializedLegacyTrial();
    verified.set(result.reference, { ...payment, customerEmail: email });
    await expect(billing.verify(id, result.reference)).rejects.toThrow(
      'verification requires review',
    );
    expect((await billing.status(id)).active).toBe(false);
    expect(await prisma.billingMandate.findUnique({ where: { church_id: id } })).toBeNull();
    const saved = await prisma.subscriptionPayment.findUniqueOrThrow({
      where: { reference: result.reference },
    });
    expect(saved.application_status).toBe('review');
  });
  it.each(['reference', 'amount', 'currency', 'card'] as const)(
    'sandbox email allowance preserves the %s check',
    async (field) => {
      config.set('FLUTTERWAVE_SECRET_KEY', 'FLWSECK_TEST-fixture');
      const { result, payment } = await initializedLegacyTrial();
      verified.set(result.reference, {
        ...payment,
        customerEmail: 'ravesb_0123456789abcdef0123_merchant@example.test',
        ...{
          reference: { reference: 'wrong-reference' },
          amount: { amount: payment.amount + 1 },
          currency: { currency: 'NGN' },
          card: { card: undefined },
        }[field],
      });
      await expect(billing.verify(id, result.reference)).rejects.toThrow();
      expect((await billing.status(id)).active).toBe(false);
      expect(await prisma.billingMandate.findUnique({ where: { church_id: id } })).toBeNull();
    },
  );
  it.each(['monthly', 'annual'] as const)(
    'reconciles an already-initialized legacy %s Essentials trial and refunds only its verification charge',
    async (cycle) => {
      const { quote, result } = await initializedLegacyTrial(cycle);
      expect(quote.amount).toBe(1);
      expect(quote.recurring?.renewalAmount).toBe(cycle === 'annual' ? 57 : 5);
      await billing.verify(id, result.reference);
      const mandate = await prisma.billingMandate.findUniqueOrThrow({ where: { church_id: id } });
      expect(mandate.trial_ends_at).toEqual(subscriptionEnd(mandate.trial_started_at!, 'monthly'));
      expect(mandate.next_charge_at).toEqual(mandate.trial_ends_at);
      expect(mandate.token_ciphertext).not.toContain('flw-test-');
      expect(provider.refundVerification).toHaveBeenCalledWith(String(transaction), 1);
      await billing.verify(id, result.reference);
      expect(provider.refundVerification).toHaveBeenCalledTimes(1);
      expect((await billing.status(id)).active).toBe(true);
      expect(JSON.stringify(await billing.status(id))).not.toContain('token_ciphertext');
      expect(JSON.stringify(await billing.status(id))).not.toContain('flw-test-');
      const status = await billing.status(id);
      expect(status.renewal?.refundState).toBe('completed');
    },
  );
  it('charges a paid plan normally, without a free month or verification refund', async () => {
    const { quote, result } = await checkout('community');
    expect(quote.amount).toBe(10);
    expect(quote.recurring?.trial).toBe(false);
    await billing.verify(id, result.reference);
    expect(provider.refundVerification).not.toHaveBeenCalled();
    expect((await billing.status(id)).renewal?.amount).toBe(10);
  });
  it('requires explicit recurring consent before creating any provider checkout', async () => {
    const dto = {
      plan: 'essentials' as const,
      cycle: 'monthly' as const,
      currency: 'USD',
      gateway: 'flutterwave' as const,
      autoRenew: true,
    };
    await expect(billing.checkout(id, 'grace@example.test', dto)).rejects.toThrow('authorize');
    expect(provider.initializeTransaction).not.toHaveBeenCalled();
  });
  it('does not activate a workspace for a successful payment with an unverified card', async () => {
    const { result, payment } = await initializedLegacyTrial();
    verified.set(result.reference, { ...payment, card: undefined });
    await expect(billing.verify(id, result.reference)).rejects.toThrow(
      'verification requires review',
    );
    expect((await billing.status(id)).active).toBe(false);
    expect(provider.refundVerification).toHaveBeenCalledTimes(1);
    await billing.verify(id, result.reference);
    const received = await prisma.subscriptionPayment.findUniqueOrThrow({
      where: { reference: result.reference },
    });
    expect((received.lifecycle as { verificationRefund: string }).verificationRefund).toBe(
      'completed',
    );
    expect(provider.refundVerification).toHaveBeenCalledTimes(1);
  });
  it('keeps the trial and shows a recoverable refund state after an uncertain refund response', async () => {
    const { result } = await initializedLegacyTrial();
    provider.refundVerification.mockRejectedValueOnce(new Error('timeout'));
    await billing.verify(id, result.reference);
    await billing.verify(id, result.reference);
    expect((await billing.status(id)).active).toBe(true);
    expect((await billing.status(id)).renewal?.refundState).toBe('review');
    expect(provider.refundVerification).toHaveBeenCalledTimes(1);
  });
  it('cancels future renewals without shortening trial access, including repeated cancellation', async () => {
    const { result } = await initializedLegacyTrial();
    await billing.verify(id, result.reference);
    const before = (await billing.status(id)).subscription?.paid_until;
    await billing.cancelAutomaticRenewal(id);
    await billing.cancelAutomaticRenewal(id);
    await prisma.billingMandate.update({
      where: { church_id: id },
      data: { next_charge_at: new Date(Date.now() - 1000) },
    });
    await worker.charge(id);
    expect(provider.chargeSavedCard).not.toHaveBeenCalled();
    expect((await billing.status(id)).subscription?.paid_until).toEqual(before);
  });
  it.each(['monthly', 'annual'] as const)(
    'charges the first %s renewal once, after the free month, and grants the selected paid period',
    async (cycle) => {
      const { result } = await initializedLegacyTrial(cycle);
      await billing.verify(id, result.reference);
      const due = await makeDue();
      await Promise.all([worker.charge(id), worker.charge(id)]);
      expect(provider.chargeSavedCard).toHaveBeenCalledTimes(1);
      expect(provider.chargeSavedCard.mock.calls[0][0].amount).toBe(cycle === 'annual' ? 57 : 5);
      const status = await billing.status(id);
      expect(status.subscription?.paid_until).toEqual(subscriptionEnd(due, cycle));
    },
  );
  it('does not repeat a timed-out renewal request or grant paid access from its unverified response', async () => {
    const { result } = await initializedLegacyTrial();
    await billing.verify(id, result.reference);
    await makeDue();
    provider.chargeSavedCard.mockRejectedValueOnce(new Error('provider timeout'));
    provider.verifyTransaction.mockImplementation(async (ref) => {
      if (verified.has(ref)) return verified.get(ref);
      throw new Error('not confirmed');
    });
    await expect(worker.charge(id)).rejects.toThrow('not confirmed');
    await worker.charge(id);
    expect(provider.chargeSavedCard).toHaveBeenCalledTimes(1);
    expect((await billing.status(id)).renewal?.state).toBe('payment_review');
  });
  it('does not charge an expired token', async () => {
    const { result } = await initializedLegacyTrial();
    await billing.verify(id, result.reference);
    await makeDue();
    await prisma.billingMandate.update({
      where: { church_id: id },
      data: { token_expires_at: new Date(Date.now() - 1000) },
    });
    await worker.charge(id);
    expect(provider.chargeSavedCard).not.toHaveBeenCalled();
    expect((await billing.status(id)).renewal?.state).toBe('card_update_required');
  });
  it('preserves cancellation when an already dispatched payment settles afterwards', async () => {
    const { result } = await initializedLegacyTrial();
    await billing.verify(id, result.reference);
    await makeDue();
    const charge = provider.chargeSavedCard.getMockImplementation()!;
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    provider.chargeSavedCard.mockImplementation(async (input) => {
      entered();
      await gate;
      return charge(input);
    });
    const running = worker.charge(id);
    await started;
    const cancelled = billing.cancelAutomaticRenewal(id);
    release();
    await Promise.all([running, cancelled]);
    await worker.charge(id);
    expect(provider.chargeSavedCard).toHaveBeenCalledTimes(1);
    const status = await billing.status(id);
    expect(status.renewal?.enabled).toBe(false);
    expect(status.renewal?.state).toBe('cancelled');
    expect(status.active).toBe(true);
  });
  it('retains pending verification and never dispatches a second uncertain charge', async () => {
    const { result } = await initializedLegacyTrial();
    await billing.verify(id, result.reference);
    await makeDue();
    provider.chargeSavedCard.mockImplementation(async (input) => {
      verified.set(input.reference, {
        reference: input.reference,
        currency: input.currency,
        amount: input.amount,
        status: 'pending',
        channel: 'card',
        customerEmail: input.email,
        paidAt: new Date().toISOString(),
      });
    });
    await worker.charge(id);
    await worker.charge(id);
    expect(provider.chargeSavedCard).toHaveBeenCalledTimes(1);
    expect((await billing.status(id)).renewal?.enabled).toBe(true);
    expect((await billing.status(id)).renewal?.state).toBe('processing');
  });
  it('requires review instead of silently catching up an old billing period', async () => {
    const { result } = await initializedLegacyTrial();
    await billing.verify(id, result.reference);
    await makeDue();
    await prisma.billingMandate.update({
      where: { church_id: id },
      data: { next_charge_at: new Date(Date.now() - 72 * 3600000) },
    });
    await worker.charge(id);
    expect(provider.chargeSavedCard).not.toHaveBeenCalled();
    expect((await billing.status(id)).renewal?.state).toBe('review');
  });
  it('does not treat a free trial as paid credit or offer the trial again after cancellation', async () => {
    const { result } = await initializedLegacyTrial();
    await billing.verify(id, result.reference);
    await billing.cancelAutomaticRenewal(id);
    const upgrade = await billing.quote(id, {
      plan: 'community',
      cycle: 'monthly',
      currency: 'USD',
      gateway: 'flutterwave',
    });
    expect(upgrade.intent).toBe('trial_upgrade');
    expect(upgrade.amount).toBe(10);
    expect((await billing.status(id)).trialEligible).toBe(false);
  });
  it('reconciles a historical NGN verification and refunds its exact frozen amount', async () => {
    exchangeRate = 1500;
    const { quote, result } = await initializedLegacyTrial('monthly', 'NGN');
    expect(quote.amount).toBe(1500);
    expect(quote.recurring?.renewalAmount).toBe(7500);
    await billing.verify(id, result.reference);
    expect(provider.refundVerification).toHaveBeenCalledWith(String(transaction), 1500);
    const status = await billing.status(id);
    expect(status.renewal?.verificationCurrency).toBe('NGN');
    expect(status.renewal?.verificationAmount).toBe(1500);
  });
  it('allows verified-card activation while unattended charges await merchant approval', async () => {
    config.set('SUBSCRIPTION_AUTORENEW_ENABLED', 'false');
    config.set('FLUTTERWAVE_NOAUTH_APPROVED', 'false');
    try {
      const { result } = await initializedLegacyTrial();
      await billing.verify(id, result.reference);
      const status = await billing.status(id);
      expect(status.active).toBe(true);
      expect(status.automaticRenewalAvailable).toBe(true);
      expect(status.automaticChargingEnabled).toBe(false);
      await makeDue();
      await worker.charge(id);
      expect(provider.chargeSavedCard).not.toHaveBeenCalled();
    } finally {
      config.set('SUBSCRIPTION_AUTORENEW_ENABLED', 'true');
      config.set('FLUTTERWAVE_NOAUTH_APPROVED', 'true');
    }
  });
  it('allows a daily scheduler to verify a renewal 25 hours after its due time', async () => {
    const { result } = await initializedLegacyTrial();
    await billing.verify(id, result.reference);
    const due = await makeDue(25 * 3600000);
    await worker.charge(id);
    expect(provider.chargeSavedCard).toHaveBeenCalledTimes(1);
    expect((await billing.status(id)).subscription?.paid_until).toEqual(
      subscriptionEnd(due, 'monthly'),
    );
  });
  it.each(['monthly', 'annual'] as const)(
    'reduces legacy %s renewal once without rewriting verified payments',
    async (cycle) => {
      const { result } = await initializedLegacyTrial(cycle);
      await billing.verify(id, result.reference);
      await prisma.billingMandate.update({
        where: { church_id: id },
        data: {
          amount: cycle === 'annual' ? 108 : 10,
          pricing_revision: '2026-12-13',
        },
      });
      const amount = cycle === 'annual' ? 57 : 5;
      expect((await billing.status(id)).renewal?.amount).toBe(amount);
      expect((await billing.status(id)).renewal?.amount).toBe(amount);
      expect(
        (
          await prisma.subscriptionPayment.findUniqueOrThrow({
            where: { reference: result.reference },
          })
        ).amount,
      ).toBe(1);
      expect(
        (await prisma.billingMandate.findUniqueOrThrow({ where: { church_id: id } }))
          .pricing_revision,
      ).toBe('2026-12-14');
    },
  );
  it('reduces a legacy mandate before dispatch even when the administrator has not viewed billing', async () => {
    const { result } = await initializedLegacyTrial();
    await billing.verify(id, result.reference);
    await prisma.billingMandate.update({
      where: { church_id: id },
      data: { amount: 10, pricing_revision: '2026-12-13' },
    });
    await makeDue();
    await worker.charge(id);
    expect(provider.chargeSavedCard).toHaveBeenCalledWith(expect.objectContaining({ amount: 5 }));
  });
  it('does not reprice an already-processing payment or reactivate cancellation', async () => {
    const { result } = await initializedLegacyTrial();
    await billing.verify(id, result.reference);
    await prisma.billingMandate.update({
      where: { church_id: id },
      data: {
        amount: 10,
        pricing_revision: '2026-12-13',
        state: 'processing',
        attempt_reference: 'existing-attempt',
      },
    });
    expect((await billing.status(id)).renewal?.amount).toBe(10);
    await prisma.billingMandate.update({
      where: { church_id: id },
      data: { state: 'cancelled', enabled: false, attempt_reference: null },
    });
    const renewal = (await billing.status(id)).renewal;
    expect(renewal).toMatchObject({ amount: 5, enabled: false, state: 'cancelled' });
    await worker.charge(id);
    expect(provider.chargeSavedCard).not.toHaveBeenCalled();
  });
});
