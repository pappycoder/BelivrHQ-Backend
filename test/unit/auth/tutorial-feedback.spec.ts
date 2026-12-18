import { ProfileService } from '../../../src/profile/profile.service';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../../../src/auth/auth.service';
import { createPrismaMock } from '../../helpers/prisma-mock.helper';
import { PermissionsService } from '../../../src/auth/services/permissions.service';
import { SHARED_ACCESS } from '../../../src/auth/shared-access';
import { NotificationsService } from '../../../src/notifications/notifications.service';
import { DEFAULT_NOTIFICATION_PREFERENCES as defaults } from '../../../src/notifications/dto/notification-preferences.dto';

describe('tutorial feedback regressions', () => {
  const churchId = 'church-a',
    profileId = 'profile-a';
  let prisma: ReturnType<typeof createPrismaMock>;
  let auth: AuthService;
  let provider: {
    signUp: jest.Mock;
    signInWithPassword: jest.Mock;
    resend: jest.Mock;
    getUser: jest.Mock;
  };
  let admin: { signOut: jest.Mock };
  let redis: { get: jest.Mock; set: jest.Mock; del: jest.Mock; incrFixedWindow: jest.Mock };
  const input = {
    email: 'nathan@oakridge.test',
    password: 'Local-training-password-41!',
    firstName: 'Nathan',
    lastName: 'Okafor',
    churchName: 'Oakridge Fellowship',
  };
  beforeEach(() => {
    prisma = createPrismaMock();
    prisma.church.create.mockResolvedValue({ id: churchId, name: input.churchName });
    prisma.profile.create.mockResolvedValue({ id: profileId, role: ['church_admin'] });
    (prisma.$transaction as unknown as jest.Mock).mockImplementation((work: unknown) =>
      typeof work === 'function' ? work(prisma) : Promise.all(work as Promise<unknown>[]),
    );
    const cache = new Map();
    redis = {
      get: jest.fn(async (key) => cache.get(key) ?? null),
      set: jest.fn(async (key, value) => {
        cache.set(key, value);
      }),
      del: jest.fn(),
      incrFixedWindow: jest.fn().mockResolvedValue(1),
    };
    provider = {
      signUp: jest
        .fn()
        .mockResolvedValue({ data: { user: { id: 'auth-user-a' }, session: null }, error: null }),
      signInWithPassword: jest.fn(),
      resend: jest.fn().mockResolvedValue({ error: null }),
      getUser: jest.fn(),
    };
    admin = { signOut: jest.fn().mockResolvedValue({ error: null }) };
    auth = new AuthService(
      prisma as never,
      { createAuthClient: () => ({ auth: provider }), client: { auth: { admin } } } as never,
      redis as never,
      { log: jest.fn() } as never,
      new ConfigService({
        WEB_URL: 'http://localhost:3015',
        ALTCHA_HMAC_KEY: 'a'.repeat(64),
      }) as never,
      {} as never,
      {} as never,
      {} as never,
      { enqueueWelcome: jest.fn().mockResolvedValue('welcome'), dispatch: jest.fn() } as never,
      {} as never,
    );
  });
  it('provides tenant-scoped staff filter labels without role permission details', async () => {
    prisma.role.findMany.mockResolvedValue([
      { name: 'church_admin', label: null, church_id: null },
      { name: 'people_coordinator', label: 'People Coordinator', church_id: churchId },
    ]);
    const profiles = new ProfileService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    expect(await profiles.listRoleOptions(churchId)).toEqual([
      { value: 'church_admin', label: null },
      { value: 'people_coordinator', label: 'People Coordinator' },
    ]);
    expect(prisma.role.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: [{ church_id: null }, { church_id: churchId }], name: { not: 'member' } },
        select: { name: true, label: true, church_id: true },
      }),
    );
  });
  it('defaults registration to one calendar month of Essentials without payment or a session', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-31T12:00:00Z'));
    try {
      const result = await auth.register(input);
      expect(result).toMatchObject({
        freeTrial: true,
        trialEndsAt: '2026-02-28T12:00:00.000Z',
        requiresEmailConfirmation: true,
      });
      expect(result).not.toHaveProperty('accessToken');
      expect(result).not.toHaveProperty('registrationCheckoutToken');
      expect(prisma.platformSubscription.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          plan: 'essentials',
          cycle: 'monthly',
          paid_until: new Date('2026-02-28T12:00:00Z'),
          access_grants: {
            grants: [
              expect.objectContaining({
                reference: 'trial/registration/auth-user-a',
                state: 'clear',
                plan: 'essentials',
              }),
            ],
          },
        }),
      });
      expect(prisma.subscriptionPayment.create).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
  it.each(['essentials', 'community', 'network'] as const)(
    'does not activate paid %s during registration',
    async (plan) => {
      const result = await auth.register({ ...input, plan, billingCycle: 'annual' });
      expect(result.freeTrial).toBe(false);
      expect(result.registrationCheckoutToken).toEqual(expect.any(String));
      expect(result.trialEndsAt).toBeUndefined();
      expect(prisma.platformSubscription.create).toHaveBeenCalledWith({
        data: { church_id: churchId, plan, cycle: 'annual' },
      });
    },
  );
  it('rejects duplicate signup identities before creating another trial', async () => {
    provider.signUp.mockResolvedValue({
      data: { user: { id: 'auth-user-a', identities: [] } },
      error: null,
    });
    await expect(auth.register(input)).rejects.toThrow('Account already exists');
    expect(prisma.platformSubscription.create).not.toHaveBeenCalled();
  });
  it('offers confirmation and cooldown after an unconfirmed sign-in without issuing a session', async () => {
    provider.signInWithPassword.mockResolvedValue({
      data: {},
      error: { code: 'email_not_confirmed' },
    });
    prisma.profile.findFirst.mockResolvedValue({ user_id: 'auth-user-a' });
    const result = await auth.login({ email: input.email, password: input.password });
    expect(result.requiresEmailVerification).toBe(true);
    expect(result).not.toHaveProperty('accessToken');
    expect(provider.resend).toHaveBeenCalledWith({
      type: 'signup',
      email: input.email,
      options: { emailRedirectTo: 'http://localhost:3015/confirm-email' },
    });
    redis.incrFixedWindow.mockResolvedValue(2);
    await expect(
      auth.resendEmailVerification({ challengeToken: result.challengeToken! }),
    ).rejects.toThrow('Please wait 60 seconds');
    expect(provider.resend).toHaveBeenCalledTimes(1);
  });
  it('never declares success for invalid or unconfirmed provider credentials', async () => {
    provider.getUser.mockResolvedValue({
      data: { user: { id: 'auth-user-a', email_confirmed_at: null } },
      error: null,
    });
    await expect(auth.confirmEmail('invalid-credential')).rejects.toThrow('invalid or expired');
    expect(admin.signOut).not.toHaveBeenCalled();
  });
  it('checks confirmation with the provider and closes only that confirmation session', async () => {
    provider.getUser.mockResolvedValue({
      data: { user: { id: 'auth-user-a', email_confirmed_at: '2026-12-18' } },
      error: null,
    });
    await expect(auth.confirmEmail('confirmed-credential')).resolves.toEqual({ verified: true });
    expect(admin.signOut).toHaveBeenCalledWith('confirmed-credential', 'local');
  });
  it('keeps shared own-account permissions even when a custom role stores no grants', async () => {
    prisma.role.findMany.mockResolvedValue([
      { id: 'role-a', name: 'care_team', church_id: churchId },
    ]);
    prisma.rolePermission.findMany.mockResolvedValue([]);
    const service = new PermissionsService(
      prisma as never,
      redis as never,
      { log: jest.fn() } as never,
    );
    expect(await service.getPermissionsForRole(churchId, 'care_team')).toEqual(SHARED_ACCESS);
    expect(await service.getPermissionsForRole(churchId, 'member')).toEqual([]);
    expect(SHARED_ACCESS).not.toEqual(
      expect.arrayContaining(['members:read', 'profiles:read', 'church:read', 'billing:read']),
    );
  });
  it('saves 132 grants with two atomic writes instead of 133 individual writes', async () => {
    prisma.platformSubscription.findUnique.mockResolvedValue({
      plan: 'network',
      paid_until: new Date('2099-01-01'),
    });
    prisma.role.findMany.mockResolvedValue([{ id: 'role-a', name: 'usher', church_id: null }]);
    const grants = Array.from({ length: 132 }, (_, i) => ({
      id: `permission-${i}`,
      name: `resource-${i}:read`,
    }));
    prisma.permission.findMany.mockResolvedValue(grants);
    const service = new PermissionsService(
      prisma as never,
      redis as never,
      { log: jest.fn() } as never,
    );
    await service.setPermissionsForRole(
      churchId,
      'usher',
      grants.map((p) => p.id),
    );
    expect(prisma.churchRolePermission.createMany).toHaveBeenCalledWith({
      data: grants.map((p) => ({ church_id: churchId, role_name: 'usher', permission_id: p.id })),
      skipDuplicates: true,
    });
    expect(prisma.churchRolePermission.create).not.toHaveBeenCalled();
    expect((prisma.$transaction as unknown as jest.Mock).mock.calls[0][0]).toHaveLength(2);
  });
  it('scopes preference saves to the authenticated church and profile', async () => {
    prisma.profile.updateMany.mockResolvedValue({ count: 1 });
    const service = new NotificationsService(prisma as never);
    await service.savePreferences(churchId, profileId, { ...defaults, giving: false });
    expect(prisma.profile.updateMany).toHaveBeenCalledWith({
      where: { id: profileId, church_id: churchId },
      data: { notification_preferences: { ...defaults, giving: false } },
    });
    prisma.profile.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.savePreferences('other-church', profileId, defaults)).rejects.toThrow(
      'Profile not found',
    );
  });
  it('suppresses only muted future optional updates and preserves essential notices', async () => {
    prisma.profile.findFirst.mockResolvedValue({ notification_preferences: { giving: false } });
    prisma.notification.create.mockResolvedValue({
      id: 'notice',
      church_id: churchId,
      profile_id: profileId,
      type: 'system',
      title: 'Security notice',
      body: 'Password changed',
      created_at: new Date(),
      read_at: null,
      data: null,
    });
    const service = new NotificationsService(prisma as never);
    expect(
      await service.createNotification(
        churchId,
        profileId,
        'giving',
        'Giving updated',
        'New contribution',
      ),
    ).toBeNull();
    expect(prisma.notification.create).not.toHaveBeenCalled();
    expect(
      await service.createNotification(
        churchId,
        profileId,
        'system',
        'Security notice',
        'Password changed',
      ),
    ).not.toBeNull();
    expect(
      await service.createNotification(churchId, profileId, 'giving', 'Receipt', 'Your receipt', {
        mandatory: true,
      }),
    ).not.toBeNull();
    expect(prisma.notification.create).toHaveBeenCalledTimes(2);
  });
});
