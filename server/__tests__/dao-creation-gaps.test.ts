import { describe, expect, test, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { Wallet } from 'ethers';
import { v4 as uuidv4 } from 'uuid';
import type { Request, Response } from 'express';
import { db } from '../db';
import { daoCreationTracker, daoInvitations, daoMemberships, daos, multisigSigners, multisigWallets, users, vaults, wallets, daoTreasuryDeployments } from '../../shared/schema';
import { daoDeployHandler } from '../api/dao_deploy';
import { updateWalletAddressHandler, walletChallengeHandler } from '../api/user_profile';

async function makeUser(extra: Record<string, unknown> = {}) {
  const id = uuidv4();
  await db.insert(users).values({ id, username: `u-${id}`, password: 'x', phoneVerified: true, ...extra } as any);
  return id;
}

function fakeRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

async function deploy(userId: string, body: Record<string, unknown>, internalDaoSpawnReference?: string) {
  const res = fakeRes();
  await daoDeployHandler({
    body,
    user: { id: userId },
    headers: {},
    internalDaoSpawnReference,
  } as unknown as Request, res as Response);
  return { status: res.status.mock.calls[0]?.[0] as number, body: res.json.mock.calls[0]?.[0] };
}

const randomPhone = () => `2547${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const daoBody = (extra: Record<string, unknown>) => ({
  daoData: { name: `Chama ${uuidv4()}`, daoType: 'community' },
  ...extra,
});

async function linkWallet(userId: string, wallet: Wallet) {
  const address = wallet.address.toLowerCase();
  const cres = fakeRes();
  await walletChallengeHandler({ user: { userId }, query: { address } } as any, cres);
  const message = cres.json.mock.calls[0][0].data.message as string;
  const signature = await wallet.signMessage(message);
  return { address, message, signature };
}

describe('wallet ownership', () => {
  test('linking needs a valid signature, and it can only be used once', async () => {
    const user = await makeUser();
    const wallet = Wallet.createRandom();
    const { address, signature } = await linkWallet(user, wallet);

    await expect(updateWalletAddressHandler({ user: { userId: user }, body: { walletAddress: address } } as any, fakeRes()))
      .rejects.toThrow(/signature/i);
    const other = Wallet.createRandom();
    const bad = await other.signMessage('anything');
    await expect(updateWalletAddressHandler({ user: { userId: user }, body: { walletAddress: address, signature: bad } } as any, fakeRes()))
      .rejects.toThrow();

    const ok = fakeRes();
    await updateWalletAddressHandler({ user: { userId: user }, body: { walletAddress: address, signature } } as any, ok);
    const [row] = await db.select().from(users).where(eq(users.id, user));
    expect(row.walletAddress).toBe(address);
    expect(row.walletVerifiedAt).toBeTruthy();

    await expect(updateWalletAddressHandler({ user: { userId: user }, body: { walletAddress: address, signature } } as any, fakeRes()))
      .rejects.toThrow(/challenge/i);
  });

  test("another user's challenge signature does not link the wallet to a different account", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const wallet = Wallet.createRandom();
    const { address, signature } = await linkWallet(a, wallet);
    await expect(updateWalletAddressHandler({ user: { id: b }, body: { walletAddress: address, signature } } as any, fakeRes()))
      .rejects.toThrow();
  });

  test('an unverified wallet cannot be used to add someone to a DAO; a verified one can', async () => {
    const founder = await makeUser();
    const wallet = Wallet.createRandom();
    const address = wallet.address.toLowerCase();
    const claimant = await makeUser({ walletAddress: address });
    const elder = await makeUser({ phone: randomPhone() });

    const unverified = await deploy(founder, daoBody({ selectedElders: [elder], invitedMembers: [address] }));
    expect(unverified.status).toBe(400);
    expect(unverified.body.error).toMatch(/verified/);

    await db.update(users).set({ walletVerifiedAt: new Date() } as any).where(eq(users.id, claimant));
    const verified = await deploy(founder, daoBody({ selectedElders: [elder], invitedMembers: [address] }));
    expect(verified.status).toBe(201);
    const rows = await db.select().from(daoMemberships).where(eq(daoMemberships.daoId, verified.body.daoId));
    expect(rows.some((r) => r.userId === claimant)).toBe(true);
  });
});

describe('inviting people without accounts', () => {
  test('a member given by an unregistered phone or email gets an invitation, not an error', async () => {
    const founder = await makeUser();
    const elder = await makeUser();
    const phone = `+${randomPhone()}`;
    const email = `new-${uuidv4()}@example.com`;
    const result = await deploy(founder, daoBody({ selectedElders: [elder], invitedMembers: [phone, email] }));
    expect(result.status).toBe(201);
    const invites = await db.select().from(daoInvitations).where(eq(daoInvitations.daoId, result.body.daoId));
    expect(invites.map((i) => i.invitedPhone || i.invitedEmail).sort()).toEqual([email, phone].sort());
    expect(invites.every((i) => i.role === 'member' && i.status === 'pending' && i.invitedBy === founder)).toBe(true);
  });

  test('a registered and an unregistered member produce the same response shape', async () => {
    const founder = await makeUser();
    const secondFounder = await makeUser();
    const elder = await makeUser();
    const phone = randomPhone();
    await makeUser({ phone });
    const known = await deploy(founder, daoBody({ selectedElders: [elder], invitedMembers: [`+${phone}`] }));
    const unknown = await deploy(secondFounder, daoBody({ selectedElders: [elder], invitedMembers: [`+${randomPhone()}`] }));
    expect(known.status).toBe(unknown.status);
    expect(Object.keys(known.body).sort()).toEqual(Object.keys(unknown.body).sort());
  });

  test('creation attempts are rate limited per founder', async () => {
    const founder = await makeUser();
    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await deploy(founder, daoBody({ selectedElders: ['nobody-' + i] }))).status;
    }
    expect(last).toBe(429);
  });
});

describe('creation is all or nothing', () => {
  test('a created DAO has its vault, wallet, multisig and signers', async () => {
    const founder = await makeUser();
    const elder = await makeUser();
    const result = await deploy(founder, daoBody({ selectedElders: [elder] }));
    expect(result.status).toBe(201);
    const id = result.body.daoId;
    expect(await db.select().from(vaults).where(eq(vaults.daoId, id))).toHaveLength(1);
    // The treasury belongs to the DAO; the founder gets no wallets row for it.
    expect(await db.select().from(wallets).where(eq(wallets.daoId, id))).toHaveLength(0);
    const [treasury] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, id));
    expect(treasury.status).toBe('not_deployed');
    expect(treasury.address).toBeNull();
    expect(treasury.controlType).toBe('application_approval');
    const [ms] = await db.select().from(multisigWallets).where(eq(multisigWallets.daoId, id));
    const signers = await db.select().from(multisigSigners).where(eq(multisigSigners.multisigWalletId, ms.id));
    expect(signers.map((s) => s.userId).sort()).toEqual([founder, elder].sort());
    const creationRecords = await db.select().from(daoCreationTracker).where(eq(daoCreationTracker.daoId, id));
    expect(creationRecords).toHaveLength(1);
    expect(creationRecords[0].userId).toBe(founder);
  });

  test('unverified founder cannot bypass eligibility through the deployment API', async () => {
    const founder = await makeUser({ phoneVerified: false, walletAddress: null });
    const elder = await makeUser();
    const body = daoBody({ selectedElders: [elder] });

    const result = await deploy(founder, body);

    expect(result.status).toBe(403);
    expect(result.body.code).toBe('dao_creation_ineligible');
    expect(await db.select().from(daos).where(eq(daos.name, (body.daoData as any).name))).toHaveLength(0);
    expect(await db.select().from(daoCreationTracker).where(eq(daoCreationTracker.userId, founder))).toHaveLength(0);
  });

  test('payment-saga retries return the existing DAO without duplicating its creation record', async () => {
    const founder = await makeUser();
    const elder = await makeUser();
    const body = daoBody({ selectedElders: [elder] });
    const spawnReference = `payment-reference-${uuidv4()}`;

    const first = await deploy(founder, body, spawnReference);
    expect(await db.select().from(daoCreationTracker).where(and(
      eq(daoCreationTracker.userId, founder),
      eq(daoCreationTracker.spawnReference, spawnReference),
    ))).toHaveLength(1);
    const retry = await deploy(founder, body, spawnReference);

    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(retry.status, JSON.stringify(retry.body)).toBe(201);
    expect(retry.body.daoId).toBe(first.body.daoId);
    expect(await db.select().from(daoCreationTracker).where(eq(daoCreationTracker.daoId, first.body.daoId))).toHaveLength(1);
  });

  test('a name clash is rejected before anything is written', async () => {
    const founder = await makeUser();
    const elder = await makeUser();
    const body = daoBody({ selectedElders: [elder] });
    expect((await deploy(founder, body)).status).toBe(201);
    const again = await deploy(founder, body);
    expect(again.status).toBe(409);
    const same = await db.select().from(daos).where(eq(daos.name, (body.daoData as any).name));
    expect(same).toHaveLength(1);
  });
});
