import { currentRenewalMandate } from './renewal-pricing';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { decryptStored } from '../config/stored-encryption';
import { secretKeys } from '../config/secret-keys';
import { FlutterwaveService } from '../giving/services/flutterwave.service';
import { BillingService } from './billing.service';
import { recurringReady } from './recurring-policy';
import { subscriptionEnd } from './plans';
import { resolvePaymentAccess } from './payment-access';

/** Provider calls require merchant NOAUTH approval. The authenticated scheduled job invokes this service. */
@Injectable()
export class AutomaticRenewalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly provider: FlutterwaveService,
    private readonly billing: BillingService,
  ) {}
  async charge(churchId: string) {
    if (!recurringReady(this.config)) return;
    const reference = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM churches WHERE id=${churchId} FOR UPDATE`;
      const mandate = await currentRenewalMandate(tx, churchId);
      if (
        !mandate?.enabled ||
        mandate.state !== 'active' ||
        mandate.attempt_reference ||
        mandate.next_charge_at > new Date()
      )
        return null;
      const subscription = await tx.platformSubscription.findUniqueOrThrow({
        where: { church_id: churchId },
      });
      if (
        mandate.next_charge_at.getTime() < Date.now() - 48 * 3600000 ||
        subscription.paid_until?.getTime() !== mandate.next_charge_at.getTime() ||
        subscription.plan !== mandate.plan ||
        subscription.cycle !== mandate.cycle ||
        subscription.scheduled_plan ||
        resolvePaymentAccess(subscription.access_grants).held
      ) {
        await tx.billingMandate.update({
          where: { church_id: churchId },
          data: { enabled: false, state: 'review' },
        });
        return null;
      }
      if (mandate.token_expires_at <= new Date()) {
        await tx.billingMandate.update({
          where: { church_id: churchId },
          data: { enabled: false, state: 'card_update_required' },
        });
        return null;
      }
      const key = `${mandate.id}:${mandate.next_charge_at.toISOString()}`;
      const ref = `BHQSUB_${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
      const existing = await tx.subscriptionPayment.findUnique({ where: { reference: ref } });
      if (existing) return null;
      const end = subscriptionEnd(mandate.next_charge_at, mandate.cycle);
      await tx.subscriptionPayment.create({
        data: {
          reference: ref,
          church_id: churchId,
          gateway: 'flutterwave',
          plan: mandate.plan,
          cycle: mandate.cycle,
          amount: mandate.amount,
          currency: mandate.currency,
          billing_email: mandate.billing_email,
          intent: 'renewal',
          renewal_cycle_key: key,
          pricing_snapshot: {
            automaticRenewal: true,
            renewalStart: mandate.next_charge_at.toISOString(),
            renewalEnd: end.toISOString(),
          },
          status: 'pending',
        },
      });
      await tx.billingMandate.update({
        where: { church_id: churchId },
        data: { attempt_reference: ref, state: 'processing' },
      });
      return ref;
    });
    if (!reference) return;
    // Keep the church lock through dispatch. A cancellation acknowledged before this
    // lock prevents the request; an already-started payment can finish before cancellation returns.
    await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM churches WHERE id=${churchId} FOR UPDATE`;
        const mandate = await tx.billingMandate.findUniqueOrThrow({
          where: { church_id: churchId },
        });
        if (!mandate.enabled || mandate.attempt_reference !== reference) {
          await tx.subscriptionPayment.updateMany({
            where: { reference, status: 'pending' },
            data: { status: 'failed' },
          });
          return;
        }
        const token = decryptStored(
          'INTEGRATIONS_ENCRYPTION_KEY',
          secretKeys('INTEGRATIONS_ENCRYPTION_KEY', (name) => this.config.get(name)),
          mandate.token_ciphertext,
          `${churchId}:${mandate.id}:billing-card:v1`,
        ).plaintext;
        try {
          await this.provider.chargeSavedCard({
            token,
            email: mandate.billing_email,
            amount: mandate.amount,
            currency: mandate.currency,
            reference,
          });
          // Verification, never this response, grants access.
        } catch {
          await tx.billingMandate.update({
            where: { church_id: churchId },
            data: { state: 'payment_review' },
          });
        }
      },
      { timeout: 20000 },
    );
    await this.billing.reconcilePayment(churchId, reference);
  }
}
