import { currentRenewalMandate, reducedRenewalAmount } from '../../../src/billing/renewal-pricing';
import { createPrismaMock } from '../../helpers/prisma-mock.helper';

describe('Future renewal price reductions', () => {
  it.each([
    ['essentials', 'monthly', 10, 5],
    ['essentials', 'annual', 108, 57],
    ['community', 'monthly', 20, 10],
    ['community', 'annual', 216, 114],
    ['network', 'monthly', 40, 20],
    ['network', 'annual', 432, 228],
  ] as const)('reduces %s %s from USD %s to %s', (plan, cycle, old, expected) => {
    expect(reducedRenewalAmount(plan, cycle, old)).toBe(expected);
  });
  it('rounds legacy local amounts in the customer’s favour without new FX', () => {
    expect(reducedRenewalAmount('essentials', 'monthly', 15002)).toBe(7501);
    expect(reducedRenewalAmount('essentials', 'monthly', 9)).toBe(5);
    expect(reducedRenewalAmount('essentials', 'monthly', 7)).toBe(4);
    expect(reducedRenewalAmount('essentials', 'annual', 162012)).toBe(85506);
    expect(reducedRenewalAmount('essentials', 'annual', 1)).toBe(1);
  });
  it('preserves a processing attempt that wins a race with a billing status read', async () => {
    const prisma = createPrismaMock();
    const old = {
      id: 'mandate-a',
      church_id: 'church-a',
      plan: 'essentials',
      cycle: 'monthly',
      amount: 10,
      pricing_revision: '2026-12-13',
      state: 'active',
      attempt_reference: null,
    };
    const processing = { ...old, state: 'processing', attempt_reference: 'existing-attempt' };
    prisma.billingMandate.findUnique.mockResolvedValueOnce(old).mockResolvedValueOnce(processing);
    prisma.billingMandate.updateMany.mockResolvedValue({ count: 0 });
    expect(
      await currentRenewalMandate(
        prisma as unknown as Parameters<typeof currentRenewalMandate>[0],
        'church-a',
      ),
    ).toEqual(processing);
    expect(prisma.billingMandate.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          church_id: 'church-a',
          id: 'mandate-a',
          amount: 10,
          pricing_revision: '2026-12-13',
          state: 'active',
          attempt_reference: null,
        }),
        data: expect.not.objectContaining({ enabled: true }),
      }),
    );
  });
});
