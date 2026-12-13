import { ConfigService } from '@nestjs/config';
import { BillingJobGuard } from '../../../src/billing/billing-job.guard';
import { verificationRefundState } from '../../../src/giving/services/verification-refund-state';
const ctx = (authorization?: string) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ headers: { authorization } }) }) }) as never;
describe('scheduled billing authorization', () => {
  const secret = 'synthetic-scheduler-secret-'.repeat(3);
  const guard = new BillingJobGuard(new ConfigService({ CRON_SECRET: secret }));
  it('requires the exact bearer credential, not a browser session or query secret', () => {
    expect(guard.canActivate(ctx('Bearer ' + secret))).toBe(true);
    for (const supplied of [
      undefined,
      secret,
      'Bearer wrong',
      'Bearer ' + secret + 'x',
      'Bearer browser-session',
    ])
      expect(() => guard.canActivate(ctx(supplied))).toThrow('Invalid scheduler authorization');
  });
  it('fails closed before job work when not configured', () => {
    expect(() => new BillingJobGuard(new ConfigService()).canActivate(ctx())).toThrow(
      'not configured',
    );
  });
  it.each([
    ['completed', 'submitted'],
    ['completed-mpgs', 'completed'],
    ['completed-preauth', 'completed'],
    ['pending-mpgs', 'pending'],
    ['processing', 'pending'],
    ['failed', 'review'],
    ['unknown', 'review'],
  ])('maps refund status %s to %s', (provider, state) =>
    expect(verificationRefundState(provider)).toBe(state),
  );
});
