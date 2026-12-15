import { randomUUID } from 'crypto';
import { PrismaService } from '../../src/prisma/prisma.service';
import { seedWorkflowSubscription } from '../helpers/workflow-subscription.helper';

describe('Bulk church deletion contexts with PostgreSQL', () => {
  const prisma = new PrismaService();
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  beforeAll(async () => {
    await prisma.$connect();
    for (const id of ids) {
      await prisma.church.create({ data: { id, name: 'Synthetic cascade context' } });
      await seedWorkflowSubscription(prisma, id);
      await prisma.member.create({
        data: { church_id: id, first_name: 'Synthetic', last_name: 'Member' },
      });
      await prisma.profile.create({
        data: {
          church_id: id,
          user_id: randomUUID(),
          first_name: 'Synthetic',
          last_name: 'Staff',
          role: ['secretary'],
        },
      });
    }
  });
  afterAll(async () => {
    await prisma.church.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
  });
  it('retains every selected root context through queued cascades, scoped to this transaction', async () => {
    await prisma.$transaction(async (tx) => {
      expect((await tx.church.deleteMany({ where: { id: { in: ids.slice(0, 2) } } })).count).toBe(
        2,
      );
      const [context] = await tx.$queryRaw<{ first: boolean; second: boolean; other: boolean }[]>`
        SELECT public.belivrhq_deletion_church_context(${ids[0]}) AS first,
          public.belivrhq_deletion_church_context(${ids[1]}) AS second,
          public.belivrhq_deletion_church_context(${ids[2]}) AS other`;
      expect(context).toEqual({ first: true, second: true, other: false });
      await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
    });
    expect(await prisma.profile.count({ where: { church_id: { in: ids.slice(0, 2) } } })).toBe(0);
    expect(await prisma.member.count({ where: { church_id: { in: ids.slice(0, 2) } } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { church_id: { in: ids.slice(0, 2) } } })).toBe(0);
    expect(await prisma.syncQueue.count({ where: { church_id: { in: ids.slice(0, 2) } } })).toBe(0);
    expect(await prisma.member.count({ where: { church_id: ids[2] } })).toBe(1);
    const [context] = await prisma.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.belivrhq_deletion_church_context(${ids[0]}) AS allowed`;
    expect(context.allowed).toBe(false);
  });
});
