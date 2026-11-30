import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BulkCheckInDto } from '../../../src/events/dto/check-in.dto';

const visitorId = '11111111-1111-4111-8111-111111111111';
describe('event visitor check-in input', () => {
  it('accepts an existing visitor batch without requiring member identities', async () => {
    const errors = await validate(
      plainToInstance(BulkCheckInDto, {
        memberIds: [],
        visitorIds: [visitorId],
        attendanceDate: '2026-11-29',
      }),
    );
    expect(errors).toHaveLength(0);
  });
  it.each([{ visitorIds: ['invalid'] }, { visitorIds: Array(201).fill(visitorId) }])(
    'refuses malformed or oversized visitor batches',
    async (input) => {
      const errors = await validate(plainToInstance(BulkCheckInDto, { memberIds: [], ...input }));
      expect(errors.some((error) => error.property === 'visitorIds')).toBe(true);
    },
  );
  it('preserves the existing member-only request contract', async () => {
    expect(
      await validate(plainToInstance(BulkCheckInDto, { memberIds: [visitorId] })),
    ).toHaveLength(0);
  });
});
