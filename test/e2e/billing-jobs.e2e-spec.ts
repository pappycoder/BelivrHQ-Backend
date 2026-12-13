import { Request, Response, NextFunction } from 'express';
import { Reflector } from '@nestjs/core';
import { RateLimitGuard } from '../../src/common/guards/rate-limit.guard';
import { PermissionsGuard } from '../../src/auth/guards/permissions.guard';
import { PlanFeatureGuard } from '../../src/billing/plan-feature.guard';
import { RequestContextMiddleware } from '../../src/common/middleware/request-context.middleware';
import { RequestContextService } from '../../src/common/services/request-context.service';
jest.mock('jose', () => ({}));
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { InstrumentedPrismaPg } from '../../src/prisma/query-metrics';
import { PrismaService } from '../../src/prisma/prisma.service';
import { BillingJobGuard } from '../../src/billing/billing-job.guard';
import { BillingJobsController } from '../../src/billing/billing-jobs.controller';
import { BillingJobsService } from '../../src/billing/billing-jobs.service';
import { AutomaticRenewalService } from '../../src/billing/automatic-renewal.service';
import { BillingService } from '../../src/billing/billing.service';
import { ResponseInterceptor } from '../../src/common/interceptors/response.interceptor';

describe('Scheduled subscription jobs (HTTP + real PostgreSQL leases)', () => {
  const schema = 'billing_jobs_test_' + randomUUID().replaceAll('-', '');
  const admin = new PrismaService();
  const prisma = new PrismaClient({
    adapter: new InstrumentedPrismaPg(
      { connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema},public` },
      { schema },
    ),
  }) as PrismaService;
  const secret = 'local-only-scheduled-billing-'.repeat(3);
  const config = new ConfigService({
    CRON_SECRET: secret,
    SUBSCRIPTION_AUTORENEW_ENABLED: 'true',
    FLUTTERWAVE_NOAUTH_APPROVED: 'true',
  });
  const jwks = { verifyToken: jest.fn() };
  const renewals = { charge: jest.fn() },
    billing = { reconcilePayment: jest.fn() };
  let app: INestApplication, origin: string, id: string;
  beforeAll(async () => {
    // The e2e setup pins localhost test databases; isolate this global scheduler
    // suite in its own schema so it never clears another suite's payments.
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    for (const type of [
      'SubscriptionPlan',
      'BillingCycle',
      'SubscriptionGateway',
      'SubscriptionPaymentStatus',
    ])
      await admin.$executeRawUnsafe(`CREATE DOMAIN "${schema}"."${type}" AS public."${type}"`);
    for (const table of [
      'churches',
      'platform_subscriptions',
      'billing_mandates',
      'subscription_payments',
      'billing_job_states',
    ])
      await admin.$executeRawUnsafe(
        `CREATE TABLE "${schema}"."${table}" (LIKE public."${table}" INCLUDING ALL)`,
      );
    await prisma.billingJobState.createMany({
      data: [{ job_key: 'renewals' }, { job_key: 'reconciliation' }],
    });
    const module = await Test.createTestingModule({
      controllers: [BillingJobsController],
      providers: [
        BillingJobsService,
        BillingJobGuard,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: config },
        { provide: AutomaticRenewalService, useValue: renewals },
        { provide: BillingService, useValue: billing },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    const reflector = new Reflector();
    app.useGlobalGuards(
      new RateLimitGuard(reflector, {} as never),
      new PermissionsGuard(reflector, {} as never, prisma),
      new PlanFeatureGuard(prisma, reflector),
    );
    const context = new RequestContextMiddleware(
      new RequestContextService(),
      prisma,
      {} as never,
      jwks as never,
    );
    app.use((req: Request, res: Response, next: NextFunction) => context.use(req, res, next));
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.listen(0, '127.0.0.1');
    origin = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });
  beforeEach(async () => {
    jest.resetAllMocks();
    await prisma.billingMandate.deleteMany();
    await prisma.subscriptionPayment.deleteMany();
    await prisma.billingJobState.updateMany({
      data: {
        cursor: '',
        lease_token: null,
        lease_until: null,
        last_failed: false,
        last_started_at: null,
        last_completed_at: null,
      },
    });
    id = randomUUID();
    await prisma.church.create({ data: { id, name: 'Scheduled Test Church' } });
    await prisma.platformSubscription.create({
      data: { church_id: id, plan: 'essentials', cycle: 'monthly' },
    });
  });
  afterAll(async () => {
    await app?.close();
    await prisma.$disconnect();
    await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.$disconnect();
  });
  const request = (
    job: string,
    method = 'POST',
    authorization: string | undefined = 'Bearer ' + secret,
  ) =>
    fetch(origin + '/api/v1/jobs/billing/' + job, {
      method,
      headers: authorization ? { Authorization: authorization } : {},
    });
  async function due() {
    await prisma.billingMandate.create({
      data: {
        church_id: id,
        id: randomUUID(),
        enabled: true,
        consent_at: new Date(),
        consent_version: 'test',
        plan: 'essentials',
        cycle: 'monthly',
        currency: 'USD',
        amount: 10,
        billing_email: 'grace@example.test',
        token_ciphertext: 'not-used',
        token_hash: randomUUID(),
        card_brand: 'VISA',
        card_last4: '4242',
        card_expiry: '12/30',
        verified_at: new Date(),
        token_expires_at: new Date(Date.now() + 86400000),
        next_charge_at: new Date(Date.now() - 1000),
        verification_reference: 'test',
        verification_amount: 1,
      },
    });
  }
  async function payment(reference: string) {
    await prisma.subscriptionPayment.create({
      data: {
        reference,
        church_id: id,
        gateway: 'flutterwave',
        plan: 'essentials',
        cycle: 'monthly',
        amount: 10,
        currency: 'USD',
        intent: 'renewal',
        status: 'failed',
      },
    });
  }
  it('rejects missing, wrong, browser-session and query credentials before doing work', async () => {
    for (const key of ['', 'wrong', 'Bearer browser-session'])
      expect((await request('renewals', 'GET', key)).status).toBe(401);
    expect((await request('renewals?secret=' + secret, 'GET', '')).status).toBe(401);
    expect(renewals.charge).not.toHaveBeenCalled();
    expect(jwks.verifyToken).not.toHaveBeenCalled();
    expect(
      (await prisma.billingJobState.findUniqueOrThrow({ where: { job_key: 'renewals' } }))
        .last_started_at,
    ).toBeNull();
  });
  it('supports GET and POST with no caching and no background process', async () => {
    for (const method of ['GET', 'POST']) {
      const r = await request('renewals', method);
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toContain('no-store');
      expect((await r.json()).data).toMatchObject({ status: 'idle', processed: 0 });
    }
  });
  it('uses a shared database lease to skip overlap across separate service instances', async () => {
    await due();
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((r) => (entered = r)),
      gate = new Promise<void>((r) => (release = r));
    renewals.charge.mockImplementation(async () => {
      entered();
      await gate;
    });
    const first = request('renewals');
    await started;
    const other = new BillingJobsService(prisma, config, renewals as never, billing as never);
    expect(await other.run('renewals')).toMatchObject({ status: 'busy', processed: 0 });
    release();
    expect((await first).status).toBe(200);
    expect(renewals.charge).toHaveBeenCalledTimes(1);
  });
  it('recovers an expired lease and selects each due church once per batch', async () => {
    await due();
    await prisma.billingJobState.update({
      where: { job_key: 'renewals' },
      data: { lease_token: 'crashed', lease_until: new Date(Date.now() - 1000) },
    });
    expect((await request('renewals')).status).toBe(200);
    expect(renewals.charge).toHaveBeenCalledTimes(1);
    expect(
      (await prisma.billingJobState.findUniqueOrThrow({ where: { job_key: 'renewals' } }))
        .lease_token,
    ).toBeNull();
  });
  it('persists the reconciliation cursor across cold starts, including provider failures', async () => {
    await prisma.subscriptionPayment.createMany({
      data: Array.from({ length: 101 }, (_, i) => ({
        reference: `BHQSUB_${String(i).padStart(3, '0')}`,
        church_id: id,
        gateway: 'flutterwave' as const,
        plan: 'essentials' as const,
        cycle: 'monthly' as const,
        amount: 10,
        currency: 'USD',
        intent: 'renewal',
        status: 'failed' as const,
      })),
    });
    billing.reconcilePayment.mockRejectedValueOnce(new Error('provider unavailable'));
    expect((await request('reconciliation')).status).toBe(503);
    expect(billing.reconcilePayment).toHaveBeenCalledTimes(100);
    const other = new BillingJobsService(prisma, config, renewals as never, billing as never);
    await other.run('reconciliation');
    expect(billing.reconcilePayment).toHaveBeenCalledTimes(101);
    expect(billing.reconcilePayment.mock.calls[100][1]).toBe('BHQSUB_100');
    expect(
      (await prisma.billingJobState.findUniqueOrThrow({ where: { job_key: 'reconciliation' } }))
        .cursor,
    ).toBe('');
  });
  it('continues refund reconciliation while new automatic charges are disabled', async () => {
    await payment('BHQSUB_refund');
    config.set('SUBSCRIPTION_AUTORENEW_ENABLED', 'false');
    try {
      expect((await (await request('renewals')).json()).data.status).toBe('disabled');
      expect((await request('reconciliation')).status).toBe(200);
      expect(billing.reconcilePayment).toHaveBeenCalledTimes(1);
    } finally {
      config.set('SUBSCRIPTION_AUTORENEW_ENABLED', 'true');
    }
  });
  it('fails closed with 503 when the scheduler secret is not configured', async () => {
    config.set('CRON_SECRET', '');
    try {
      expect((await request('renewals')).status).toBe(503);
      expect(renewals.charge).not.toHaveBeenCalled();
    } finally {
      config.set('CRON_SECRET', secret);
    }
  });
  it('selects a submitted verification refund even after automatic renewal is cancelled', async () => {
    await due();
    await prisma.billingMandate.update({
      where: { church_id: id },
      data: {
        enabled: false,
        state: 'cancelled',
        refund_state: 'submitted',
        verification_reference: 'BHQSUB_verification',
        trial_started_at: new Date(),
      },
    });
    await prisma.subscriptionPayment.create({
      data: {
        reference: 'BHQSUB_verification',
        church_id: id,
        gateway: 'flutterwave',
        plan: 'essentials',
        cycle: 'monthly',
        amount: 1,
        currency: 'USD',
        intent: 'card_verification',
        status: 'success',
        application_status: 'applied',
      },
    });
    await request('reconciliation');
    expect(billing.reconcilePayment).toHaveBeenCalledWith(id, 'BHQSUB_verification');
  });
  it('keeps scheduler leases private from browser database roles', async () => {
    const [row] = await admin.$queryRaw<
      { rls: boolean; read: boolean; write: boolean }[]
    >`SELECT relrowsecurity AS rls,has_table_privilege('authenticated','billing_job_states','SELECT') AS read,has_table_privilege('anon','billing_job_states','UPDATE') AS write FROM pg_class WHERE oid='public.billing_job_states'::regclass`;
    expect(row).toEqual({ rls: true, read: false, write: false });
  });
  it('authenticates dry-run probes without acquiring leases or dispatching provider work', async () => {
    await due();
    for (const job of ['renewals', 'reconciliation']) {
      const r = await request(job + '?dryRun=true');
      expect(r.status).toBe(200);
      expect((await r.json()).data).toMatchObject({ status: 'dry_run', processed: 0 });
      expect(
        (await prisma.billingJobState.findUniqueOrThrow({ where: { job_key: job } }))
          .last_started_at,
      ).toBeNull();
    }
    expect(renewals.charge).not.toHaveBeenCalled();
    expect(billing.reconcilePayment).not.toHaveBeenCalled();
  });
});
