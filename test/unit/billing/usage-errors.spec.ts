import { subscriptionError } from '../../../src/billing/plan-errors';
import catalog from '../../../src/billing/usage-catalog.json';
describe('Usage error contract', () => {
  it.each(catalog)('returns an upgrade-only message for $key', (item) => {
    const result = subscriptionError(new Error(`PLAN_LIMIT_REACHED:${item.key}`));
    expect(result?.status).toBe(403);
    expect(result?.message).toContain('Upgrade your plan');
    expect(result?.message).not.toMatch(/delete|remove|free up|archive a/i);
    expect(result?.code).toBe(
      item.key === 'storage' ? 'PLAN_STORAGE_LIMIT_REACHED' : 'PLAN_LIMIT_REACHED',
    );
    if (item.kind === 'records') expect(result?.message).toContain('including archived records');
  });
  it('handles wrapped errors, cycles and bigint without leaking SQL', () => {
    const error: { cause: unknown; secret: string } = {
      cause: new Error('PLAN_LIMIT_REACHED:form_submissions'),
      secret: 'private SQL',
    };
    error.cause = { cause: error, message: 'PLAN_LIMIT_REACHED:form_submissions', value: 1n };
    expect(subscriptionError(error)?.message).not.toContain('private SQL');
  });
});
