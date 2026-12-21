/**
 * Live rotation, platform side: member standing after missed contributions, and the indexer that follows
 * the rotation module's events. The chain is faked here; the module itself is tested on a real chain in
 * chama-rotation-module.contract.test.ts.
 */
import { beforeAll, describe, expect, test } from 'vitest';
import { ethers } from 'ethers';
import { and, eq } from 'drizzle-orm';
import { db } from '../db';
import { daoMemberships, daoMemberMisses, daoMemberStanding, daos, rotationLiveEvents, users } from '../../shared/schema';
import {
  MISS_LIMIT, StandingError, applySkips, assertElderEligible, assertNotRestricted, recordMiss, restoreStanding,
} from '../services/memberStandingService';
import { signerHealth } from '../services/treasurySignerChangeService';
import { syncLiveRotation, planRotation, moduleAddress, ROTATION_CONFIRMATIONS, type ModuleEvent, type RotationChain } from '../services/liveRotationService';
import { seedDao, seedUser, wallet } from './helpers/treasuryTestKit';

const cs = (a: string) => ethers.getAddress(a);
const TREASURY = cs(wallet());
const MODULE = cs(wallet());
let n = 0;
// unique per run: the event table is keyed on (tx hash, log index) and the test database persists
const RUN = ethers.hexlify(ethers.randomBytes(16)).slice(2);
const tx = () => '0x' + RUN + (++n).toString(16).padStart(32, '0');

describe('rotation module address configuration', () => {
  test('uses the canonical rotation address when the Chama-specific alias is unset', () => {
    const previousChamaAddress = process.env.CHAMA_ROTATION_MODULE_ADDRESS;
    const previousRotationAddress = process.env.ROTATION_MODULE_ADDRESS;
    delete process.env.CHAMA_ROTATION_MODULE_ADDRESS;
    process.env.ROTATION_MODULE_ADDRESS = MODULE;

    try {
      expect(moduleAddress()).toBe(MODULE);
    } finally {
      if (previousChamaAddress === undefined) delete process.env.CHAMA_ROTATION_MODULE_ADDRESS;
      else process.env.CHAMA_ROTATION_MODULE_ADDRESS = previousChamaAddress;
      if (previousRotationAddress === undefined) delete process.env.ROTATION_MODULE_ADDRESS;
      else process.env.ROTATION_MODULE_ADDRESS = previousRotationAddress;
    }
  });
});

async function memberWithRole(daoId: string, role: 'elder' | 'member') {
  const address = cs(wallet());
  const userId = await seedUser(address);
  await db.insert(daoMemberships).values({ userId, daoId, role, status: 'approved', isElder: role === 'elder' } as any);
  return { userId, address };
}

