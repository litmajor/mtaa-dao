import { describe, expect, test, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import type { Request, Response } from 'express';
import { db } from '../db';
import { daos, daoMemberships, daoTreasuryDeployments, users } from '../../shared/schema';
import { daoDeployHandler } from '../api/dao_deploy';
import { phoneCandidates } from '../utils/resolveUserRef';

async function makeUser(extra: Record<string, unknown> = {}) {
  const id = uuidv4();
  await db.insert(users).values({ id, username: `u-${id}`, password: 'x', phoneVerified: true, ...extra } as any);
  return id;
}

async function deploy(userId: string | undefined, body: Record<string, unknown>) {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  await daoDeployHandler(
    { body, user: userId ? { id: userId } : undefined, headers: {} } as unknown as Request,
    res as Response,
  );
  return { status: res.status.mock.calls[0]?.[0] as number, body: res.json.mock.calls[0]?.[0] };
}

const randomPhone = () => `2547${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

describe('DAO creation: founder identity', () => {
  test('a founder without a wallet becomes the admin; elders can be added by phone', async () => {
    const founder = await makeUser();
    const phone = randomPhone();
    const elder = await makeUser({ phone });
    const name = `Chama ${uuidv4()}`;

    const result = await deploy(founder, {
      daoData: { name, daoType: 'merryGoRound', rotationContributionAmountKes: 1000 },
      selectedElders: [`+${phone}`],
    });

    expect(result.status).toBe(201);
    const [dao] = await db.select().from(daos).where(eq(daos.id, result.body.daoId));
    expect(dao.creatorId).toBe(founder);
    expect(dao.founderId).toBe(founder);
    expect(dao.treasurySigners).toEqual([founder, elder]);
    const rows = await db.select().from(daoMemberships).where(eq(daoMemberships.daoId, dao.id));
    expect(rows.find((r) => r.userId === founder)).toMatchObject({ role: 'admin', status: 'approved' });
    expect(rows.find((r) => r.userId === elder)).toMatchObject({ role: 'elder', status: 'pending' });
  });

  test('founderWallet in the request cannot make someone else the founder', async () => {
    const wallet = `0x${uuidv4().replace(/-/g, '')}00000000`;
    const victim = await makeUser({ walletAddress: wallet });
    const caller = await makeUser();
    const elder = await makeUser();

    const result = await deploy(caller, {
      daoData: { name: `Chama ${uuidv4()}`, daoType: 'community' },
      founderWallet: wallet,
      selectedElders: [elder],
    });

    expect(result.status).toBe(201);
    const rows = await db.select().from(daoMemberships).where(eq(daoMemberships.daoId, result.body.daoId));
    expect(rows.some((r) => r.userId === victim)).toBe(false);
    expect(rows.find((r) => r.userId === caller)?.role).toBe('admin');
  });

  test('an unknown elder rejects the request and leaves no DAO behind', async () => {
    const founder = await makeUser();
    const name = `Chama ${uuidv4()}`;

    const result = await deploy(founder, {
      daoData: { name, daoType: 'community' },
      selectedElders: ['+254799999999999'],
    });

    expect(result.status).toBe(400);
    expect(await db.select().from(daos).where(eq(daos.name, name))).toHaveLength(0);
  });

  test('the founder listed as their own elder does not count as an elder', async () => {
    const founder = await makeUser();
    const result = await deploy(founder, {
      daoData: { name: `Chama ${uuidv4()}`, daoType: 'community' },
      selectedElders: [founder],
    });
    expect(result.status).toBe(400);
  });

  test('requires a signed-in user', async () => {
    const result = await deploy(undefined, {
      daoData: { name: `Chama ${uuidv4()}`, daoType: 'community' },
      selectedElders: [uuidv4()],
    });
    expect(result.status).toBe(401);
  });

  test('matches local and international spellings of a Kenyan number', () => {
    expect(phoneCandidates('0712 345 678')).toContain('254712345678');
    expect(phoneCandidates('+254712345678')).toContain('0712345678');
  });

  test('a treasury address supplied by the client is rejected', async () => {
    const founder = await makeUser();
    const elder = await makeUser();
    const name = `Chama ${uuidv4()}`;
    const result = await deploy(founder, {
      daoData: { name, daoType: 'community' },
      selectedElders: [elder],
      multisig: { contractAddress: '0x1111111111111111111111111111111111111111' },
    });
    expect(result.status).toBe(400);
    expect(await db.select().from(daos).where(eq(daos.name, name))).toHaveLength(0);
  });

  test('without a factory the treasury stays not_deployed; with one and verified signers it is pending, never deployed', async () => {
    const mkVerified = () => makeUser({ walletAddress: `0x${uuidv4().replace(/-/g, '')}00000000`, walletVerifiedAt: new Date() });
    const saved = { a: process.env.CHAMA_FACTORY_CONTRACT_ADDRESS, b: process.env.FACTORY_CONTRACT_ADDRESS };
    try {
      delete process.env.CHAMA_FACTORY_CONTRACT_ADDRESS;
      delete process.env.FACTORY_CONTRACT_ADDRESS;
      const f1 = await mkVerified();
      const e1 = await mkVerified();
      const r1 = await deploy(f1, { daoData: { name: `Chama ${uuidv4()}`, daoType: 'community' }, selectedElders: [e1] });
      expect(r1.status).toBe(201);
      const [d1] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, r1.body.daoId));
      expect(d1.status).toBe('not_deployed');

      // A factory is configured but no RPC is reachable, so the job cannot finish: the record must
      // stay pending and the DAO must not claim an on-chain treasury.
      process.env.CHAMA_FACTORY_CONTRACT_ADDRESS = '0x2222222222222222222222222222222222222222';
      // Two signers is below the contract's minimum: application approvals only.
      const f1b = await mkVerified();
      const e1b = await mkVerified();
      const r1b = await deploy(f1b, { daoData: { name: `Chama ${uuidv4()}`, daoType: 'community' }, selectedElders: [e1b] });
      const [d1b] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, r1b.body.daoId));
      expect(d1b.status).toBe('not_deployed');

      const f2 = await mkVerified();
      const e2 = await mkVerified();
      const e2b = await mkVerified();
      const r2 = await deploy(f2, { daoData: { name: `Chama ${uuidv4()}`, daoType: 'community' }, selectedElders: [e2, e2b] });
      expect(r2.status).toBe(201);
      expect(r2.body.treasuryAddress).toBeNull();
      expect(r2.body.treasuryStatus).toBe('deployment_pending');
      const [d2] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, r2.body.daoId));
      expect(d2.status).toBe('deployment_pending');
      expect(d2.controlType).toBe('application_approval');
      expect((d2.expectedSigners as any[]).length).toBe(3);

      // Signers without verified wallets: not eligible.
      const f3 = await makeUser();
      const e3 = await makeUser();
      const r3 = await deploy(f3, { daoData: { name: `Chama ${uuidv4()}`, daoType: 'community' }, selectedElders: [e3] });
      const [d3] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, r3.body.daoId));
      expect(d3.status).toBe('not_deployed');
    } finally {
      if (saved.a === undefined) delete process.env.CHAMA_FACTORY_CONTRACT_ADDRESS; else process.env.CHAMA_FACTORY_CONTRACT_ADDRESS = saved.a;
      if (saved.b === undefined) delete process.env.FACTORY_CONTRACT_ADDRESS; else process.env.FACTORY_CONTRACT_ADDRESS = saved.b;
    }
  });
});
