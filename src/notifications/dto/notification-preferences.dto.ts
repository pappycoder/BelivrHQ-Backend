import { Transform } from 'class-transformer';
import { IsBoolean } from 'class-validator';
export class NotificationPreferencesDto {
  @Transform(({ obj, key }) => obj[key], { toClassOnly: true })
  @IsBoolean()
  attendance!: boolean;
  @Transform(({ obj, key }) => obj[key], { toClassOnly: true })
  @IsBoolean()
  giving!: boolean;
  @Transform(({ obj, key }) => obj[key], { toClassOnly: true })
  @IsBoolean()
  event!: boolean;
  @Transform(({ obj, key }) => obj[key], { toClassOnly: true })
  @IsBoolean()
  pastoral!: boolean;
  @Transform(({ obj, key }) => obj[key], { toClassOnly: true })
  @IsBoolean()
  broadcast!: boolean;
}
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferencesDto = {
  attendance: true,
  giving: true,
  event: true,
  pastoral: true,
  broadcast: true,
};
export function notificationPreferences(value: unknown): NotificationPreferencesDto {
  const stored = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return Object.fromEntries(
    Object.entries(DEFAULT_NOTIFICATION_PREFERENCES).map(([key, fallback]) => [
      key,
      typeof stored[key] === 'boolean' ? stored[key] : fallback,
    ]),
  ) as unknown as NotificationPreferencesDto;
}