describe('member standing after missed contributions', () => {
  test('a first miss is only counted; the second restricts, demotes an elder and moves them last', async () => {
    const { daoId } = await seedDao();
    const e = await memberWithRole(daoId, 'elder');
    expect(MISS_LIMIT).toBe(2);
    const a = await recordMiss({ daoId, userId: e.userId, treasury: TREASURY, cycle: 1, txHash: tx() });
    expect(a).toEqual({ counted: true, restricted: false });
    await assertNotRestricted(daoId, e.userId);
    const b = await recordMiss({ daoId, userId: e.userId, treasury: TREASURY, cycle: 2, txHash: tx() });
    expect(b.restricted).toBe(true);
    await expect(assertNotRestricted(daoId, e.userId)).rejects.toMatchObject({ code: 'RESTRICTED' });
    await expect(assertElderEligible(daoId, e.userId)).rejects.toBeInstanceOf(StandingError);
    const [m] = await db.select().from(daoMemberships).where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, e.userId)));
    expect(m.role).toBe('member');
    expect(m.isElder).toBe(false);
    const [s] = await db.select().from(daoMemberStanding).where(and(eq(daoMemberStanding.daoId, daoId), eq(daoMemberStanding.userId, e.userId)));
    expect(s.skipNextRotation).toBe(true);
    expect(s.demotedFrom).toBe('elder');
  });

  test('the same on-chain miss never counts twice', async () => {
    const { daoId } = await seedDao();
    const m = await memberWithRole(daoId, 'member');
    const h = tx();
    await recordMiss({ daoId, userId: m.userId, treasury: TREASURY, cycle: 1, txHash: h });
    const again = await recordMiss({ daoId, userId: m.userId, treasury: TREASURY, cycle: 1, txHash: h });
    expect(again.counted).toBe(false);
    const rows = await db.select().from(daoMemberMisses).where(eq(daoMemberMisses.userId, m.userId));
    expect(rows).toHaveLength(1);
  });

  test('an ordinary member is restricted too but nothing is taken from an admin', async () => {
    const { daoId, founder } = await seedDao();
    await recordMiss({ daoId, userId: founder, treasury: TREASURY, cycle: 1, txHash: tx() });
    await recordMiss({ daoId, userId: founder, treasury: TREASURY, cycle: 2, txHash: tx() });
    const [m] = await db.select().from(daoMemberships).where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, founder)));
    expect(m.role).toBe('admin');
  });

  test('restoring needs another officer and a reason; elder status is not given back; new misses count afresh', async () => {
    const { daoId, officers } = await seedDao({ officers: 1 });
    const e = await memberWithRole(daoId, 'elder');
    await recordMiss({ daoId, userId: e.userId, treasury: TREASURY, cycle: 1, txHash: tx() });
    await recordMiss({ daoId, userId: e.userId, treasury: TREASURY, cycle: 2, txHash: tx() });
    await expect(restoreStanding({ daoId, userId: e.userId, byUserId: e.userId, note: 'let me back in please' })).rejects.toMatchObject({ code: 'SELF_RESTORE' });
    await expect(restoreStanding({ daoId, userId: e.userId, byUserId: officers[0], note: 'short' })).rejects.toMatchObject({ code: 'BAD_NOTE' });
    const plain = await memberWithRole(daoId, 'member');
    await expect(restoreStanding({ daoId, userId: e.userId, byUserId: plain.userId, note: 'a plain member cannot do this' })).rejects.toMatchObject({ code: 'NOT_AUTHORISED' });
    const row = await restoreStanding({ daoId, userId: e.userId, byUserId: officers[0], note: 'paid the missed amounts offline' });
    expect(row.restricted).toBe(false);
    await assertNotRestricted(daoId, e.userId);
    await expect(assertElderEligible(daoId, e.userId)).rejects.toMatchObject({ code: expect.any(String) }); // elder block still runs
    const [m] = await db.select().from(daoMemberships).where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, e.userId)));
    expect(m.isElder).toBe(false);
    // one fresh miss after the restore is not enough
    const r = await recordMiss({ daoId, userId: e.userId, treasury: TREASURY, cycle: 3, txHash: tx(), now: new Date(Date.now() + 1000) });
    expect(r.restricted).toBe(false);
  });

  test('skipped members go to the end and the rest keep their order', () => {
    const o = ['a', 'b', 'c', 'd'].map((userId) => ({ userId }));
    expect(applySkips(o, new Set(['b'])).map((x) => x.userId)).toEqual(['a', 'c', 'd', 'b']);
    expect(applySkips(o, new Set()).map((x) => x.userId)).toEqual(['a', 'b', 'c', 'd']);
  });

  test('a restricted elder is not offered as a replacement signer, a good one is', async () => {
    const { daoId } = await seedDao({ deployment: { chainId: 42220, address: TREASURY } });
    const bad = await memberWithRole(daoId, 'elder');
    const good = await memberWithRole(daoId, 'elder');
    await db.insert(daoMemberStanding).values({ daoId, userId: bad.userId, restricted: true, missedTotal: 2 } as any);
    const chain: any = { chainId: async () => 42220, treasuryMode: async () => 'live_vault', signers: async () => [cs(wallet()), cs(wallet()), cs(wallet())], threshold: async () => 2 };
    const h: any = await signerHealth(daoId, chain);
    const offered = JSON.stringify(h.replacements);
    expect(offered).toContain(good.userId);
    expect(offered).not.toContain(bad.userId);
  });
});

// ---------------------------------------------------------------------------
function fakeChain(events: ModuleEvent[], head: number, order: string[] = [], decimals = 18): RotationChain {
  const unused = async () => { throw new Error('not used'); };
  return {
    chainId: async () => 42220, head: async () => head,
    events: async (_m, _t, from, to) => events.filter((e) => e.blockNumber >= from && e.blockNumber <= to),
    order: async () => order,
    rotation: unused as any, cycleView: unused as any, credit: unused as any, hasPaid: unused as any, missed: unused as any,
    moduleApproved: async () => true, treasuryMode: async () => 'live_vault', depositFeeBps: async () => 30, decimals: async () => decimals,
    encode: () => '0x',
  };
}
const ev = (name: string, blockNumber: number, args: Record<string, string | number>, logIndex = 0): ModuleEvent => ({ name, blockNumber, logIndex, txHash: tx(), args });

