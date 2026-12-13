import {
  Controller,
  Get,
  Post,
  Header,
  HttpCode,
  UseGuards,
  Query,
  DefaultValuePipe,
  ParseBoolPipe,
} from '@nestjs/common';
import { SkipRateLimit } from '../common/guards/rate-limit.guard';
import { BillingJobGuard } from './billing-job.guard';
import { BillingJobsService } from './billing-jobs.service';
@Controller('jobs/billing')
@UseGuards(BillingJobGuard)
@SkipRateLimit()
export class BillingJobsController {
  constructor(private readonly jobs: BillingJobsService) {}
  @Get('renewals')
  @Header('Cache-Control', 'no-store, private')
  renewals(@Query('dryRun', new DefaultValuePipe(false), ParseBoolPipe) dryRun: boolean) {
    return this.jobs.run('renewals', dryRun);
  }
  @Post('renewals')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  postRenewals(@Query('dryRun', new DefaultValuePipe(false), ParseBoolPipe) dryRun: boolean) {
    return this.renewals(dryRun);
  }
  @Get('reconciliation')
  @Header('Cache-Control', 'no-store, private')
  reconciliation(@Query('dryRun', new DefaultValuePipe(false), ParseBoolPipe) dryRun: boolean) {
    return this.jobs.run('reconciliation', dryRun);
  }
  @Post('reconciliation')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store, private')
  postReconciliation(@Query('dryRun', new DefaultValuePipe(false), ParseBoolPipe) dryRun: boolean) {
    return this.reconciliation(dryRun);
  }
}
