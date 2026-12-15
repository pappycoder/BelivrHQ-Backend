import { randomUUID } from 'crypto';
import { GivingService } from '../../src/giving/giving.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { seedWorkflowSubscription } from '../helpers/workflow-subscription.helper';

// Real locks and fences, synthetic gateway only; use a one-connection charge pool.
describe('Recurring giving versus church freeze', () => {
  const prisma = new PrismaService();
  const freezer = new PrismaService();
  const observer = new PrismaService();
  const churchIds: string[] = [];
  const chargeAuthorization = jest.fn();
  const service = Object.create(GivingService.prototype) as GivingService;
  Object.assign(service, {
    prisma,
    logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
    audit: { log: jest.fn() },
    receipt: { getCategoryPrefix: () => 'REC', generateReceiptNumber: () => randomUUID() },
    churchPayment: async () => ({
      provider: { isConfigured: () => true, chargeAuthorization },
      accountId: null,
    }),
  });

  async function seed() {
    const church = await prisma.church.create({ data: { name: 'Synthetic charge freeze' } });
    churchIds.push(church.id);
    await seedWorkflowSubscription(prisma, church.id);
    const member = await prisma.member.create({
      data: { church_id: church.id, first_name: 'Synthetic', last_name: 'Member' },
    });
    const category = await prisma.givingCategory.create({
      data: { church_id: church.id, name: 'Recurring' },
    });
    const recurring = await prisma.recurringGiving.create({
      data: {
        church_id: church.id,
        member_id: member.id,
        category_id: category.id,
        amount: 5,
        currency: 'NGN',
        frequency: 'monthly',
        authorization_code: 'synthetic-only',
        next_charge_date: new Date(Date.now() - 86400000),
        is_active: true,
      },
    });
    return { church, recurring };
  }

  async function freeze(db: PrismaService, id: string) {
    const [preview] = await db.$queryRaw<
      { p: { digest: string } }[]
    >`SELECT belivrhq_deletion_preview('church',${id}) p`;
    return db.$queryRaw<
      { p: { id: string } }[]
    >`SELECT belivrhq_deletion_start('church',${id},${preview.p.digest},'synthetic-owner') p`;
  }

  beforeEach(() => chargeAuthorization.mockReset());
  afterAll(async () => {
    await prisma.church.deleteMany({ where: { id: { in: churchIds } } });
    await Promise.all([prisma.$disconnect(), freezer.$disconnect(), observer.$disconnect()]);
  });

  it('lets an in-flight charge save its receipt before freeze, then never charges the frozen church again', async () => {
    const { church, recurring } = await seed();
    let release!: () => void;
    let entered!: () => void;
    const gatewayEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gatewayRelease = new Promise<void>((resolve) => {
      release = resolve;
    });
    chargeAuthorization.mockImplementation(async () => {
      entered();
      await gatewayRelease;
      return { success: true, reference: randomUUID() };
    });
    const charging = service.processRecurringCharge(recurring.id, church.id);
    await gatewayEntered;
    const freezing = freezer.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM churches WHERE id=${church.id} FOR UPDATE`;
        const [p] = await tx.$queryRaw<
          { p: { digest: string } }[]
        >`SELECT belivrhq_deletion_preview('church',${church.id}) p`;
        return tx.$queryRaw`SELECT belivrhq_deletion_start('church',${church.id},${p.p.digest},'synthetic-owner')`;
      },
      { timeout: 15000 },
    );
    try {
      let blocked = false;
      for (let attempt = 0; attempt < 50; attempt++) {
        const [waiting] = await observer.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int n FROM pg_stat_activity WHERE datname=current_database()
          AND wait_event_type='Lock' AND query LIKE '%FOR UPDATE%'`;
        if (waiting.n > 0) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(blocked).toBe(true);
    } finally {
      release();
    }
    await expect(charging).resolves.toBe(true);
    await freezing;
    expect(
      await prisma.transaction.count({ where: { church_id: church.id, status: 'success' } }),
    ).toBe(1);
    expect(
      (await prisma.recurringGiving.findUniqueOrThrow({ where: { id: recurring.id } })).is_active,
    ).toBe(false);
    await expect(service.processRecurringCharge(recurring.id, church.id)).resolves.toBe(false);
    expect(chargeAuthorization).toHaveBeenCalledTimes(1);
  }, 20000);

  it('skips archived churches and tombstoned churches even if a schedule is active', async () => {
    const { church, recurring } = await seed();
    await prisma.church.update({ where: { id: church.id }, data: { archived_at: new Date() } });
    await expect(service.processRecurringCharge(recurring.id, church.id)).resolves.toBe(false);
    const [job] = await freeze(freezer, church.id);
    await freezer.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('belivrhq.deletion_job',${job.p.id},true)`;
      await tx.church.update({ where: { id: church.id }, data: { archived_at: null } });
      await tx.recurringGiving.update({ where: { id: recurring.id }, data: { is_active: true } });
    });
    await expect(service.processRecurringCharge(recurring.id, church.id)).resolves.toBe(false);
    expect(chargeAuthorization).not.toHaveBeenCalled();
  });
});
