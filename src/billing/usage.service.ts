import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { churchEntitlements } from './entitlements';
import catalog from './usage-catalog.json';

@Injectable()
export class UsageService {
  constructor(private readonly prisma: PrismaService) {}

  async status(churchId: string) {
    const entitlement = await churchEntitlements(this.prisma, churchId);
    // Provision an eligible anchor under READ COMMITTED before the consistent read snapshot.
    await this.prisma.$queryRaw`SELECT * FROM belivrhq_usage_period(${churchId})`;
    return this.prisma.$transaction(
      async (tx) => {
        const period = await tx.$queryRaw<{ start_at: Date; end_at: Date }[]>`
        SELECT start_at AT TIME ZONE 'UTC' AS start_at,end_at AT TIME ZONE 'UTC' AS end_at FROM belivrhq_usage_period(${churchId})`;
        const rows = await tx.$queryRaw<{ resource: string; used: bigint; allowance: bigint }[]>`
        SELECT resource, belivrhq_usage_count(${churchId},resource) AS used,
        belivrhq_usage_limit(${churchId},resource) AS allowance FROM plan_usage_policies`;
        // Batch archive counts into one round trip. Identifiers are source controlled.
        const archivable = catalog.filter(
          (item) =>
            item.kind === 'records' &&
            [
              'members',
              'visitors',
              'families',
              'profiles',
              'branches',
              'services',
              'custom_field_definitions',
              'giving_categories',
              'departments',
              'cell_groups',
              'forms',
              'templates',
              'sermons',
              'webhook_subscriptions',
              'pastoral_notes',
              'life_events',
              'assets',
              'asset_categories',
            ].includes(item.table),
        );
        const archiveCounts = await tx.$queryRaw<{ resource: string; n: bigint }[]>(
          Prisma.join(
            archivable.map(
              (item) =>
                Prisma.sql`SELECT ${item.key}::text AS resource,count(*) AS n FROM ${Prisma.raw(item.table)} WHERE church_id=${churchId} AND archived_at IS NOT NULL AND (${Prisma.raw(item.predicate)})`,
            ),
            ' UNION ALL ',
          ),
        );
        const resources = [];
        for (const item of catalog) {
          const row = rows.find((r) => r.resource === item.key)!;
          const archived = Number(archiveCounts.find((r) => r.resource === item.key)?.n ?? 0);
          const used = Number(row.used);
          const limit = Number(row.allowance);
          const included = !item.feature || entitlement.features.includes(item.feature as never);
          resources.push({
            key: item.key,
            label: item.label,
            group: item.group,
            kind: item.kind,
            used,
            archived,
            limit,
            included,
            remaining: limit === -1 ? null : Math.max(0, limit - used),
            status: !included
              ? 'not_included'
              : limit === -1
                ? 'unlimited'
                : used > limit
                  ? 'over_limit'
                  : used === limit
                    ? 'reached'
                    : used >= limit * 0.8
                      ? 'approaching'
                      : 'available',
            resetAt: item.kind === 'monthly' ? period[0].end_at : null,
            upgradePlan: item.limits.community !== 0 ? 'community' : 'network',
          });
        }
        const reserved = await tx.$queryRaw<
          { bytes: bigint }[]
        >`SELECT COALESCE(sum(greatest(r.bytes-COALESCE(a.size_bytes,0),0)),0) AS bytes FROM church_upload_reservations r LEFT JOIN media_assets a ON a.id=r.id WHERE r.church_id=${churchId}`;
        return {
          plan: entitlement.plan,
          active: entitlement.active,
          readOnly: entitlement.readOnly,
          periodStart: period[0].start_at,
          periodEnd: period[0].end_at,
          storageReserved: Number(reserved[0].bytes),
          resources,
          capabilities: ['reports', 'analytics', 'calls'].map((feature) => ({
            key: feature,
            included: entitlement.features.includes(feature as never),
          })),
        };
      },
      { isolationLevel: 'RepeatableRead', timeout: 15000 },
    );
  }
}
