import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { UpdateTransactionDto } from '../../../src/giving/dto/update-transaction.dto';
import { GivingController } from '../../../src/giving/giving.controller';
import { PERMISSIONS_KEY } from '../../../src/auth/decorators/permissions.decorator';

describe('giving record mutation validation and permissions', () => {
  it.each([
    { amount: null },
    { amount: 0 },
    { amount: '100' },
    { amount: Infinity },
    { notes: null },
    { givingDate: '2026-02-30' },
    { categoryId: 'not-a-uuid' },
    { type: 'digital' },
  ])('rejects invalid input %p', async (input) => {
    expect(
      (await validate(plainToInstance(UpdateTransactionDto, input))).length,
    ).toBeGreaterThan(0);
  });
  it('accepts a valid correction, including fractional amounts and clearing notes', async () => {
    expect(
      await validate(
        plainToInstance(UpdateTransactionDto, {
          amount: 1.5,
          givingDate: '2026-11-29',
          notes: '',
          type: 'cash',
        }),
      ),
    ).toEqual([]);
  });
  it('requires the specific record update and delete grants', () => {
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        GivingController.prototype.updateTransaction,
      ),
    ).toEqual(['giving:records:update']);
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        GivingController.prototype.deleteTransaction,
      ),
    ).toEqual(['giving:records:delete']);
  });
});
