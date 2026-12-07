import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AcquisitionEventDto } from '../../../src/acquisition/acquisition.dto';
import { RegisterDto } from '../../../src/auth/dto/register.dto';
import { AcquisitionController } from '../../../src/acquisition/acquisition.controller';
const event = {
  consent: true,
  sessionId: '6a0e4146-83b0-4f09-8b93-f487367d0c43',
  event: 'landing_visit',
  campaign: { source: 'google', campaign: 'launch' },
};
it.each([
  { ...event, consent: false },
  { ...event, consent: 'false' },
  { ...event, event: 'payment_success' },
  { ...event, campaign: [{ source: 'google' }] },
  { ...event, churchId: 'other' },
  { ...event, campaign: { source: 'https://private/?email=a@b.com' } },
])('rejects unconsented, identity-bearing and authoritative browser events', async (input) => {
  expect(
    (
      await validate(plainToInstance(AcquisitionEventDto, input), {
        whitelist: true,
        forbidNonWhitelisted: true,
      })
    ).length,
  ).toBeGreaterThan(0);
});
it('requires explicit analytics consent on registration campaign fields', async () => {
  const input = {
    email: 'a@example.invalid',
    password: 'test-password',
    churchName: 'Test',
    firstName: 'Test',
    lastName: 'Admin',
    attribution: { source: 'google' },
  };
  expect(
    (await validate(plainToInstance(RegisterDto, input))).some((e) => e.property === 'attribution'),
  ).toBe(true);
});
it('increments only once and tolerates database outages without leaking visitor identity into SQL', async () => {
  const set = jest
    .fn()
    .mockResolvedValueOnce('OK')
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce('OK');
  const execute = jest.fn().mockResolvedValueOnce(1).mockRejectedValueOnce(new Error('offline'));
  const controller = new AcquisitionController(
    { $executeRaw: execute } as never,
    { key: (s: string) => s, isUpstash: false, client: { set } } as never,
  );
  await controller.event(event as AcquisitionEventDto);
  await controller.event(event as AcquisitionEventDto);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(execute.mock.calls)).not.toContain(event.sessionId);
  await expect(controller.event(event as AcquisitionEventDto)).resolves.toEqual({ accepted: true });
});
