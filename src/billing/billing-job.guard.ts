import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'crypto';

/** Only a scheduler-held credential grants access. Never accept credentials in a URL. */
@Injectable()
export class BillingJobGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}
  canActivate(context: ExecutionContext) {
    const expected = this.config.get<string>('CRON_SECRET');
    if (!expected || expected.length < 32)
      throw new ServiceUnavailableException('Billing jobs are not configured.');
    const header = context.switchToHttp().getRequest<{ headers: { authorization?: string } }>()
      .headers.authorization;
    if (
      !header?.startsWith('Bearer ') ||
      header.length > 520 ||
      !timingSafeEqual(
        createHash('sha256').update(header.slice(7)).digest(),
        createHash('sha256').update(expected).digest(),
      )
    )
      throw new UnauthorizedException('Invalid scheduler authorization.');
    return true;
  }
}
