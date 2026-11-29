import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

describe('ConfigModule dependency compatibility', () => {
  it('loads runtime values and registered factories through Nest injection', async () => {
    const key = 'BELIVR_CONFIG_COMPATIBILITY_TEST';
    const previous = process.env[key];
    process.env[key] = 'runtime-value';
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          ignoreEnvFile: true,
          load: [() => ({ compatibility: { enabled: true } })],
        }),
      ],
    }).compile();
    try {
      const config = module.get(ConfigService);
      expect(config.get<string>(key)).toBe('runtime-value');
      expect(config.get<boolean>('compatibility.enabled')).toBe(true);
      expect(config.get<string>('compatibility.absent', 'fallback')).toBe('fallback');
    } finally {
      await module.close();
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });
});
