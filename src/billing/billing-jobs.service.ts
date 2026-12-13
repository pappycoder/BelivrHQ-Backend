import { Injectable, ServiceUnavailableException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AutomaticRenewalService } from './automatic-renewal.service';
import { BillingService } from './billing.service';
import { recurringReady } from './recurring-policy';

export const BILLING_DAILY_BATCH_LIMIT = 100;

/** Request-scoped, awaited work. No fire-and-forget tasks and no persistent process required. */
@Injectable()
export class BillingJobsService {
  private readonly logger = new Logger(BillingJobsService.name);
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
      now = new Date(),
      deadline = performance.now() + 240000;
    const claimed = await this.prisma.billingJobState.updateMany({
      where: { job_key: job, OR: [{ lease_until: null }, { lease_until: { lte: now } }] },
      data: { lease_token: token, lease_until: new Date(+now + 330000), last_started_at: now },
    });
    if (!claimed.count) return { job, status: 'busy', processed: 0 };
    let cursor = (await this.prisma.billingJobState.findUniqueOrThrow({ where: { job_key: job } }))
      .cursor;
    let processed = 0,
      failures = 0,
      hasMore = false;
    const attempted: string[] = [];
    try {
      // Daily Hobby scheduling: bounded batches, enough room to finish one
      // worst-case provider/verification/receipt sequence before the deadline.
      while (processed < BILLING_DAILY_BATCH_LIMIT && performance.now() < deadline - 50000) {
        if (job === 'renewals') {
          const due = await this.prisma.billingMandate.findFirst({
            where: {
              enabled: true,
              state: 'active',
              attempt_reference: null,
              next_charge_at: { lte: new Date() },
              ...(attempted.length ? { church_id: { notIn: attempted } } : {}),
            },
            orderBy: [{ next_charge_at: 'asc' }, { id: 'asc' }],
            select: { church_id: true },
          });
          if (!due) break;
          attempted.push(due.church_id);
          try {
            await this.renewals.charge(due.church_id);
          } catch {
            failures++;
          }
        } else {
          const [payment] = await this.prisma.$queryRaw<{ reference: string; church_id: string }[]>`
            SELECT reference, church_id FROM (
              (SELECT reference, church_id FROM subscription_payments
               WHERE gateway='flutterwave' AND status IN ('pending','failed') AND reference > ${cursor}
               ORDER BY reference LIMIT 1)
              UNION ALL
              (SELECT verification_reference AS reference, church_id FROM billing_mandates
               WHERE trial_started_at IS NOT NULL AND refund_state <> 'completed' AND verification_reference > ${cursor}
               ORDER BY verification_reference LIMIT 1)
              UNION ALL
              (SELECT reference, church_id FROM subscription_payments
               WHERE gateway='flutterwave' AND intent='card_verification' AND status='success' AND application_status='review' AND reference > ${cursor}
               ORDER BY reference LIMIT 1)
            ) candidates ORDER BY reference LIMIT 1`;
          if (!payment) {
            cursor = '';
            break;
          }
          cursor = payment.reference;
          try {
            await this.billing.reconcilePayment(payment.church_id, payment.reference);
          } catch {
            failures++;
          }
        }
        processed++;
        const saved = await this.prisma.billingJobState.updateMany({
          where: { job_key: job, lease_token: token },
          data: { cursor, last_failed: failures > 0 },
        });
        if (!saved.count) throw new ServiceUnavailableException('Billing job lease expired.');
      }
      hasMore = processed === BILLING_DAILY_BATCH_LIMIT || performance.now() >= deadline - 50000;
      if (hasMore)
        this.logger.warn(
          'Daily billing job reached its bounded batch budget; review pending backlog.',
        );
      if (failures)
        throw new ServiceUnavailableException(
          'Some billing records require reconciliation. Review failed runs; no uncertain charge is repeated.',
        );
      return { job, status: processed ? 'processed' : 'idle', processed, hasMore };
    } catch {
      failures = Math.max(1, failures);
      throw new ServiceUnavailableException(
        'Billing job requires reconciliation. Review failed runs before the next daily schedule.',
      );
    } finally {
      await this.prisma.billingJobState.updateMany({
        where: { job_key: job, lease_token: token },
        data: {
          lease_token: null,
          lease_until: null,
          cursor,
          last_completed_at: new Date(),
          last_failed: failures > 0,
        },
      });
    }
  }
}
