import { SUBSCRIPTION_PRICING_REVISION } from './plans';
import { currentRenewalMandate } from './renewal-pricing';
import { verificationRefundState } from '../giving/services/verification-refund-state';
import {
  enrollVerifiedCard,
  verifiedCardEmailMatches,
  RECURRING_CONSENT_VERSION,
  requireVerifiedCardSetup,
  cardSetupReady,
  recurringReady,
  RecurringQuote,
} from './recurring-policy';
import { subscriptionCallback } from './subscription-callback';
import {
  adjustmentFingerprint,
  applyAdjustment,
  record,
} from '../giving/services/payment-lifecycle';
import {
  accessGrants,
  appendAccessGrant,
  resolvePaymentAccess,
  projectSubscription,
} from './payment-access';
import type { PaymentAdjustment } from '../giving/services/payment-lifecycle';
import { CompanyEmailService } from '../company-email/company-email.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { PaystackService } from '../giving/services/paystack.service';
import { FlutterwaveService } from '../giving/services/flutterwave.service';
import { PaymentVerificationPendingException } from '../giving/services/payment-verification-pending.exception';
import {
  PaymentGatewayProvider,
  type PaymentVerifyResult,
} from '../giving/services/payment-gateway.interface';
import { CheckoutDto } from './billing.dto';
import { trustedFlutterwaveCheckout } from './checkout-url';
import {
  SUBSCRIPTION_PLANS,
  subscriptionEnd,
  BillingCycle,
  PLAN_RANK,
  PLAN_CAPACITIES,
} from './plans';
import { churchEntitlements } from './entitlements';
import { Prisma, SubscriptionPlan } from '@prisma/client';
import {
  SubscriptionPricingService,
  convertedPrice,
  LockedQuote,
} from './subscription-pricing.service';

