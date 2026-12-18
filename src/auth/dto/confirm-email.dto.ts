import { IsString, MaxLength, MinLength } from 'class-validator';
/** A short-lived provider confirmation credential. Never creates a workspace session. */
export class ConfirmEmailDto {
  @IsString() @MinLength(16) @MaxLength(8192) token!: string;
}
