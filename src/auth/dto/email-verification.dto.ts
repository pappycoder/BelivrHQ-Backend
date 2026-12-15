import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class EmailVerificationResendDto {
  @ApiProperty({ description: 'Opaque email-verification challenge' })
  @IsUUID('4')
  challengeToken!: string;
}
