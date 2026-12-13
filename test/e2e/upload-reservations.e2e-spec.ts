import { randomUUID } from 'crypto';
import catalog from '../../src/billing/usage-catalog.json';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MediaService } from '../../src/media/media.service';
import { ViewerScope } from '../../src/common/services/branch-scope.service';

describe('Bounded signed upload preparation across instances', () => {
  const prisma = new PrismaService();
  const churches: string[] = [];
  const sign = jest.fn(async () => ({
    data: { signedUrl: 'https://storage.invalid/test' },
    error: null,
  }));
  const remove = jest.fn(async () => ({ error: null }));
  const service = () =>
    new MediaService(
      {
        client: {
          storage: {
            from: () => ({ createSignedUploadUrl: sign, remove }),
            getBucket: async () => ({ data: { public: false, file_size_limit: 50 * 1024 * 1024 } }),
          },
        },
      } as never,
      new ConfigService({
        MEDIA_UPLOAD_SIGNING_KEY: 'synthetic-upload-key-'.repeat(3),
        SUPABASE_STORAGE_BUCKET: 'test',
      }),
      prisma,
      {} as never,
      { resolve: () => ({ churchOnly: true }) } as never,
    );
  const viewer = { is_admin_hq: true, permissions: ['media:upload:create'] } as ViewerScope;
  const input = { filename: 'fictional.csv', contentType: 'text/csv', size: 20, folder: 'uploads' };
  const prepare = (church: string, user: string) =>
    service().prepareDirectUpload(input, church, user, viewer);
  async function church() {
    const id = randomUUID();
    churches.push(id);
    await prisma.$executeRaw`INSERT INTO churches(id,name,updated_at) VALUES(${id},'Fictional upload test',now())`;
    await prisma.$executeRaw`INSERT INTO platform_subscriptions(church_id,plan,cycle,paid_until,period_started_at,enterprise_limits) VALUES(${id},'enterprise','monthly',now()+interval '1 month',now(),${JSON.stringify(Object.fromEntries(catalog.map((row) => [row.key, -1])))}::jsonb)`;
    return id;
  }
  afterAll(async () => {
    for (const id of churches) {
      await prisma.mediaAsset.deleteMany({ where: { church_id: id } });
      await prisma.$executeRaw`DELETE FROM church_upload_reservations WHERE church_id=${id}`;
      await prisma.platformSubscription.deleteMany({ where: { church_id: id } });
      await prisma.church.delete({ where: { id } });
    }
    await prisma.$disconnect();
  });
  beforeEach(() => {
    sign.mockClear();
    remove.mockClear();
  });
  it('allows only one concurrent unfinished upload per requester before issuing storage links', async () => {
    const id = await church();
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => prepare(id, 'same-user')),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const denied = results.filter((r) => r.status === 'rejected');
    expect(denied).toHaveLength(7);
    for (const result of denied)
      if (result.status === 'rejected') {
        expect(result.reason.getStatus()).toBe(409);
        expect(result.reason.message).toContain('upload is already in progress');
      }
    expect(sign).toHaveBeenCalledTimes(1);
    const rows = await prisma.churchUploadReservation.findMany({ where: { church_id: id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].requested_by).toBe('same-user');
    expect(rows[0].bytes).toBe(BigInt(50 * 1024 * 1024));
  });
  it('isolates requesters and churches', async () => {
    const first = await church(),
      second = await church();
    await Promise.all([
      prepare(first, 'user-a'),
      prepare(first, 'user-b'),
      prepare(second, 'user-a'),
    ]);
    expect(sign).toHaveBeenCalledTimes(3);
  });
  it('allows another upload after completion while retaining the original physical hold', async () => {
    const id = await church();
    await prepare(id, 'user');
    const row = (await prisma.churchUploadReservation.findMany({ where: { church_id: id } }))[0];
    await prisma.mediaAsset.create({
      data: {
        id: row.id,
        church_id: id,
        filename: 'fictional.csv',
        url: '/test',
        mime_type: 'text/csv',
        size_bytes: 20,
      },
    });
    await prepare(id, 'user');
    expect(await prisma.churchUploadReservation.count({ where: { church_id: id } })).toBe(2);
  });
  it('permits a new preparation after expiry but retains unremoved bytes on cleanup failure', async () => {
    const id = await church();
    await prepare(id, 'user');
    await prisma.$executeRaw`UPDATE church_upload_reservations SET expires_at=now()-interval '1 minute' WHERE church_id=${id}`;
    remove.mockResolvedValueOnce({ error: { message: 'synthetic failure' } } as never);
    await prepare(id, 'user');
    expect(await prisma.churchUploadReservation.count({ where: { church_id: id } })).toBe(2);
  });
});
