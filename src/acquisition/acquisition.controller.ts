import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { RateLimit, RateLimitGuard } from '../common/guards/rate-limit.guard';
import { AcquisitionEventDto } from './acquisition.dto';
@Controller('acquisition')
export class AcquisitionController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}
  @Post('events')
  @HttpCode(202)
  @UseGuards(RateLimitGuard)
  @RateLimit({ limit: 30, windowSeconds: 60 })
  async event(@Body() input: AcquisitionEventDto) {
    // Observations are best effort. No identity, IP, URL or raw browsing history is retained.
    const campaign = Object.fromEntries(
      Object.entries(input.campaign ?? {})
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    const key = createHash('sha256').update(JSON.stringify(campaign)).digest('hex');
    const day = new Date().toISOString().slice(0, 10);
    const dedup = this.redis.key(`acquisition:${day}:${input.sessionId}:${input.event}`);
    try {
      const claimed = this.redis.isUpstash
        ? await (this.redis.client as import('@upstash/redis').Redis).set(dedup, '1', {
            nx: true,
            ex: 86400,
          })
        : await (this.redis.client as import('ioredis').default).set(dedup, '1', 'EX', 86400, 'NX');
      if (claimed)
        await this.prisma.$executeRaw(Prisma.sql`
        INSERT INTO public.acquisition_daily(day,event,campaign_key,campaign,count)
        VALUES (${day}::date,${input.event},${key},${JSON.stringify(campaign)}::jsonb,1)
        ON CONFLICT(day,event,campaign_key) DO UPDATE SET count=acquisition_daily.count+1`);
    } catch {
      /* Analytics must never block the requested customer journey. */
    }
    return { accepted: true };
  }
}
