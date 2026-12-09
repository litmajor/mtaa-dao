import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../storage', () => ({
  db: {
    select: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock('../auth', () => ({
  generateTokens: vi.fn(() => ({ accessToken: 'access-token', refreshToken: 'refresh-token' })),
  verifyPassword: vi.fn(async () => true),
}));

vi.mock('../services/redis', () => ({
  redis: {
    get: vi.fn(async () => null),
    delete: vi.fn(async () => undefined),
  },
}));

import { db } from '../storage';
import { generateTokens, verifyPassword } from '../auth';
import { redis } from '../services/redis';
import { authLoginHandler } from '../api/auth_login';

describe('authLoginHandler', () => {
  const user = {
    id: 'user-1',
    name: 'Test User',
    username: 'test-user',
    password: 'password-hash',
    email: 'user@example.test',
    phone: null,
    emailVerified: true,
    phoneVerified: false,
    firstName: 'Test',
    lastName: 'User',
    profileImageUrl: null,
    referralCode: null,
    walletAddress: null,
    bio: null,
    location: null,
    website: null,
    lastLoginAt: null,
    reputationScore: '0',
    roles: 'member',
    totalContributions: '0',
    isBanned: false,
    banReason: null,
    isSuperUser: false,
    darkMode: false,
    joinedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    isActive: true,
    isEmailVerified: true,
    isPhoneVerified: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(redis.get).mockResolvedValue(null);
    vi.mocked(redis.delete).mockResolvedValue(undefined);
    vi.mocked(verifyPassword).mockResolvedValue(true);
    vi.mocked(generateTokens).mockReturnValue({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
    });

    vi.mocked(db.select).mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([user]),
        }),
      }),
    } as never);
    vi.mocked(db.update).mockReturnValue({
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue(undefined),
      }),
    } as never);
  });

  it('authenticates with the projected user columns and sets session cookies', async () => {
    const response = {
      cookie: vi.fn(),
      json: vi.fn(),
      status: vi.fn().mockReturnThis(),
    };

    await authLoginHandler({
      body: { email: 'user@example.test', password: 'correct-password' },
      ip: '127.0.0.1',
    } as any, response as any);

    const projection = vi.mocked(db.select).mock.calls[0][0] as Record<string, unknown>;
    expect(Object.keys(projection)).toEqual(expect.arrayContaining([
      'id',
      'password',
      'walletAddress',
      'isEmailVerified',
      'isPhoneVerified',
    ]));
    expect(projection).not.toHaveProperty('totalContributions');
    expect(projection).not.toHaveProperty('lastLoginAt');
    expect(projection).not.toHaveProperty('isActive');
    expect(vi.mocked(db.select).mock.calls[0][0]).toBeDefined();
    expect(vi.mocked(verifyPassword)).toHaveBeenCalledWith('correct-password', user.password);
    expect(vi.mocked(generateTokens)).toHaveBeenCalledWith(expect.objectContaining({
      sub: user.id,
      email: user.email,
      role: user.roles,
    }));
    expect(response.cookie).toHaveBeenCalledTimes(3);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      data: expect.objectContaining({
        user: expect.objectContaining({ id: user.id, email: user.email }),
        csrfToken: expect.any(String),
      }),
    }));
  });
});
