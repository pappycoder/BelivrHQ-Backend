import { ConfigService } from '@nestjs/config';
import { verifiedCardEmailMatches } from '../../../src/billing/recurring-policy';

describe('Verified subscription card email', () => {
  const alias = 'ravesb_0123456789abcdef0123_merchant@example.test';
  const registered = 'church-admin@example.test';
  const config = (key?: string, environment = 'preview') =>
    new ConfigService({ FLUTTERWAVE_SECRET_KEY: key, VERCEL_ENV: environment });

  it('accepts a matching account email without case sensitivity in live mode', () => {
    expect(
      verifiedCardEmailMatches(
        config('FLWSECK-live-fixture'),
        'flutterwave',
        registered,
        registered.toUpperCase(),
      ),
    ).toBe(true);
  });

  it('accepts the shared sandbox alias only with Flutterwave test credentials', () => {
    expect(
      verifiedCardEmailMatches(config('FLWSECK_TEST-fixture'), 'flutterwave', registered, alias),
    ).toBe(true);
    expect(
      verifiedCardEmailMatches(
        config('FLWSECK_TEST-fixture'),
        'flutterwave',
        'another-admin@example.test',
        alias,
      ),
    ).toBe(true);
  });

  it.each([undefined, '', 'FLWSECK-live-fixture', 'FLWSECK_TEST'])(
    'rejects a mismatched alias with key %s',
    (key) => {
      expect(verifiedCardEmailMatches(config(key), 'flutterwave', registered, alias)).toBe(false);
    },
  );

  it('rejects sandbox aliases in a production deployment even with a test key', () => {
    expect(
      verifiedCardEmailMatches(
        config('FLWSECK_TEST-fixture', 'production'),
        'flutterwave',
        registered,
        alias,
      ),
    ).toBe(false);
  });

  it.each([
    'other@example.test',
    'ravesb_wrong_merchant@example.test',
    '',
    'ravesb_0123456789abcdef0123_not-an-email',
  ])('rejects other mismatches and missing provider identity: %s', (returned) => {
    expect(
      verifiedCardEmailMatches(config('FLWSECK_TEST-fixture'), 'flutterwave', registered, returned),
    ).toBe(false);
  });

  it('never relaxes another gateway or a missing registered account email', () => {
    expect(
      verifiedCardEmailMatches(config('FLWSECK_TEST-fixture'), 'paystack', registered, alias),
    ).toBe(false);
    expect(
      verifiedCardEmailMatches(config('FLWSECK_TEST-fixture'), 'flutterwave', null, alias),
    ).toBe(false);
  });
});
