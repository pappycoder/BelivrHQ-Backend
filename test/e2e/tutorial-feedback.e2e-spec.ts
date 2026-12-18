import { generateAllPermissions } from '../../prisma/seeds/shared/permissions.seed';
import { BranchesService } from '../../src/branches/branches.service';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../src/prisma/prisma.service';
import { PermissionsService } from '../../src/auth/services/permissions.service';
import { NotificationsService } from '../../src/notifications/notifications.service';
import { DEFAULT_NOTIFICATION_PREFERENCES } from '../../src/notifications/dto/notification-preferences.dto';
import { ReceiptService } from '../../src/giving/services/receipt.service';
import { GivingService } from '../../src/giving/giving.service';
import { BranchScopeService } from '../../src/common/services/branch-scope.service';
import { RequestContextService } from '../../src/common/services/request-context.service';
import { PastoralService } from '../../src/pastoral/pastoral.service';
import { SHARED_ACCESS } from '../../src/auth/shared-access';

describe('tutorial feedback with real persistence', () => {
  const prisma = new PrismaService(),
    context = new RequestContextService(),
    audit = { log: jest.fn() };
  let churchId: string, profileId: string, roleName: string, memberId: string, givingId: string;
  beforeAll(async () => {
    await prisma.permission.createMany({ data: generateAllPermissions(), skipDuplicates: true });
    const church = await prisma.church.create({ data: { name: 'Hawthorn Fellowship' } });
    churchId = church.id;
    await prisma.platformSubscription.create({
      data: {
        church_id: churchId,
        plan: 'network',
        cycle: 'monthly',
        paid_until: new Date('2099-01-01'),
      },
    });
    const profile = await prisma.profile.create({
      data: {
        church_id: churchId,
        user_id: randomUUID(),
        first_name: 'Grace',
        last_name: 'Adeyemi',
        role: ['church_admin'],
      },
    });
    profileId = profile.id;
    roleName = 'care_team_' + randomUUID().replace(/-/g, '');
    await prisma.role.create({ data: { church_id: churchId, name: roleName, label: 'Care Team' } });
    const member = await prisma.member.create({
      data: { church_id: churchId, first_name: 'Ada', last_name: 'Okafor' },
    });
    memberId = member.id;
    const category = await prisma.givingCategory.create({
      data: { church_id: churchId, name: 'Offering' },
    });
    const gift = await prisma.transaction.create({
      data: {
        church_id: churchId,
        member_id: member.id,
        category_id: category.id,
        amount: 25000,
        currency: 'NGN',
        status: 'success',
        type: 'cash',
        payment_gateway: 'manual',
        receipt_number: '2026/OFF/0001',
        payment_reference: randomUUID(),
        giving_date: new Date('2026-12-18'),
      },
    });
    givingId = gift.id;
  });
  afterAll(async () => {
    if (churchId) {
      await prisma.notification.deleteMany({ where: { church_id: churchId } });
      await prisma.lifeEvent.deleteMany({ where: { church_id: churchId } });
      await prisma.transaction.deleteMany({ where: { church_id: churchId } });
      await prisma.givingCategory.deleteMany({ where: { church_id: churchId } });
      await prisma.member.deleteMany({ where: { church_id: churchId } });
      const roles = await prisma.role.findMany({ where: { church_id: churchId } });
      await prisma.rolePermission.deleteMany({
        where: { role_id: { in: roles.map((r) => r.id) } },
      });
      await prisma.role.deleteMany({ where: { church_id: churchId } });
      await prisma.profile.deleteMany({ where: { church_id: churchId } });
      await prisma.branch.deleteMany({ where: { church_id: churchId } });
      await prisma.platformSubscription.deleteMany({ where: { church_id: churchId } });
      await prisma.auditLog.deleteMany({ where: { church_id: churchId } });
      await prisma.church.delete({ where: { id: churchId } });
    }
    await prisma.$disconnect();
  });
  it('commits and replaces 132 role grants atomically while shared access remains immutable', async () => {
    const service = new PermissionsService(prisma, { del: jest.fn() } as never, audit as never);
    const grants = await prisma.permission.findMany({ take: 132, orderBy: { name: 'asc' } });
    expect(grants).toHaveLength(132);
    await service.setPermissionsForRole(
      churchId,
      roleName,
      grants.map((p) => p.id),
    );
    let saved = await service.getRolePermissions(churchId, roleName);
    expect(grants.every((p) => saved.permissions.some((s) => s.id === p.id))).toBe(true);
    await service.setPermissionsForRole(churchId, roleName, []);
    saved = await service.getRolePermissions(churchId, roleName);
    expect(saved.permissions.map((p) => p.name).sort()).toEqual([...SHARED_ACCESS].sort());
    expect((await service.getPermissionsForRole(churchId, roleName)).sort()).toEqual(
      [...SHARED_ACCESS].sort(),
    );
  });
  it('keeps shared branch reading limited to the assigned branch', async () => {
    const first = await prisma.branch.create({
      data: { church_id: churchId, name: 'Headquarters' },
    });
    const second = await prisma.branch.create({
      data: { church_id: churchId, name: 'Riverside Campus' },
    });
    const service = new BranchesService(
      prisma,
      audit as never,
      {} as never,
      new BranchScopeService(context),
    );
    const viewer = {
      church_id: churchId,
      branch_id: first.id,
      role: roleName,
      is_admin_hq: false,
      permissions: [...SHARED_ACCESS],
    };
    const result = await service.findAll(churchId, { page: 1, limit: 100 }, viewer);
    expect(result.data.map((branch) => branch.branchId)).toEqual([first.id]);
    await context.run({ userId: 'actor', churchId, role: roleName, viewer }, async () => {
      await expect(service.findOne(second.id, churchId)).rejects.toThrow('Branch not found');
    });
  });

  it('stores own notification settings and applies them to new direct and broadcast updates', async () => {
    const service = new NotificationsService(prisma);
    await service.savePreferences(churchId, profileId, {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      event: false,
    });
    expect((await service.getPreferences(churchId, profileId)).event).toBe(false);
    expect(
      await service.createNotification(
        churchId,
        profileId,
        'event',
        'Service update',
        'Service time updated',
      ),
    ).toBeNull();
    expect(
      await service.broadcastToChurch(churchId, 'event', 'Event update', 'Doors open at nine'),
    ).toEqual({ sent: 0 });
    expect(
      await service.createNotification(
        churchId,
        profileId,
        'system',
        'Account security',
        'Password changed',
      ),
    ).not.toBeNull();
    expect(
      await prisma.notification.count({ where: { church_id: churchId, profile_id: profileId } }),
    ).toBe(1);
    await expect(
      service.savePreferences(randomUUID(), profileId, DEFAULT_NOTIFICATION_PREFERENCES),
    ).rejects.toThrow('Profile not found');
  });
  it('permanently removes a milestone and leaves the member intact', async () => {
    const event = await prisma.lifeEvent.create({
      data: {
        church_id: churchId,
        member_id: memberId,
        type: 'baptism',
        date: new Date('2026-12-18'),
      },
    });
    const service = new PastoralService(prisma, context, audit as never);
    await expect(service.deleteLifeEvent(event.id, randomUUID(), 'actor')).rejects.toThrow();
    expect(await prisma.lifeEvent.findUnique({ where: { id: event.id } })).not.toBeNull();
    await service.deleteLifeEvent(event.id, churchId, 'actor');
    expect(await prisma.lifeEvent.findUnique({ where: { id: event.id } })).toBeNull();
    expect(await prisma.member.findUnique({ where: { id: memberId } })).not.toBeNull();
  });
  it('downloads an actual receipt from saved giving data and rejects another tenant', async () => {
    const service = new GivingService(
      prisma,
      {} as never,
      new Map(),
      new ReceiptService(new ConfigService()),
      {} as never,
      new BranchScopeService(context),
      {} as never,
      {} as never,
    );
    const receipt = await service.generateReceipt(givingId, churchId);
    expect(receipt.buffer.subarray(0, 5).toString()).toBe('%PDF-');
    expect(receipt.buffer.length).toBeGreaterThan(5000);
    expect(receipt.filename).toBe('receipt-2026-OFF-0001.pdf');
    await expect(service.generateReceipt(givingId, randomUUID())).rejects.toThrow(
      'Transaction not found',
    );
  });
});