describe('following the module on chain', () => {
  beforeAll(() => { process.env.CHAMA_ROTATION_MODULE_ADDRESS = MODULE; });

  async function liveDao() {
    const addr = cs(wallet());
    const d = await seedDao({ daoType: 'merryGoRound', deployment: { chainId: 42220, address: addr } });
    const a = await memberWithRole(d.daoId, 'member');
    const b = await memberWithRole(d.daoId, 'member');
    return { ...d, addr, a, b };
  }

  test('events are indexed once, cycle counters follow the chain, and a miss is applied', async () => {
    const d = await liveDao();
    const events = [
      ev('RotationStarted', 10, { treasury: d.addr, members: 3, contribution: '1000', cycleSeconds: 86400, startedAt: 1 }),
      ev('CycleDistributed', 20, { treasury: d.addr, cycle: 1, recipient: d.a.address, amount: '3000', paidMembers: 2, members: 3 }),
      ev('ContributionMissed', 20, { treasury: d.addr, cycle: 1, member: d.b.address, totalMissed: 1 }, 1),
    ];
    const chain = fakeChain(events, 20 + ROTATION_CONFIRMATIONS);
    const first = await syncLiveRotation(d.daoId, chain);
    expect(first.applied).toBe(3);
    const [dao] = await db.select().from(daos).where(eq(daos.id, d.daoId));
    expect(dao.currentRotationCycle).toBe(1);
    expect(dao.totalRotationCycles).toBe(3);
    const second = await syncLiveRotation(d.daoId, chain);
    expect(second.applied).toBe(0);
    const rows = await db.select().from(rotationLiveEvents).where(eq(rotationLiveEvents.daoId, d.daoId));
    expect(rows).toHaveLength(3);
    const misses = await db.select().from(daoMemberMisses).where(eq(daoMemberMisses.userId, d.b.userId));
    expect(misses).toHaveLength(1);
  });

  test('events not yet buried under enough blocks are left for later', async () => {
    const d = await liveDao();
    const e = ev('CycleDistributed', 50, { treasury: d.addr, cycle: 1, recipient: d.a.address, amount: '1', paidMembers: 1, members: 1 });
    const early = await syncLiveRotation(d.daoId, fakeChain([e], 50 + ROTATION_CONFIRMATIONS - 1));
    expect(early.applied).toBe(0);
    const later = await syncLiveRotation(d.daoId, fakeChain([e], 50 + ROTATION_CONFIRMATIONS));
    expect(later.applied).toBe(1);
  });

  test('a wallet that belongs to nobody in the DAO is recorded but changes nobody\'s standing', async () => {
    const d = await liveDao();
    const stranger = cs(wallet());
    await syncLiveRotation(d.daoId, fakeChain([ev('ContributionMissed', 5, { treasury: d.addr, cycle: 1, member: stranger, totalMissed: 1 })], 5 + ROTATION_CONFIRMATIONS));
    const rows = await db.select().from(daoMemberMisses).where(eq(daoMemberMisses.daoId, d.daoId));
    expect(rows).toHaveLength(0);
  });

  test('a chain id that is not the treasury\'s is refused', async () => {
    const d = await liveDao();
    const c = fakeChain([], 100); c.chainId = async () => 1;
    await expect(syncLiveRotation(d.daoId, c)).rejects.toMatchObject({ code: 'WRONG_CHAIN' });
  });

  test('the plan puts a skipped member last, needs wallets, and sizes the deposit for the fee', async () => {
    const d = await liveDao();
    await db.insert(daoMemberStanding).values({ daoId: d.daoId, userId: d.a.userId, skipNextRotation: true } as any);
    await db.update(daos).set({ rotationFrequency: 'weekly' } as any).where(eq(daos.id, d.daoId));
    const chain = fakeChain([], 1);
    const plan = await planRotation(d.daoId, { contribution: '100' }, chain);
    const mine = plan.order.map((o) => o.userId);
    expect(mine[mine.length - 1]).toBe(d.a.userId);
    // net of a 0.30% fee: depositing 100 would credit less than 100
    expect(Number(plan.depositNeeded)).toBeGreaterThan(100);
    expect(Number(plan.depositNeeded)).toBeLessThan(100.5);
    // the founder and the first officer have no wallet -> not ready
    expect(plan.problems.join(' ')).toMatch(/no verified wallet/);
    expect(plan.setup).toBeNull();
  });

  test('with a 6-decimal asset the contribution and deposit are sized in 6 decimals, and finer amounts are refused', async () => {
    const d = await liveDao();
    await db.update(daos).set({ rotationFrequency: 'weekly' } as any).where(eq(daos.id, d.daoId));
    const chain = fakeChain([], 1, [], 6);
    const plan = await planRotation(d.daoId, { contribution: '25.5' }, chain);
    expect(plan.decimals).toBe(6);
    expect(plan.contribution).toBe('25.5');
    expect(Number(plan.depositNeeded)).toBeGreaterThan(25.5);
    expect(plan.depositNeeded.split('.')[1].length).toBeLessThanOrEqual(6);
    const fine = await planRotation(d.daoId, { contribution: '25.1234567' }, chain);
    expect(fine.problems.join(' ')).toMatch(/at most 6 decimal places/);
    expect(fine.setup).toBeNull();
  });

  test('event amounts are recorded in the treasury token\'s decimals', async () => {
    const d = await liveDao();
    const e = ev('CycleDistributed', 7, { treasury: d.addr, cycle: 1, recipient: d.a.address, amount: '12500000', paidMembers: 2, members: 2 });
    await syncLiveRotation(d.daoId, fakeChain([e], 7 + ROTATION_CONFIRMATIONS, [], 6));
    const [row] = await db.select().from(rotationLiveEvents).where(eq(rotationLiveEvents.daoId, d.daoId));
    expect(Number(row.amount)).toBe(12.5); // the column is fixed-scale numeric; the value is what matters
  });
});
