import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, Matches } from 'class-validator';

export class EmailVerificationResendDto {
  @ApiProperty({ description: 'Opaque email-verification challenge' })
  @IsUUID('4')
  challengeToken!: string;
}
export class EmailVerificationDto extends EmailVerificationResendDto {
  @ApiProperty({ description: 'Six- or eight-digit email confirmation code' })
  @Matches(/^(?:\d{6}|\d{8})$/)
  code!: string;
}