@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly paystack: PaystackService,
    private readonly flutterwave: FlutterwaveService,
    private readonly pricing: SubscriptionPricingService,
    private readonly companyEmails: CompanyEmailService,
  ) {}

  private gateway(name: string): PaymentGatewayProvider {
    const gateway =
      name === 'paystack' ? this.paystack : name === 'flutterwave' ? this.flutterwave : null;
    if (!gateway?.isConfigured())
      throw new ServiceUnavailableException(
        'Subscription checkout is unavailable for this gateway. Please choose another or contact BelivrHQ.',
      );
    return gateway;
  }

  pricingCatalog(currency: string) {
    return this.pricing.catalog(currency);
  }

  async status(churchId: string) {
    const subscription = await this.prisma.platformSubscription.findUnique({
      where: { church_id: churchId },
    });
    const latestPayment = await this.prisma.subscriptionPayment.findFirst({
      where: { church_id: churchId, status: 'pending', checkout_closed_at: null },
      orderBy: { created_at: 'desc' },
      select: {
        reference: true,
        gateway: true,
        plan: true,
        cycle: true,
        amount: true,
        currency: true,
        checkout_url: true,
        pricing_snapshot: true,
        created_at: true,
      },
    });
    const entitlement = await churchEntitlements(this.prisma, churchId);
    const [members, staff, locations, pendingInvitations, payments] = await Promise.all([
      this.prisma.member.count({ where: { church_id: churchId } }),
      this.prisma.profile.count({
        where: {
          church_id: churchId,
          NOT: { role: { isEmpty: true } },
        },
      }),
      this.prisma.branch.count({ where: { church_id: churchId } }),
      this.prisma.staffInvitationReservation.count({
        where: { church_id: churchId, expires_at: { gt: new Date() } },
      }),
      this.prisma.subscriptionPayment.findMany({
        where: { church_id: churchId },
        orderBy: { created_at: 'desc' },
        take: 50,
        select: {
          reference: true,
          plan: true,
          cycle: true,
          amount: true,
          currency: true,
          pricing_snapshot: true,
          lifecycle: true,
          checkout_closed_at: true,
          checkout_close_reason: true,
          status: true,
          intent: true,
          application_status: true,
          created_at: true,
          verified_at: true,
        },
      }),
    ]);
    return {
      renewal: await this.renewalStatus(churchId),
      trialEligible:
        !subscription?.paid_until &&
        !(await this.prisma.subscriptionPayment.findFirst({
          where: { church_id: churchId, status: 'success' },
        })) &&
        !(await this.prisma.billingMandate.findUnique({ where: { church_id: churchId } })),
      automaticRenewalAvailable: this.flutterwave.isConfigured() && cardSetupReady(this.config),
      automaticChargingEnabled: recurringReady(this.config),
      baseCurrency: 'USD',
      gatewayCurrencies: {
        flutterwave: this.pricing.gatewayCurrencies('flutterwave'),
      },
      catalog: Object.entries(SUBSCRIPTION_PLANS).map(([id, pricing]) => ({
        id,
        ...pricing,
        limits: PLAN_CAPACITIES[id as keyof typeof PLAN_CAPACITIES],
      })),
      limits: entitlement.limits,
      features: entitlement.features,
      usage: { members, staff: staff + pendingInvitations, locations, pendingInvitations },
      payments: payments.map((payment) => ({
        ...payment,
        unappliedReview:
          payment.status === 'success' &&
          !!payment.verified_at &&
          payment.application_status === 'review' &&
          !accessGrants(subscription?.access_grants).some(
            (grant) => grant.reference === payment.reference,
          ) &&
          !['review', 'revoked'].includes(String(record(payment.lifecycle).access)),
      })),
      subscription: entitlement.subscription,
      accessReview: resolvePaymentAccess(subscription?.access_grants).held,
      active: entitlement.active,
      gateways: [this.flutterwave].filter((g) => g.isConfigured()).map((g) => g.name),
      latestPayment: latestPayment
        ? {
            reference: latestPayment.reference,
            gateway: latestPayment.gateway,
            plan: latestPayment.plan,
            cycle: latestPayment.cycle,
            amount: latestPayment.amount,
            recurring: !!record(latestPayment.pricing_snapshot).recurring,
            currency: latestPayment.currency,
          }
        : null,
    };
  }

  async renewalStatus(churchId: string) {
    const mandate = await currentRenewalMandate(this.prisma, churchId);
    return mandate
      ? {
          enabled: mandate.enabled,
          state: mandate.state,
          nextChargeAt: mandate.next_charge_at,
          amount: mandate.amount,
          currency: mandate.currency,
          card: {
            brand: mandate.card_brand,
            last4: mandate.card_last4,
            expiry: mandate.card_expiry,
          },
          trialStartedAt: mandate.trial_started_at,
          trialEndsAt: mandate.trial_ends_at,
          refundState: mandate.refund_state,
          verificationAmount: mandate.verification_amount,
          verificationCurrency:
            (
              await this.prisma.subscriptionPayment.findUnique({
                where: { reference: mandate.verification_reference },
                select: { currency: true },
              })
            )?.currency || mandate.currency,
          cancelledAt: mandate.cancelled_at,
          inFlight: !!mandate.attempt_reference,
        }
      : null;
  }
  async cancelAutomaticRenewal(churchId: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM churches WHERE id=${churchId} FOR UPDATE`;
      await tx.billingMandate.updateMany({
        where: { church_id: churchId, enabled: true },
        data: {
          enabled: false,
          cancelled_at: new Date(),
          state: 'cancelled',
          updated_at: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          church_id: churchId,
          entity: 'billing_mandate',
          entity_id: churchId,
          action: 'UPDATE',
          new_values: { automaticRenewal: false },
        },
      });
    });
    return this.status(churchId);
  }
  private async refundRejectedVerification(reference: string) {
    const payment = await this.prisma.subscriptionPayment.findUniqueOrThrow({
      where: { reference },
    });
    if (!payment.provider_transaction_id) return;
    const lifecycle = record(payment.lifecycle);
    if (typeof lifecycle.refundId === 'string') {
      if (lifecycle.verificationRefund === 'completed') return;
      const refund = await this.flutterwave.verificationRefundStatus(lifecycle.refundId);
      const matches =
        Number(refund.amount) === payment.amount &&
        String(refund.tx_id) === payment.provider_transaction_id &&
        (!refund.currency || refund.currency === payment.currency);
      await this.prisma.subscriptionPayment.update({
        where: { reference },
        data: {
          lifecycle: {
            ...lifecycle,
            verificationRefund: matches ? verificationRefundState(refund.status) : 'review',
          } as Prisma.InputJsonValue,
        },
      });
      return;
    }
    const claimed = await this.prisma.subscriptionPayment.updateMany({
      where: { reference, lifecycle: { equals: Prisma.DbNull } },
      data: { lifecycle: { verificationRefund: 'requesting' } },
    });
    if (!claimed.count) return;
    try {
      const refund = await this.flutterwave.refundVerification(
        payment.provider_transaction_id,
        payment.amount,
      );
      await this.prisma.subscriptionPayment.update({
        where: { reference },
        data: { lifecycle: { verificationRefund: refund.state, refundId: refund.id } },
      });
    } catch {
      await this.prisma.subscriptionPayment.update({
        where: { reference },
        data: { lifecycle: { verificationRefund: 'review' } },
      });
    }
  }
  async refundTrialVerification(churchId: string) {
    const mandate = await this.prisma.billingMandate.findUnique({ where: { church_id: churchId } });
    if (!mandate?.trial_started_at || mandate.refund_state === 'completed') return;
    const payment = await this.prisma.subscriptionPayment.findUnique({
      where: { reference: mandate.verification_reference },
    });
    if (!payment?.provider_transaction_id) return;
    if (mandate.refund_id) {
      const refund = await this.flutterwave.verificationRefundStatus(mandate.refund_id);
      const matches =
        Number(refund.amount) === mandate.verification_amount &&
        String(refund.tx_id) === payment.provider_transaction_id &&
        (!refund.currency || refund.currency === payment.currency);
      await this.prisma.billingMandate.update({
        where: { church_id: churchId },
        data: { refund_state: matches ? verificationRefundState(refund.status) : 'review' },
      });
      return;
    }
    const claim = await this.prisma.billingMandate.updateMany({
      where: { church_id: churchId, refund_state: 'queued' },
      data: { refund_state: 'requesting' },
    });
    if (!claim.count) return; // An uncertain refund is reconciled, never blindly requested twice.
    try {
      const refund = await this.flutterwave.refundVerification(
        payment.provider_transaction_id,
        mandate.verification_amount,
      );
      await this.prisma.billingMandate.update({
        where: { church_id: churchId },
        data: { refund_id: refund.id, refund_state: refund.state },
      });
    } catch {
      await this.prisma.billingMandate.update({
        where: { church_id: churchId },
        data: { refund_state: 'review' },
      });
    }
  }

  private calculateQuote(
    current: {
      plan: SubscriptionPlan;
      cycle: BillingCycle;
      paid_until: Date | null;
      period_started_at?: Date | null;
      scheduled_plan?: SubscriptionPlan | null;
      access_grants?: Prisma.JsonValue;
    },
    plan: Exclude<SubscriptionPlan, 'enterprise'>,
    cycle: BillingCycle,
  ) {
    const now = new Date();
    const active = !!(current.paid_until && current.paid_until > now);
    if (
      !active &&
      accessGrants(current.access_grants).some(
        (grant) =>
          (grant.state === 'review' &&
            Date.parse(grant.start) <= +now &&
            Date.parse(grant.end) > +now) ||
          (grant.state === 'clear' && Date.parse(grant.start) > +now),
      )
    )
      throw new ConflictException(
        'Your paid periods require BelivrHQ review before another checkout. Contact support to avoid overlapping payments.',
      );
    const price = SUBSCRIPTION_PLANS[plan][cycle];
    if (!active)
      return {
        intent: 'renewal',
        amount: price,
        effectiveAt: now,
        renewBy: subscriptionEnd(now, cycle),
        credit: 0,
      };
    const trial = accessGrants(current.access_grants).some(
      (g) => g.reference.startsWith('trial/') && g.state === 'clear' && Date.parse(g.end) > +now,
    );
    if (trial && plan !== 'essentials')
      return {
        intent: 'trial_upgrade',
        amount: price,
        effectiveAt: now,
        renewBy: subscriptionEnd(now, cycle),
        credit: 0,
      };
    if (current.plan === plan)
      throw new ConflictException(
        'Your subscription is already active. Renew after the current period ends.',
      );

    if (current.plan === 'enterprise' || PLAN_RANK[plan] <= PLAN_RANK[current.plan])
      throw new ConflictException('Schedule a downgrade for your next renewal.');
    if (cycle !== current.cycle)
      throw new ConflictException('Keep your current billing period for an immediate upgrade.');
    const start = current.period_started_at
      ? new Date(current.period_started_at)
      : new Date(current.paid_until!);
    if (!current.period_started_at) {
      const day = start.getUTCDate();
      start.setUTCDate(1);
      start.setUTCMonth(start.getUTCMonth() - (cycle === 'annual' ? 12 : 1));
      start.setUTCDate(
        Math.min(
          day,
          new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate(),
        ),
      );
    }
    const fraction = Math.max(
      0,
      Math.min(
        1,
        (current.paid_until!.getTime() - now.getTime()) /
          (current.paid_until!.getTime() - start.getTime()),
      ),
    );
    const amount = Math.max(0.000001, (price - SUBSCRIPTION_PLANS[current.plan][cycle]) * fraction);
    return {
      intent: 'upgrade',
      amount,
      effectiveAt: now,
      renewBy: current.paid_until!,
      credit: Math.floor(SUBSCRIPTION_PLANS[current.plan][cycle] * fraction),
    };
  }
  async quote(churchId: string, dto: CheckoutDto) {
    this.assertSubscriptionGateway(dto.gateway);
    const current = projectSubscription(
      await this.prisma.platformSubscription.findUniqueOrThrow({
        where: { church_id: churchId },
      }),
    );
    const currency = dto.currency || 'USD';
    this.pricing.assertGatewayCurrency(dto.gateway, currency);
    const calculated = this.calculateQuote(current, dto.plan, dto.cycle);
    const exchange = await this.pricing.exchange(currency);
    let recurring: RecurringQuote | undefined;
    if (dto.autoRenew) {
      requireVerifiedCardSetup(this.config);
      const used = await this.prisma.subscriptionPayment.findFirst({
        where: { church_id: churchId, status: 'success' },
      });
      const mandate = await this.prisma.billingMandate.findUnique({
        where: { church_id: churchId },
      });
      const trial = dto.plan === 'essentials' && !current.paid_until && !used && !mandate;
      recurring = {
        pricingRevision: SUBSCRIPTION_PRICING_REVISION,
        enabled: true,
        trial,
        renewalAmount: convertedPrice(SUBSCRIPTION_PLANS[dto.plan][dto.cycle], exchange.rate),
        verificationAmount: convertedPrice(1, exchange.rate),
        consentVersion: RECURRING_CONSENT_VERSION,
      };
    }
    const payload: LockedQuote = {
      plan: dto.plan,
      cycle: dto.cycle,
      gateway: dto.gateway,
      currency,
      intent: calculated.intent,
      amount: recurring?.trial
        ? recurring.verificationAmount
        : convertedPrice(calculated.amount, exchange.rate),
      ...(recurring ? { recurring } : {}),
      usdAmount: recurring?.trial ? 1 : calculated.amount,
      exchangeRate: exchange.rate,
      rateUpdatedAt: exchange.updatedAt,
      effectiveAt: calculated.effectiveAt.toISOString(),
      renewBy: (recurring?.trial
        ? subscriptionEnd(new Date(), 'monthly')
        : calculated.renewBy
      ).toISOString(),
      credit: calculated.credit,
      expiresAt: new Date(Date.now() + 900000).toISOString(),
      base: {
        plan: current.plan,
        cycle: current.cycle,
        paidUntil: current.paid_until?.toISOString() ?? null,
        periodStartedAt: current.period_started_at?.toISOString() ?? null,
      },
    };
    const quoteId = await this.pricing.saveQuote(churchId, payload);
    return { ...payload, quoteId };
  }
  async schedule(
    churchId: string,
    plan: Exclude<SubscriptionPlan, 'enterprise'> | null,
    cycle?: BillingCycle,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM churches WHERE id=${churchId} FOR UPDATE`;
      if ((await tx.billingMandate.findUnique({ where: { church_id: churchId } }))?.enabled)
        throw new ConflictException('Turn off automatic renewal before changing your plan.');
      const current = projectSubscription(
        await tx.platformSubscription.findUniqueOrThrow({
          where: { church_id: churchId },
        }),
      );
      if (
        await tx.subscriptionPayment.findFirst({
          where: { church_id: churchId, status: 'pending', checkout_closed_at: null },
        })
      )
        throw new ConflictException('Complete your pending checkout first.');
      if (
        plan &&
        (PLAN_RANK[plan] > PLAN_RANK[current.plan] ||
          !current.paid_until ||
          current.paid_until <= new Date())
      )
        throw new BadRequestException('Choose a downgrade for an active subscription.');
      await tx.platformSubscription.update({
        where: { church_id: churchId },
        data: { scheduled_plan: plan, scheduled_cycle: plan ? (cycle ?? current.cycle) : null },
      });
    });
    return this.status(churchId);
  }

  async checkout(churchId: string, email: string, dto: CheckoutDto) {
    if (dto.autoRenew) {
      requireVerifiedCardSetup(this.config);
      if (dto.recurringConsentVersion !== RECURRING_CONSENT_VERSION)
        throw new BadRequestException('Please authorize the displayed automatic-renewal terms.');
    }
    this.assertSubscriptionGateway(dto.gateway);
    const gateway = this.gateway(dto.gateway);
    const callback = subscriptionCallback(
      this.config.getOrThrow<string>('WEB_URL'),
      dto.callbackOrigin,
      this.config.get<string>('NODE_ENV', 'production'),
    );
    // Lock only our local ledger; provider I/O runs outside the transaction.
    const attempt = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM churches WHERE id = ${churchId} FOR UPDATE`;
      if ((await tx.billingMandate.findUnique({ where: { church_id: churchId } }))?.enabled)
        throw new ConflictException('Turn off automatic renewal before starting another checkout.');
      const subscription = projectSubscription(
        await tx.platformSubscription.upsert({
          where: { church_id: churchId },
          create: { church_id: churchId, plan: dto.plan, cycle: dto.cycle },
          update: {},
        }),
      );

      await tx.subscriptionPayment.updateMany({
        where: {
          church_id: churchId,
          status: 'pending',
          checkout_closed_at: null,
          created_at: { lt: new Date(Date.now() - 24 * 3600000) },
        },
        data: {
          checkout_closed_at: new Date(),
          checkout_close_reason: 'expired',
          checkout_url: null,
        },
      });
      const pending = await tx.subscriptionPayment.findFirst({
        where: { church_id: churchId, status: 'pending', checkout_closed_at: null },
      });
      if (pending) {
        if (
          pending.plan !== dto.plan ||
          pending.cycle !== dto.cycle ||
          pending.gateway !== dto.gateway ||
          (dto.currency !== undefined && pending.currency !== dto.currency)
        )
          throw new ConflictException(
            'Complete the existing pending checkout before selecting another plan.',
          );
        const snapshot = pending.pricing_snapshot as { quoteId?: string } | null;
        if (dto.quoteId && snapshot?.quoteId !== dto.quoteId)
          throw new ConflictException(
            'Another checkout is pending. Refresh Plan & Billing to review its amount before resuming.',
          );
        if (dto.autoRenew && !record(pending.pricing_snapshot).recurring)
          throw new ConflictException(
            'Close the previous one-time checkout and review the new card-verification terms.',
          );
        if (pending.checkout_url) return pending;
        throw new ConflictException('A checkout is being prepared. Please retry shortly.');
      }
      const quote = await this.pricing.getQuote(churchId, dto.quoteId);
      const currency = dto.currency || 'USD';
      this.pricing.assertGatewayCurrency(dto.gateway, currency);
      if (
        quote.plan !== dto.plan ||
        quote.cycle !== dto.cycle ||
        quote.gateway !== dto.gateway ||
        quote.currency !== currency
      )
        throw new BadRequestException(
          'This quote belongs to a different plan, currency or gateway. Review a fresh quote.',
        );
      if (
        quote.base.plan !== subscription.plan ||
        quote.base.cycle !== subscription.cycle ||
        quote.base.paidUntil !== (subscription.paid_until?.toISOString() ?? null) ||
        quote.base.periodStartedAt !== (subscription.period_started_at?.toISOString() ?? null)
      )
        throw new ConflictException('Your subscription changed. Review a fresh payment quote.');
      if (!!quote.recurring !== !!dto.autoRenew)
        throw new BadRequestException('Review a fresh automatic-renewal quote.');
      if (
        quote.recurring?.trial &&
        (subscription.paid_until ||
          (await tx.billingMandate.findUnique({ where: { church_id: churchId } })) ||
          (await tx.subscriptionPayment.findFirst({
            where: { church_id: churchId, status: 'success' },
          })))
      )
        throw new ConflictException('The free month has already been used. Review a fresh quote.');
      // Validate the entitlement transition again under the church lock; charge the frozen price.
      this.calculateQuote(subscription, dto.plan, dto.cycle);
      return tx.subscriptionPayment.create({
        data: {
          church_id: churchId,
          reference: `BHQSUB_${randomBytes(16).toString('hex')}`,
          billing_email: email,
          gateway: dto.gateway,
          plan: dto.plan,
          cycle: dto.cycle,
          amount: quote.amount,
          intent: quote.recurring?.trial ? 'card_verification' : quote.intent,
          base_plan: subscription.plan,
          base_paid_until: subscription.paid_until,
          target_paid_until:
            quote.intent === 'trial_upgrade'
              ? new Date(quote.renewBy)
              : quote.intent === 'upgrade'
                ? subscription.paid_until
                : null,
          currency,
          pricing_snapshot: {
            ...quote,
            quoteId: dto.quoteId,
            ...(quote.recurring ? { consentAt: new Date().toISOString() } : {}),
          } as unknown as Prisma.InputJsonValue,
          status: 'pending',
        },
      });
    });
    try {
      if (attempt.checkout_url) {
        const url = this.checkoutUrl(attempt.checkout_url);
        return { authorizationUrl: url.href, reference: attempt.reference };
      }
      const result = await gateway.initializeTransaction(
        email,
        attempt.amount,
        attempt.reference,
        {
          purpose: 'belivrhq_subscription',
          churchId,
          autoRenew: !!record(attempt.pricing_snapshot).recurring,
        },
        { callbackUrl: callback, currency: attempt.currency },
      );
      const url = this.checkoutUrl(result.authorizationUrl);
      if (result.reference !== attempt.reference)
        throw new ServiceUnavailableException('The payment provider returned an invalid checkout.');
      await this.prisma.subscriptionPayment.update({
        where: { reference: attempt.reference },
        data: { checkout_url: url.href },
      });
      return { authorizationUrl: url.href, reference: attempt.reference };
    } catch (error) {
      // No checkout URL was handed to the browser. Release the local slot;
      // a late signed success still reconciles through verify, even for this attempt.
      await this.prisma.subscriptionPayment.updateMany({
        where: { reference: attempt.reference, status: 'pending' },
        data: { status: 'failed' },
      });
      throw error;
    }
  }

  private assertSubscriptionGateway(gateway: string) {
    if (gateway !== 'flutterwave')
      throw new BadRequestException(
        'BelivrHQ subscriptions use Flutterwave. Refresh Plan & Billing.',
      );
  }

  private checkoutUrl(value: string): URL {
    const testMode = this.config
      .get<string>('FLUTTERWAVE_SECRET_KEY', '')
      .startsWith('FLWSECK_TEST-');
    const url = trustedFlutterwaveCheckout(value, testMode);
    if (!url)
      throw new ServiceUnavailableException('The payment provider returned an invalid checkout.');
    return url;
  }

  async verify(churchId: string, reference: string) {
    await this.reconcilePayment(churchId, reference);
    const payment = await this.prisma.subscriptionPayment.findFirst({
      where: { reference, church_id: churchId },
      select: { reference: true, status: true, application_status: true },
    });
    return { ...(await this.status(churchId)), verification: payment };
  }

  async reviewPayment(
    churchId: string,
    reviewer: { id: string; roles: string[] },
    reference: string,
    decision: 'release' | 'revoke',
    reason: string,
  ) {
    if (reason.trim().length < 10 || reason.length > 500)
      throw new BadRequestException('Provide a review reason between 10 and 500 characters');
    if (!reviewer.roles.includes('super_admin'))
      throw new ForbiddenException('BelivrHQ review is required');
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM churches WHERE id = ${churchId} FOR UPDATE`;
      const payment = await tx.subscriptionPayment.findFirstOrThrow({
        where: { church_id: churchId, reference },
      });
      const subscription = await tx.platformSubscription.findUniqueOrThrow({
        where: { church_id: churchId },
      });
      const lifecycle = record(payment.lifecycle);
      const grants = accessGrants(subscription.access_grants);
      const grant = grants.find((item) => item.reference === reference);
      if (!grant || lifecycle.access !== 'review' || !Array.isArray(lifecycle.adjustments))
        throw new ConflictException(
          'This payment does not have an access hold available for review',
        );
      const reviewed = {
        ...lifecycle,
        access: decision === 'release' ? 'clear' : 'revoked',
        review: {
          fingerprint: adjustmentFingerprint(
            lifecycle.adjustments as unknown as PaymentAdjustment[],
          ),
          decision,
          reason: reason.trim(),
          reviewedBy: reviewer.id,
          reviewedAt: new Date().toISOString(),
        },
      };
      grant.state = decision === 'release' ? 'clear' : 'revoked';
      await tx.subscriptionPayment.updateMany({
        where: { church_id: churchId, reference },
        data: {
          lifecycle: reviewed as unknown as Prisma.InputJsonValue,
          application_status: decision === 'release' ? 'applied' : 'revoked',
        },
      });
      await tx.platformSubscription.update({
        where: { church_id: churchId },
        data: { access_grants: { grants } as unknown as Prisma.InputJsonValue },
      });
      await tx.auditLog.create({
        data: {
          church_id: churchId,
          user_id: reviewer.id,
          action: 'UPDATE',
          entity: 'subscription_payment_review',
          entity_id: reference,
          new_values: { decision, reason: reason.trim() },
        },
      });
    });
    return this.status(churchId);
  }

  /** Resolve verified money that never created a grant. This does not issue a refund. */
  async resolveUnappliedPayment(
    churchId: string,
    reviewer: { id: string; roles: string[] },
    reference: string,
    decision: 'apply' | 'revoke',
    reason: string,
  ) {
    if (!reviewer.roles.includes('super_admin'))
      throw new ForbiddenException('BelivrHQ review is required');
    if (!['apply', 'revoke'].includes(decision) || reason.trim().length < 10 || reason.length > 500)
      throw new BadRequestException(
        'Choose a resolution and provide a reason between 10 and 500 characters',
      );
    // Reverify merchant-bound facts and adjustments before deciding about paid access.
    await this.reconcilePayment(churchId, reference);
    await this.reconcileAdjustments(churchId, reference);
    const emailEvent = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM churches WHERE id = ${churchId} FOR UPDATE`;
      const payment = await tx.subscriptionPayment.findFirstOrThrow({
        where: { church_id: churchId, reference },
      });
      const subscription = await tx.platformSubscription.findUniqueOrThrow({
        where: { church_id: churchId },
      });
      const lifecycle = record(payment.lifecycle);
      const previous = record(lifecycle.applicationReview);
      if (
        previous.decision === decision &&
        (decision === 'apply'
          ? payment.application_status === 'applied'
          : payment.application_status === 'revoked')
      )
        return undefined;
      if (
        payment.status !== 'success' ||
        !payment.verified_at ||
        payment.application_status !== 'review' ||
        accessGrants(subscription.access_grants).some((grant) => grant.reference === reference)
      )
        throw new ConflictException(
          'Only a verified unapplied payment awaiting review can be resolved here',
        );
      if (lifecycle.access && lifecycle.access !== 'clear')
        throw new ConflictException(
          'Resolve the provider refund or dispute before applying this payment',
        );
      const reviewed = {
        ...lifecycle,
        applicationReview: {
          decision,
          reason: reason.trim(),
          reviewedBy: reviewer.id,
          reviewedAt: new Date().toISOString(),
        },
      };
      let appliedEnd: Date | undefined;
      if (decision === 'apply') {
        if (payment.intent !== 'renewal')
          throw new ConflictException(
            'A stale prorated upgrade cannot be applied. Revoke this application and arrange a fresh checkout or provider refund',
          );
        const grants = accessGrants(subscription.access_grants);
        const now = new Date();
        if (grants.some((grant) => grant.state === 'review' && Date.parse(grant.end) > +now))
          throw new ConflictException('Resolve existing subscription payment holds first');
        const start = new Date(
          Math.max(
            +now,
            +(projectSubscription(subscription).paid_until ?? now),
            ...grants
              .filter((grant) => grant.state === 'clear' && !grant.upgrade)
              .map((grant) => Date.parse(grant.end)),
          ),
        );
        const end = subscriptionEnd(start, payment.cycle);
        appliedEnd = end;
        await tx.platformSubscription.update({
          where: { church_id: churchId },
          data: {
            access_grants: appendAccessGrant(subscription.access_grants, subscription, {
              reference,
              plan: payment.plan,
              cycle: payment.cycle,
              start: start.toISOString(),
              end: end.toISOString(),
              state: 'clear',
            }) as unknown as Prisma.InputJsonValue,
            plan: payment.plan,
            cycle: payment.cycle,
            period_started_at: start,
            paid_until: end,
          },
        });
      }
      const claimed = await tx.subscriptionPayment.updateMany({
        where: { church_id: churchId, reference, status: 'success', application_status: 'review' },
        data: {
          application_status: decision === 'apply' ? 'applied' : 'revoked',
          lifecycle: reviewed as unknown as Prisma.InputJsonValue,
          checkout_url: null,
        },
      });
      if (claimed.count !== 1)
        throw new ConflictException('Payment review changed. Refresh billing.');
      await tx.auditLog.create({
        data: {
          church_id: churchId,
          user_id: reviewer.id,
          entity: 'subscription_payment_application_review',
          entity_id: reference,
          action: 'UPDATE',
          new_values: { decision, reason: reason.trim() },
        },
      });
      if (appliedEnd)
        return this.companyEmails.enqueueSubscription(
          tx,
          payment,
          !subscription.paid_until,
          appliedEnd,
        );
      return undefined;
    });
    await this.companyEmails.dispatch(emailEvent);
    return this.status(churchId);
  }

  async closeCheckout(churchId: string, reference: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM churches WHERE id = ${churchId} FOR UPDATE`;
      const changed = await tx.subscriptionPayment.updateMany({
        where: { church_id: churchId, reference, status: 'pending', checkout_closed_at: null },
        data: {
          checkout_closed_at: new Date(),
          checkout_close_reason: 'cancelled',
          checkout_url: null,
        },
      });
      if (!changed.count)
        throw new ConflictException('This checkout is no longer pending. Refresh billing.');
    });
    return this.status(churchId);
  }

  /** Reused by browser verification, signed callbacks and the recovery worker. */
  async reconcilePayment(churchId: string, reference: string): Promise<void> {
    const payment = await this.prisma.subscriptionPayment.findFirst({
      where: { reference, church_id: churchId },
    });
    if (!payment) throw new NotFoundException('Subscription payment not found');
    const snapshot = record(payment.pricing_snapshot);
    if (
      payment.intent === 'card_verification' &&
      payment.status === 'success' &&
      payment.application_status === 'review'
    ) {
      await this.refundRejectedVerification(reference);
      return;
    }

    if (
      payment.status === 'reversed' ||
      (payment.status === 'success' && payment.application_status !== 'pending')
    ) {
      if (payment.intent === 'card_verification' && payment.application_status === 'applied') {
        await this.refundTrialVerification(churchId);
        return;
      }
      if (payment.application_status === 'applied')
        await this.companyEmails.dispatch(`subscription/${payment.reference}`);
    }
    let verified: PaymentVerifyResult;
    try {
      verified = await this.gateway(payment.gateway).verifyTransaction(reference);
    } catch (error) {
      // An opened/abandoned checkout may not have a charge at the provider yet.
      // Leave the stored payment and subscription unchanged for later reconciliation.
      if (error instanceof PaymentVerificationPendingException) return;
      throw error;
    }
    if (
      verified.reference !== reference ||
      verified.currency !== payment.currency ||
      !Number.isFinite(verified.amount) ||
      verified.amount * 100 !== payment.amount * 100
    )
      throw new BadRequestException(
        'Payment details do not match this subscription. Contact BelivrHQ with your reference.',
      );
    if (
      payment.status === 'reversed' ||
      (payment.status === 'success' && payment.application_status !== 'pending')
    ) {
      await this.prisma.subscriptionPayment.updateMany({
        where: { reference, church_id: churchId },
        data: {
          provider_transaction_id: verified.providerTransactionId,
          provider_reference: verified.providerReference,
          ...(verified.status === 'success' && !payment.verified_at
            ? { verified_at: new Date() }
            : {}),
        },
      });
      if (verified.status === 'reversed')
        await this.adjustPayment(churchId, reference, {
          id: `charge/${reference}`,
          kind: 'reversal',
          state: 'completed',
          amount: payment.amount,
          currency: payment.currency,
        });
      return;
    }
    if (payment.intent === 'card_verification' && payment.application_status === 'applied') return;
    if (verified.status !== 'success') {
      if (snapshot.automaticRenewal && verified.status !== 'pending')
        await this.prisma.billingMandate.updateMany({
          where: { church_id: churchId, attempt_reference: reference },
          data: {
            state: verified.status === 'failed' ? 'past_due' : 'authentication_required',
            enabled: false,
          },
        });
      if (verified.status === 'failed' || verified.status === 'reversed')
        await this.prisma.subscriptionPayment.updateMany({
          where: { reference, church_id: churchId, status: 'pending' },
          data: { status: verified.status },
        });
      return;
    }
    const recurring = snapshot.recurring as unknown as RecurringQuote | undefined;
    if (
      recurring &&
      (verified.channel !== 'card' ||
        !verified.card?.token ||
        !/^\d{4}$/.test(verified.card.last4) ||
        !verifiedCardEmailMatches(
          this.config,
          payment.gateway,
          payment.billing_email,
          verified.customerEmail,
        ))
    ) {
      await this.prisma.subscriptionPayment.update({
        where: { reference },
        data: {
          status: 'success',
          application_status: 'review',
          verified_at: new Date(),
          provider_transaction_id: verified.providerTransactionId,
        },
      });
      if (payment.intent === 'card_verification') await this.refundRejectedVerification(reference);
      throw new BadRequestException(
        'Payment received, but card verification requires review. Contact BelivrHQ; do not pay again.',
      );
    }
    const emailEvent = await this.prisma
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM churches WHERE id = ${churchId} FOR UPDATE`;
        const current = projectSubscription(
          await tx.platformSubscription.findUniqueOrThrow({
            where: { church_id: churchId },
          }),
        );
        const latest = await tx.subscriptionPayment.findFirstOrThrow({
          where: { reference, church_id: churchId },
        });
        const staleUpgrade =
          ['review', 'revoked'].includes(String(record(latest.lifecycle).access)) ||
          !!latest.checkout_closed_at ||
          (!!payment.base_plan &&
            (current.plan !== payment.base_plan ||
              current.paid_until?.getTime() !== payment.base_paid_until?.getTime())) ||
          (payment.intent === 'upgrade' &&
            (!current.paid_until || current.paid_until <= new Date()));
        const claimed = await tx.subscriptionPayment.updateMany({
          where: {
            reference,
            church_id: churchId,
            OR: [
              { status: { in: ['pending', 'failed'] } },
              { status: 'success', application_status: 'pending' },
            ],
          },
          data: {
            status: 'success',
            verified_at: new Date(),
            provider_transaction_id: verified.providerTransactionId,
            provider_reference: verified.providerReference,
            checkout_url: null,
            application_status: staleUpgrade ? 'review' : 'applied',
          },
        });
        if (!claimed.count || staleUpgrade) return;
        const start =
          payment.intent === 'trial_upgrade' || payment.intent === 'card_verification'
            ? new Date()
            : snapshot.renewalStart
              ? new Date(String(snapshot.renewalStart))
              : current.paid_until && current.paid_until > new Date()
                ? current.paid_until
                : new Date();
        const paidUntil =
          payment.intent === 'card_verification'
            ? subscriptionEnd(start, 'monthly')
            : payment.intent === 'trial_upgrade'
              ? payment.target_paid_until
              : snapshot.renewalEnd
                ? new Date(String(snapshot.renewalEnd))
                : payment.intent === 'upgrade'
                  ? payment.target_paid_until
                  : subscriptionEnd(start, payment.cycle as BillingCycle);
        if (!paidUntil)
          throw new BadRequestException('Subscription access period could not be determined');
        await tx.platformSubscription.update({
          where: { church_id: churchId },
          data: {
            plan: payment.plan,
            cycle: payment.cycle,
            access_grants: appendAccessGrant(current.access_grants, current, {
              reference: payment.intent === 'card_verification' ? `trial/${reference}` : reference,
              plan: payment.plan,
              cycle: payment.cycle,
              start: (payment.intent === 'upgrade' ? new Date() : start).toISOString(),
              end: paidUntil.toISOString(),
              state: 'clear',
              upgrade: payment.intent === 'upgrade',
            }) as unknown as Prisma.InputJsonValue,
            paid_until: paidUntil,
            ...(payment.intent === 'upgrade' ? {} : { period_started_at: start }),
            scheduled_plan: null,
            scheduled_cycle: null,
          },
        });
        if (recurring)
          await enrollVerifiedCard(
            tx,
            this.config,
            payment,
            verified,
            recurring,
            String(snapshot.consentAt),
            paidUntil,
            start,
          );
        if (snapshot.automaticRenewal)
          await tx.billingMandate.updateMany({
            where: { church_id: churchId, attempt_reference: reference },
            data: {
              attempt_reference: null,
              next_charge_at: paidUntil,
              state: (await tx.billingMandate.findUnique({ where: { church_id: churchId } }))
                ?.enabled
                ? 'active'
                : 'cancelled',
            },
          });
        if (payment.intent === 'card_verification') return;
        return this.companyEmails.enqueueSubscription(tx, payment, !current.paid_until, paidUntil);
      })
      .catch(async (error) => {
        if (recurring) {
          await this.prisma.subscriptionPayment.update({
            where: { reference },
            data: {
              status: 'success',
              application_status: 'review',
              verified_at: new Date(),
              provider_transaction_id: verified.providerTransactionId,
            },
          });
          if (payment.intent === 'card_verification')
            await this.refundRejectedVerification(reference);
          throw new BadRequestException(
            'Payment received, but verified card setup requires review. Contact BelivrHQ with your reference; do not pay again.',
          );
        }
        throw error;
      });

    await this.companyEmails.dispatch(emailEvent);
    if (payment.intent === 'card_verification') await this.refundTrialVerification(churchId);
  }

  async webhook(name: string, raw: string, signature: string) {
    const gateway = this.gateway(name);
    if (!gateway.validateWebhookSignature(raw, signature))
      throw new UnauthorizedException('Invalid payment signature');
    const event = gateway.parseWebhookEvent(raw);
    const identity = event.reference
      ? { reference: event.reference }
      : event.providerTransactionId
        ? { provider_transaction_id: event.providerTransactionId }
        : event.providerReference
          ? { provider_reference: event.providerReference }
          : null;
    if (!identity) return { received: true };
    const matches = event.reference
      ? [
          await this.prisma.subscriptionPayment.findUnique({
            where: { reference: event.reference },
          }),
        ].filter((item): item is NonNullable<typeof item> => !!item && item.gateway === name)
      : await this.prisma.subscriptionPayment.findMany({
          where: { gateway: name as 'paystack' | 'flutterwave', ...identity },
          take: 2,
        });
    if (matches.length > 1) throw new BadRequestException('Ambiguous payment callback');
    const payment = matches[0];
    if (payment) {
      if (payment.intent === 'card_verification' && event.adjustment) {
        await this.refundTrialVerification(payment.church_id);
        return { received: true };
      }
      if (event.adjustment)
        await this.adjustPayment(payment.church_id, payment.reference, event.adjustment);
      else if (event.event.startsWith('charge.'))
        await this.reconcilePayment(payment.church_id, payment.reference);
    } else if (event.adjustment) {
      throw new NotFoundException(
        'Payment adjustment could not be matched; retry after charge reconciliation',
      );
    }
    return { received: true };
  }

  async reconcileAdjustments(churchId: string, reference: string) {
    const payment = await this.prisma.subscriptionPayment.findFirst({
      where: { reference, church_id: churchId },
    });
    if (!payment?.provider_transaction_id) return;
    if (payment.intent === 'card_verification') {
      await this.refundTrialVerification(churchId);
      return;
    }
    const gateway = this.gateway(payment.gateway);
    const adjustments = await gateway.listAdjustments?.({
      reference,
      providerTransactionId: payment.provider_transaction_id,
      providerReference: payment.provider_reference,
      currency: payment.currency,
      createdAt: payment.created_at,
    });
    for (const adjustment of adjustments ?? [])
      await this.adjustPayment(churchId, reference, adjustment);
  }

  private async adjustPayment(churchId: string, reference: string, adjustment: PaymentAdjustment) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM churches WHERE id = ${churchId} FOR UPDATE`;
      const payment = await tx.subscriptionPayment.findFirstOrThrow({
        where: { reference, church_id: churchId },
      });
      const lifecycle = applyAdjustment(
        payment.lifecycle,
        adjustment,
        payment.amount,
        payment.currency,
      );
      const subscription = await tx.platformSubscription.findUniqueOrThrow({
        where: { church_id: churchId },
      });
      let grants = accessGrants(subscription.access_grants);
      if (!grants.length) {
        // Reconstruct pre-ledger payments using their frozen baseline and verified application time.
        const history = await tx.subscriptionPayment.findMany({
          where: { church_id: churchId, application_status: 'applied', verified_at: { not: null } },
          orderBy: { verified_at: 'asc' },
        });
        for (const paid of history) {
          const start = new Date(
            Math.max(
              +(paid.verified_at ?? paid.created_at),
              +(paid.base_paid_until ?? new Date(0)),
            ),
          );
          const end =
            paid.intent === 'upgrade' ? paid.target_paid_until : subscriptionEnd(start, paid.cycle);
          if (!end) continue;
          grants = appendAccessGrant(
            { grants },
            {
              plan: paid.base_plan ?? paid.plan,
              cycle: paid.cycle,
              paid_until: paid.base_paid_until,
            },
            {
              reference: paid.reference,
              plan: paid.plan,
              cycle: paid.cycle,
              start: (paid.intent === 'upgrade'
                ? (paid.verified_at ?? paid.created_at)
                : start
              ).toISOString(),
              end: end.toISOString(),
              upgrade: paid.intent === 'upgrade',
              state: 'clear',
            },
          ).grants;
        }
      }
      // Never turn a payment awaiting application review into an access grant.
      const grant = grants.find((item) => item.reference === reference);
      if (grant) grant.state = lifecycle.access;
      else if (payment.application_status === 'applied' && subscription.paid_until) {
        // Historical records without an application timestamp need operator review.
        grants = appendAccessGrant(
          { grants },
          { ...subscription, paid_until: payment.base_paid_until },
          {
            reference,
            plan: payment.plan,
            cycle: payment.cycle,
            start: payment.created_at.toISOString(),
            end: subscription.paid_until.toISOString(),
            state: lifecycle.access === 'clear' ? 'review' : lifecycle.access,
          },
        ).grants;
        // An unitemized legacy balance must not mask an unresolved historical refund.
        // Separately recorded payment grants keep their own dates and states.
        for (const legacy of grants.filter((item) => item.reference === 'legacy')) {
          if (Date.parse(legacy.end) > +payment.created_at) legacy.state = 'review';
        }
      }
      await tx.subscriptionPayment.updateMany({
        where: { reference, church_id: churchId },
        data: {
          lifecycle: lifecycle as unknown as Prisma.InputJsonValue,
          ...(lifecycle.financialReversal
            ? { status: 'reversed' as const }
            : payment.verified_at
              ? { status: 'success' as const }
              : {}),
          application_status:
            !grant && record(lifecycle.applicationReview).decision === 'revoke'
              ? 'revoked'
              : lifecycle.access === 'clear'
                ? grant
                  ? 'applied'
                  : payment.verified_at
                    ? 'pending'
                    : payment.application_status
                : lifecycle.access,
          checkout_url: null,
        },
      });
      if (grants.length)
        await tx.platformSubscription.update({
          where: { church_id: churchId },
          data: { access_grants: { grants } as unknown as Prisma.InputJsonValue },
        });
    });
    const payment = await this.prisma.subscriptionPayment.findFirst({
      where: { reference, church_id: churchId },
    });
    if (payment?.status === 'success' && payment.application_status === 'pending')
      await this.reconcilePayment(churchId, reference);
  }
}
