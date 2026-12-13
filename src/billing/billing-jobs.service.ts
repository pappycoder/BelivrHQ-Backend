import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AutomaticRenewalService } from './automatic-renewal.service';
import { BillingService } from './billing.service';
import { recurringReady } from './recurring-policy';

/** Request-scoped, awaited work. No fire-and-forget tasks and no persistent process required. */
@Injectable()
export class BillingJobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly renewals: AutomaticRenewalService,
    private readonly billing: BillingService,
  ) {}
  async run(job: 'renewals' | 'reconciliation', dryRun = false) {
    if (dryRun) {
      await this.prisma.billingJobState.findUniqueOrThrow({ where: { job_key: job } });
      return {
        job,
        status: 'dry_run',
        processed: 0,
        automaticChargingEnabled: recurringReady(this.config),
      };
    }
    // Reconciliation remains available when new automatic charges are disabled.
    if (job === 'renewals' && !recurringReady(this.config))
      return { job, status: 'disabled', processed: 0 };
    const token = randomUUID(),
      now = new Date();
    const claimed = await this.prisma.billingJobState.updateMany({
      where: { job_key: job, OR: [{ lease_until: null }, { lease_until: { lte: now } }] },
      data: { lease_token: token, lease_until: new Date(+now + 90000), last_started_at: now },
    });
    if (!claimed.count) return { job, status: 'busy', processed: 0 };
    let cursor: string | undefined,
      failed = false;
    try {
      if (job === 'renewals') {
        const due = await this.prisma.billingMandate.findFirst({
          where: {
            enabled: true,
            state: 'active',
            attempt_reference: null,
            next_charge_at: { lte: new Date() },
          },
          orderBy: [{ next_charge_at: 'asc' }, { id: 'asc' }],
          select: { church_id: true },
        });
        if (!due) return { job, status: 'idle', processed: 0 };
        await this.renewals.charge(due.church_id);
      } else {
        const state = await this.prisma.billingJobState.findUniqueOrThrow({
          where: { job_key: job },
        });
        // Each branch reads at most one indexed candidate. Never scan the complete
        // successful-payment history on every idle scheduler invocation.
        const [payment] = await this.prisma.$queryRaw<{ reference: string; church_id: string }[]>`
          SELECT reference, church_id FROM (
            (SELECT reference, church_id FROM subscription_payments
             WHERE gateway='flutterwave' AND status IN ('pending','failed') AND reference > ${state.cursor}
             ORDER BY reference LIMIT 1)
            UNION ALL
            (SELECT verification_reference AS reference, church_id FROM billing_mandates
             WHERE trial_started_at IS NOT NULL AND refund_state <> 'completed' AND verification_reference > ${state.cursor}
             ORDER BY verification_reference LIMIT 1)
            UNION ALL
            (SELECT reference, church_id FROM subscription_payments
             WHERE gateway='flutterwave' AND intent='card_verification' AND status='success' AND application_status='review' AND reference > ${state.cursor}
             ORDER BY reference LIMIT 1)
          ) candidates ORDER BY reference LIMIT 1`;
        if (!payment) {
          cursor = '';
          return { job, status: 'idle', processed: 0 };
        }
        // A failing record must not starve later payments after a serverless cold start.
        cursor = payment.reference;
        await this.billing.reconcilePayment(payment.church_id, payment.reference);
      }
      return { job, status: 'processed', processed: 1 };
    } catch {
      failed = true;
      throw new ServiceUnavailableException(
        'Billing job requires reconciliation. Retry on the next schedule and review failed runs.',
      );
    } finally {
      await this.prisma.billingJobState.updateMany({
        where: { job_key: job, lease_token: token },
        data: {
          lease_token: null,
          lease_until: null,
          last_completed_at: new Date(),
          last_failed: failed,
          ...(cursor !== undefined ? { cursor } : {}),
        },
      });
    }
  }
}
