import { Transform, Type } from 'class-transformer';
import {
  Equals,
  IsIn,
  IsOptional,
  IsObject,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
export const REFERRAL_SOURCES = [
  'search',
  'social',
  'recommendation',
  'event',
  'advertisement',
  'other',
  'prefer_not_to_say',
] as const;
export class CampaignDto {
  @IsOptional() @IsString() @MaxLength(128) @Matches(/^[a-zA-Z0-9 _.-]+$/) source?: string;
  @IsOptional() @IsString() @MaxLength(128) @Matches(/^[a-zA-Z0-9 _.-]+$/) medium?: string;
  @IsOptional() @IsString() @MaxLength(128) @Matches(/^[a-zA-Z0-9 _.-]+$/) campaign?: string;
  @IsOptional() @IsString() @MaxLength(128) @Matches(/^[a-zA-Z0-9 _.-]+$/) content?: string;
  @IsOptional() @IsString() @MaxLength(128) @Matches(/^[a-zA-Z0-9 _.-]+$/) term?: string;
}
export class ConsentedCampaignDto extends CampaignDto {
  @Transform(({ obj }: { obj: { consent?: unknown } }) => obj.consent, { toClassOnly: true })
  @Equals(true)
  consent!: true;
}
export class AcquisitionEventDto {
  @Transform(({ obj }: { obj: { consent?: unknown } }) => obj.consent, { toClassOnly: true })
  @Equals(true)
  consent!: true;
  @IsUUID('4') sessionId!: string;
  @IsIn(['landing_visit', 'registration_started', 'checkout_started', 'enterprise_email_clicked'])
  event!: string;
  @IsOptional() @IsObject() @ValidateNested() @Type(() => CampaignDto) campaign?: CampaignDto;
}
