import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

// Mock config FIRST
vi.mock('../../shared/config.ts', () => ({
  env: {
    JWT_SECRET: 'test-jwt-secret-this-is-long-enough-for-32-chars-requirement',
    JWT_REFRESH_SECRET: 'test-jwt-refresh-secret-this-is-long-enough-for-32-chars',
    DATABASE_URL: 'postgresql://test:test@localhost:5432/test_db',
    NODE_ENV: 'test',
    WHATSAPP_PHONE_ID: '123456',
    WHATSAPP_ACCESS_TOKEN: 'token',
  },
}));

// Mock logger
vi.mock('../utils/logger', () => {
  class MockLogger {
    debug = vi.fn();
    warn = vi.fn();
    error = vi.fn();
    info = vi.fn();
  }
  const defaultLogger = new MockLogger();
  return { 
    Logger: MockLogger,
    logger: defaultLogger,
    requestLogger: vi.fn(),
  };
});

// Mock database
vi.mock('../db', () => {
  return {
    db: {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(() => Promise.resolve([])),
          })),
          limit: vi.fn(() => Promise.resolve([])),
        })),
      })),
    },
  };
});

vi.mock('../services/redis', () => ({
  redis: {
    waitUntilReady: vi.fn().mockResolvedValue(true),
    get: vi.fn(),
    set: vi.fn(),
    delete: vi.fn(),
    exists: vi.fn(),
  },
}));

import { redis } from '../services/redis';
import { otpService } from '../services/otpService';
import { EmailService } from '../services/emailService';

describe('OTP service security hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = 'test';
    delete process.env.ALLOW_TEST_OTP;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    delete process.env.ALLOW_TEST_OTP;
  });

  it('does not expose OTP values in logs during failed verification', async () => {
    const storedOtp = '123456';
    vi.mocked(redis.get).mockResolvedValueOnce(JSON.stringify({
      otp: storedOtp,
      expiresAt: Date.now() + 300000,
      password: 'secret-password',
      attempts: 0,
    }));

    const result = await otpService.verifyOTP('user-1', '000000');

    expect(result.valid).toBe(false);
    expect(result.error).toBe('Invalid OTP');

    const logOutput = vi.mocked(console.log).mock.calls.flat().join(' ');
    expect(logOutput).not.toContain(storedOtp);
    expect(logOutput).not.toContain('000000');
  });

  it('does not allow the test OTP bypass in production even when ALLOW_TEST_OTP is enabled', async () => {
    process.env.NODE_ENV = 'production';
    process.env.ALLOW_TEST_OTP = 'true';

    vi.mocked(redis.get).mockResolvedValueOnce(JSON.stringify({
      otp: '123456',
      expiresAt: Date.now() + 300000,
      password: 'secret-password',
      attempts: 0,
    }));

    const result = await otpService.verifyOTP('user-1', '000000');

    expect(result.valid).toBe(false);
    expect(result.error).toBe('Invalid OTP');
  });

  it('sends OTP through WhatsApp when requested', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });

    vi.stubGlobal('fetch', fetchMock);
    process.env.WHATSAPP_PHONE_ID = '123456';
    process.env.WHATSAPP_ACCESS_TOKEN = 'token';

    await otpService.sendWhatsAppOTP('+254712345678', '123456');

    expect(fetchMock).toHaveBeenCalled();
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toContain('/messages');
    expect(options).toMatchObject({ method: 'POST' });
    const body = JSON.parse(options.body as string);
    expect(body.to).toBe('+254712345678');
    expect(body.text.body).toContain('123456');
  });

  it('sends Kenyan SMS OTP through Africa’s Talking when configured', async () => {
    process.env.AFRICAS_TALKING_API_KEY = 'test-api-key';
    process.env.AFRICAS_TALKING_USERNAME = 'test-user';
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_PHONE_NUMBER;

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        SMSMessageData: {
          Recipients: [{ status: 'Success', statusCode: 101 }],
        },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await otpService.sendSMSOTP('+254712345678', '123456');

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toContain('africastalking.com');
  });

  it('sends SMS OTP through Twilio when configured', async () => {
    delete process.env.AFRICAS_TALKING_API_KEY;
    delete process.env.AFRICAS_TALKING_USERNAME;
    process.env.TWILIO_ACCOUNT_SID = 'test-sid';
    process.env.TWILIO_AUTH_TOKEN = 'test-token';
    process.env.TWILIO_PHONE_NUMBER = '+15005550006';

    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    await otpService.sendSMSOTP('+15551234567', '123456');

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toContain('api.twilio.com');
  });

  it('allows the development bypass only when Redis contains pending registration data', async () => {
    process.env.NODE_ENV = 'development';
    process.env.ALLOW_TEST_OTP = 'true';
    vi.mocked(redis.get).mockResolvedValueOnce(JSON.stringify({
      otp: '123456',
      expiresAt: Date.now() + 300000,
      password: 'stored-password-hash',
      attempts: 0,
    }));

    const result = await otpService.verifyOTP('member@example.com', '000000');

    expect(result.valid).toBe(true);
    expect(result.password).toBe('stored-password-hash');
  });

  it('does not attempt placeholder SMTP delivery in development', async () => {
    process.env.NODE_ENV = 'development';
    vi.stubEnv('SENDGRID_API_KEY', '');
    vi.stubEnv('EMAIL_HOST', 'localhost');
    vi.stubEnv('EMAIL_USER', 'mtaadao@gmail.com');
    vi.stubEnv('EMAIL_PASS', '');

    const sendEmail = vi.spyOn(EmailService, 'send');

    await expect(otpService.sendEmailOTP('member@example.com', '123456')).resolves.toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('allows email OTP registration in development without a configured provider', async () => {
    process.env.NODE_ENV = 'development';
    for (const key of [
      'SENDGRID_API_KEY',
      'EMAIL_HOST',
      'SMTP_HOST',
      'EMAIL_USER',
      'SMTP_USER',
    ]) {
      vi.stubEnv(key, '');
    }

    const sendEmail = vi.spyOn(EmailService, 'send');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(otpService.sendEmailOTP('member@example.com', '123456')).resolves.toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
