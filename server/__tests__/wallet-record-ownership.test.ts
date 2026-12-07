import { describe, expect, test, vi } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import type { NextFunction, Request, Response } from 'express';
import { db } from '../db';
import { daos, users, wallets } from '../../shared/schema';
import { recordOwnershipGuard } from '../middleware/walletValidation';

async function makeUser() {
  const id = uuidv4();
  await db.insert(users).values({ id, username: `u-${id}`, password: 'x' } as any);
  return id;
}

async function run(kind: 'wallet' | 'account', userId: string | null, walletId: string) {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  const next = vi.fn();
  const req = { params: { walletId }, user: userId ? { id: userId } : undefined, ip: '127.0.0.1' } as unknown as Request;
  await recordOwnershipGuard(kind)(req, res as Response, next as NextFunction);
  return { status: res.status.mock.calls[0]?.[0] as number | undefined, next: next.mock.calls.length > 0 };
}

async function makeWallet(userId: string, extra: Record<string, unknown> = {}) {
  const id = uuidv4();
  await db.insert(wallets).values({ id, userId, currency: 'USDC', address: `0x${id.replace(/-/g, '')}${'0'.repeat(8)}`, walletType: 'personal', ...extra } as any);
  return id;
}

describe('recordOwnershipGuard', () => {
  test('the owner passes; someone else and a missing id both get 404', async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const wallet = await makeWallet(owner);

    expect((await run('wallet', owner, wallet)).next).toBe(true);
    expect((await run('wallet', other, wallet)).status).toBe(404);
    expect((await run('wallet', owner, uuidv4())).status).toBe(404);
  });

  test('a user id supplied in the request is not trusted', async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const wallet = await makeWallet(owner);
    const res: any = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
    const next = vi.fn();
    const req = { params: { walletId: wallet, userId: owner }, body: { userId: owner }, user: { id: other }, ip: 'x' } as unknown as Request;
    await recordOwnershipGuard('wallet')(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(404);
  });

  test('unauthenticated requests get 401 and malformed ids get 400', async () => {
    expect((await run('wallet', null, uuidv4())).status).toBe(401);
    const owner = await makeUser();
    expect((await run('wallet', owner, 'not-a-uuid')).status).toBe(400);
  });

  test('a DAO wallet row is never reachable as a personal wallet, even by its recorded owner', async () => {
    const founder = await makeUser();
    const [dao] = await db.insert(daos).values({ name: `Chama ${uuidv4()}`, description: 'x', founderId: founder, creatorId: founder } as any).returning();
    const daoWallet = await makeWallet(founder, { daoId: dao.id, walletType: 'dao' });
    expect((await run('wallet', founder, daoWallet)).status).toBe(404);
  });
});
