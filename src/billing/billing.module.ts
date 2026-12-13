import { BillingJobGuard } from './billing-job.guard';
import { BillingJobsController } from './billing-jobs.controller';
import { BillingJobsService } from './billing-jobs.service';
import { AutomaticRenewalService } from './automatic-renewal.service';
import { UsageService } from './usage.service';
import { RegistrationBillingController } from './registration-billing.controller';
import { GivingModule } from '../giving/giving.module';
import { CompanyEmailModule } from '../company-email/company-email.module';
import { SubscriptionPricingService } from './subscription-pricing.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { Module } from '@nestjs/common';
import { BillingAdminGuard } from './plan-feature.guard';
import { AuthModule } from '../auth/auth.module';
import {
  BillingController,
  BillingWebhookController,
  SubscriptionPricingController,
} from './billing.controller';
import { BillingService } from './billing.service';
import { PaystackService } from '../giving/services/paystack.service';
import { FlutterwaveService } from '../giving/services/flutterwave.service';
@Module({
  imports: [AuthModule, CompanyEmailModule, GivingModule],
  controllers: [
    BillingJobsController,
    RegistrationBillingController,
    BillingController,
    BillingWebhookController,
    SubscriptionPricingController,
  ],
  providers: [
    BillingJobsService,
    BillingJobGuard,
    AutomaticRenewalService,
    UsageService,
    SubscriptionPricingService,
    PaymentReconciliationService,
    BillingAdminGuard,
    BillingService,
    PaystackService,
    FlutterwaveService,
  ],
})
export class BillingModule {}
