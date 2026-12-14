/**
 * @file flutterwave.service.spec.ts
 * @description Unit tests for FlutterwaveService.
 *
 * Tests payment initialization, verification, webhook signature validation,
 * event parsing, and status mapping.
 *
 * @module test/unit/giving/flutterwave.service.spec
 * @since 1.0.0
 */

import { PaymentVerificationPendingException } from '../../../src/giving/services/payment-verification-pending.exception';
import { FlutterwaveService } from '../../../src/giving/services/flutterwave.service';
import { ConfigService } from '@nestjs/config';
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { createHmac } from 'crypto';

describe('FlutterwaveService', () => {
  let service: FlutterwaveService;
  let config: { get: jest.Mock };

  const mockSecretKey = 'FLWSECK-test-secret-key-1234567890';

  beforeEach(() => {
    config = {
      get: jest.fn((key: string) => (key === 'FLUTTERWAVE_SECRET_KEY' ? mockSecretKey : '')),
    };
    service = new FlutterwaveService(config as unknown as ConfigService);
  });

  describe('isConfigured', () => {
    it('should return true when FLUTTERWAVE_SECRET_KEY is set', () => {
      config.get.mockImplementation((key: string) =>
        key === 'FLUTTERWAVE_SECRET_KEY' ? mockSecretKey : '',
      );

      const svc = new FlutterwaveService(config as unknown as ConfigService);

      expect(svc.isConfigured()).toBe(true);
    });

    it('should return false when FLUTTERWAVE_SECRET_KEY is not set', () => {
      config.get.mockReturnValue('');

      const svc = new FlutterwaveService(config as unknown as ConfigService);

      expect(svc.isConfigured()).toBe(false);
    });
  });

  describe('initializeTransaction', () => {
    beforeEach(() => {
      config.get.mockImplementation((key: string) =>
        key === 'FLUTTERWAVE_SECRET_KEY' ? mockSecretKey : '',
      );
    });

    it('should initialize a payment and return authorization URL', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        json: jest.fn().mockResolvedValue({
          status: 'success',
          message: 'Payment link generated',
          data: { link: 'https://checkout.flutterwave.com/pay/abc123' },
        }),
      });

      const result = await service.initializeTransaction(
        'test@example.com',
        5000,
        'TITHSEED123abc',
        { transaction_id: 'tx-123' },
      );

      expect(result.authorizationUrl).toBe('https://checkout.flutterwave.com/pay/abc123');
      expect(result.reference).toBe('TITHSEED123abc');
      expect(global.fetch).toHaveBeenCalledWith(
        'https://api.flutterwave.com/v3/payments',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('sends the BelivrHQ checkout title for subscriptions without changing payment identity', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        json: async () => ({
          status: 'success',
          data: { link: 'https://checkout.flutterwave.com/pay/test' },
        }),
      });
      await service.initializeTransaction(
        'admin@example.org',
        5000,
        'BHQSUB_fixture',
        { purpose: 'belivrhq_subscription', churchId: 'church-a' },
        { callbackUrl: 'http://127.0.0.1:3000/subscription?payment_window=1', currency: 'NGN' },
      );
      const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
      expect(body).toMatchObject({
        tx_ref: 'BHQSUB_fixture',
        amount: 5000,
        currency: 'NGN',
        redirect_url: 'http://127.0.0.1:3000/subscription?payment_window=1',
        customer: { email: 'admin@example.org' },
        customizations: { title: 'BelivrHQ', description: 'Church workspace subscription' },
        payment_options: 'card',
      });
    });
    it('does not replace church giving or ticket merchant branding', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        json: async () => ({
          status: 'success',
          data: { link: 'https://checkout.flutterwave.com/pay/test' },
        }),
      });
      await service.initializeTransaction('payer@example.org', 1000, 'giving-ref', {
        church_id: 'church-a',
      });
      expect(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body)).not.toHaveProperty(
        'customizations',
      );
      expect(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body)).not.toHaveProperty(
        'payment_options',
      );
    });

    it('should throw BadRequestException when not configured', async () => {
      config.get.mockReturnValue('');

      const svc = new FlutterwaveService(config as unknown as ConfigService);

      await expect(svc.initializeTransaction('test@example.com', 5000, 'ref')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException on API error', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        json: jest.fn().mockResolvedValue({
          status: 'error',
          message: 'Invalid amount',
        }),
      });

      await expect(service.initializeTransaction('test@example.com', 50, 'ref')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw ServiceUnavailableException when the gateway is unreachable', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('ENOTFOUND api.flutterwave.com'));

      await expect(
        service.initializeTransaction('test@example.com', 5000, 'TITHSEED123abc'),
      ).rejects.toThrow(ServiceUnavailableException);
    });
  });

  describe('verifyTransaction', () => {
    beforeEach(() => {
      config.get.mockImplementation((key: string) =>
        key === 'FLUTTERWAVE_SECRET_KEY' ? mockSecretKey : '',
      );
    });

    it('should verify a successful transaction', async () => {
      global.fetch = jest.fn().mockImplementation(async (input: string) => {
        // Provider contract: a typo in this route actually returns HTTP 200 HTML.
        if (
          input !==
          'https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=TITHSEED123abc'
        )
          return new Response('<html>Not an API response</html>', { status: 200 });
        return {
          json: jest.fn().mockResolvedValue({
            status: 'success',
            message: 'Transaction verified',
            data: {
              id: 12345,
              tx_ref: 'TITHSEED123abc',
              amount: 5000,
              currency: 'NGN',
              status: 'successful',
              created_at: '2026-07-20T10:00:00.000Z',
              payment_type: 'card',
              customer: { name: 'Test User', email: 'test@example.com' },
            },
          }),
        };
      });

      const result = await service.verifyTransaction('TITHSEED123abc');

      expect(result.amount).toBe(5000);
      expect(result.status).toBe('success');
      expect(result.channel).toBe('card');
      expect(result.customerEmail).toBe('test@example.com');
    });

    it('should throw BadRequestException when not configured', async () => {
      config.get.mockReturnValue('');

      const svc = new FlutterwaveService(config as unknown as ConfigService);

      await expect(svc.verifyTransaction('ref')).rejects.toThrow(BadRequestException);
    });

    it('should throw ServiceUnavailableException when the gateway is unreachable', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('timeout'));

      await expect(service.verifyTransaction('TITHSEED123abc')).rejects.toThrow(
        ServiceUnavailableException,
      );
    });
  });

  describe('verification recovery', () => {
    it.each([200, 400, 404])(
      'keeps a missing provider transaction pending at HTTP %s',
      async (status) => {
        global.fetch = jest.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              status: 'error',
              message: 'No transaction was found for this id',
              data: null,
            }),
            { status },
          ),
        );
        await expect(service.verifyTransaction('pending-ref')).rejects.toBeInstanceOf(
          PaymentVerificationPendingException,
        );
      },
    );

    it.each([401, 403])(
      'does not treat an authentication rejection as pending at HTTP %s',
      async (status) => {
        global.fetch = jest.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              status: 'error',
              message: 'No transaction was found for this id',
              data: null,
            }),
            { status },
          ),
        );
        const error = await service.verifyTransaction('ref').catch((error) => error);
        expect(error).toBeInstanceOf(ServiceUnavailableException);
        expect(error.message).toContain('Flutterwave account configuration');
      },
    );

    it.each([429, 503])(
      'keeps HTTP %s provider errors retryable without inventing a payment status',
      async (status) => {
        global.fetch = jest.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              status: 'error',
              message: 'No transaction found',
              data: null,
            }),
            { status },
          ),
        );
        await expect(service.verifyTransaction('ref')).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
      },
    );

    it('rejects incomplete successful responses instead of crediting them', async () => {
      global.fetch = jest.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: 'success',
            data: { status: 'successful', tx_ref: 'ref' },
          }),
        ),
      );
      await expect(service.verifyTransaction('ref')).rejects.toThrow('incomplete payment details');
    });

    it('does not expose provider response bodies or keys through errors and logs', async () => {
      const { Logger } = await import('@nestjs/common');
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      const privateMessage = 'merchant-secret-and-customer-data';
      global.fetch = jest
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ status: 'error', message: privateMessage })),
        );
      await expect(service.verifyTransaction('ref')).rejects.toThrow(
        'could not confirm this payment',
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain(privateMessage);
    });
  });

  describe('validateWebhookSignature', () => {
    beforeEach(() => {
      config.get.mockImplementation((key: string) =>
        key === 'FLUTTERWAVE_SECRET_KEY' ? mockSecretKey : '',
      );
    });

    it('accepts the documented v3 verif-hash using the separate configured webhook hash', () => {
      const gateway = new FlutterwaveService(
        new ConfigService({
          FLUTTERWAVE_SECRET_KEY: mockSecretKey,
          FLUTTERWAVE_WEBHOOK_SECRET: 'audit-webhook-hash',
        }),
      );
      expect(
        gateway.validateWebhookSignature(
          '{"event":"charge.completed","data":{}}',
          'audit-webhook-hash',
        ),
      ).toBe(true);
      expect(gateway.validateWebhookSignature('{}', 'other-merchant-hash')).toBe(false);
    });

    it('accepts a configured SHA256 signature only for the exact raw payload', () => {
      const hash = 'audit-webhook-hash';
      const gateway = new FlutterwaveService(
        new ConfigService({
          FLUTTERWAVE_SECRET_KEY: mockSecretKey,
          FLUTTERWAVE_WEBHOOK_SECRET: hash,
        }),
      );
      const raw = '{ "event": "charge.completed", "data": {} }';
      const signature = createHmac('sha256', hash).update(raw).digest('base64');
      expect(gateway.validateWebhookSignature(raw, signature)).toBe(true);
      expect(gateway.validateWebhookSignature(JSON.stringify(JSON.parse(raw)), signature)).toBe(
        false,
      );
    });

    it('does not substitute an API-key HMAC when a separate webhook hash is configured', () => {
      const gateway = new FlutterwaveService(
        new ConfigService({
          FLUTTERWAVE_SECRET_KEY: mockSecretKey,
          FLUTTERWAVE_WEBHOOK_SECRET: 'audit-webhook-hash',
        }),
      );
      const raw = '{"event":"charge.completed","data":{}}';
      expect(
        gateway.validateWebhookSignature(
          raw,
          createHmac('sha512', mockSecretKey).update(raw).digest('hex'),
        ),
      ).toBe(false);
    });

    it('should validate a correct signature', () => {
      const payload = '{"event":"charge.completed","data":{}}';
      const signature = createHmac('sha512', mockSecretKey).update(payload).digest('hex');

      expect(service.validateWebhookSignature(payload, signature)).toBe(true);
    });

    it('should reject an incorrect signature', () => {
      const payload = '{"event":"charge.completed","data":{}}';

      expect(service.validateWebhookSignature(payload, 'wrong-signature')).toBe(false);
    });

    it('should reject when not configured', () => {
      config.get.mockReturnValue('');

      const svc = new FlutterwaveService(config as unknown as ConfigService);

      expect(svc.validateWebhookSignature('{}', 'sig')).toBe(false);
    });

    it('should reject when signature is empty', () => {
      expect(service.validateWebhookSignature('{}', '')).toBe(false);
    });
  });

  describe('parseWebhookEvent', () => {
    it('should parse a valid webhook payload', () => {
      const payload = JSON.stringify({
        event: 'charge.completed',
        data: {
          tx_ref: 'TITHSEED123abc',
          amount: 5000,
          payment_type: 'card',
          customer: { email: 'test@example.com' },
        },
      });

      const result = service.parseWebhookEvent(payload);

      expect(result.event).toBe('charge.completed');
      expect(result.reference).toBe('TITHSEED123abc');
      expect(result.amount).toBe(5000);
      expect(result.channel).toBe('card');
      expect(result.customerEmail).toBe('test@example.com');
    });

    it('should throw BadRequestException for invalid JSON', () => {
      expect(() => service.parseWebhookEvent('not json')).toThrow(BadRequestException);
    });

    it('should throw BadRequestException for missing event field', () => {
      expect(() => service.parseWebhookEvent('{"data": {}}')).toThrow(BadRequestException);
    });
  });

  describe('mapEventToStatus', () => {
    it('should map charge.completed to success', () => {
      expect(service.mapEventToStatus('charge.completed')).toBe('success');
    });

    it('should map charge.failed to failed', () => {
      expect(service.mapEventToStatus('charge.failed')).toBe('failed');
    });

    it('does not infer refund settlement from its event name', () => {
      expect(service.mapEventToStatus('refund.completed')).toBeNull();
    });

    it('should return null for unknown events', () => {
      expect(service.mapEventToStatus('invoice.created')).toBeNull();
    });
  });

  describe('mapChannelToPaymentMethod', () => {
    it('should map card to card', () => {
      expect(service.mapChannelToPaymentMethod('card')).toBe('card');
    });

    it('should map banktransfer to bank_transfer', () => {
      expect(service.mapChannelToPaymentMethod('banktransfer')).toBe('bank_transfer');
    });

    it('should map ussd to ussd', () => {
      expect(service.mapChannelToPaymentMethod('ussd')).toBe('ussd');
    });

    it('should map unknown to digital', () => {
      expect(service.mapChannelToPaymentMethod('unknown')).toBe('digital');
    });
  });
  it('sends the authorized saved-token charge with a stable reference and no card credentials', async () => {
    config.get.mockImplementation((key: string, fallback?: string) =>
      key === 'FLUTTERWAVE_SECRET_KEY'
        ? mockSecretKey
        : key === 'WEB_URL'
          ? 'https://belivrhq.example'
          : fallback,
    );
    global.fetch = jest.fn().mockResolvedValue({
      json: async () => ({ status: 'success', data: { status: 'successful' } }),
    });
    Object.assign(config, { getOrThrow: () => 'https://belivrhq.example' });
    await service.chargeSavedCard({
      token: 'synthetic-token',
      email: 'grace@example.test',
      amount: 10,
      currency: 'USD',
      reference: 'BHQSUB_test',
    });
    const [url, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('https://api.flutterwave.com/v3/tokenized-charges');
    expect(JSON.parse(options.body)).toMatchObject({
      token: 'synthetic-token',
      email: 'grace@example.test',
      amount: 10,
      currency: 'USD',
      tx_ref: 'BHQSUB_test',
      country: 'NG',
    });
    expect(options.body).not.toContain('cvv');
  });
  it('refunds the exact verification payment amount and keeps pending refunds pending', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      json: async () => ({ status: 'success', data: { id: 99, status: 'pending' } }),
    });
    expect(await service.refundVerification('123', 1500)).toEqual({ id: '99', state: 'pending' });
    const [url, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('https://api.flutterwave.com/v3/transactions/123/refund');
    expect(JSON.parse(options.body).amount).toBe(1500);
    await expect(service.refundVerification('../other', 1)).rejects.toThrow('Invalid');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });
  it('treats refund initiation as submitted, and reads amount_refunded during polling', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      json: async () => ({
        status: 'success',
        data: { id: 99, status: 'completed', amount_refunded: 1500, tx_id: 123 },
      }),
    });
    expect(await service.refundVerification('123', 1500)).toEqual({ id: '99', state: 'submitted' });
    expect(await service.verificationRefundStatus('99')).toMatchObject({
      amount: 1500,
      status: 'completed',
      tx_id: 123,
    });
    expect((global.fetch as jest.Mock).mock.calls[1][0]).toBe(
      'https://api.flutterwave.com/v3/refunds/99',
    );
  });
});
