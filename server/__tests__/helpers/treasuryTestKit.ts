/**
 * Shared fixtures for treasury tests: database seeds and a local chain with the real contracts.
 * Chain parts need solc and ganache (CONTRACT_TEST_MODULES), see chama-treasury-v2.contract.test.ts.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { ethers } from 'ethers';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../../db';
import {
  daoMemberships, daoTreasuryDeployments, daos, proposalExecutionQueue, proposals, users, vaults,
} from '../../../shared/schema';

export const wallet = () => ethers.Wallet.createRandom().address;

export async function seedUser(address?: string | null) {
  const id = uuidv4();
  await db.insert(users).values({
    id, username: `u-${id}`, password: 'x',
    walletAddress: address ?? null, walletVerifiedAt: address ? new Date() : null,
  } as any);
  return id;
}

export async function seedDao(opts: { officers?: number; daoType?: string; deployment?: { chainId: number; address: string } } = {}) {
  const founder = await seedUser();
  const daoId = uuidv4();
  await db.insert(daos).values({
    id: daoId, name: `dao-${daoId}`, description: '', creatorId: founder, founderId: founder,
    daoType: (opts as any).daoType ?? 'savings', access: 'public', memberCount: 3, status: 'active',
  } as any);
  const officers: string[] = [];
  await db.insert(daoMemberships).values({
    userId: founder, daoId, role: 'admin', status: 'approved', isAdmin: true, isElder: true,
  } as any);
  officers.push(founder);
  for (let i = 0; i < (opts.officers ?? 1); i++) {
    const u = await seedUser();
    await db.insert(daoMemberships).values({ userId: u, daoId, role: 'elder', status: 'approved', isElder: true } as any);
    officers.push(u);
  }
  const member = await seedUser();
  await db.insert(daoMemberships).values({ userId: member, daoId, role: 'member', status: 'approved' } as any);
  await db.insert(vaults).values({ id: uuidv4(), daoId, userId: founder, name: 'Treasury', currency: 'cUSD', balance: '0', isActive: true } as any);
  if (opts.deployment) {
    await db.insert(daoTreasuryDeployments).values({
      daoId, chainId: opts.deployment.chainId, status: 'deployed', controlType: 'onchain_multisig',
      address: opts.deployment.address, requiredSignatures: 2, totalSigners: 3, verifiedAt: new Date(),
    } as any);
  }
  return { daoId, founder, officers, member };
}

/** An approved proposal waiting for settlement, as the proposal queue leaves it. */
export async function seedApprovedProposal(daoId: string, proposer: string, queueStatus = 'settlement_pending', executionData: any = {}) {
  const proposalId = uuidv4();
  await db.insert(proposals).values({
    id: proposalId, title: 'Pay vendor', description: 'd', proposer, proposerId: proposer, userId: proposer,
    daoId, status: 'passed', voteEndTime: new Date(),
  } as any);
  const executionId = uuidv4();
  await db.insert(proposalExecutionQueue).values({
    id: executionId, proposalId, daoId, scheduledFor: new Date(), executionType: 'treasury_transfer',
    executionData, status: queueStatus,
  } as any);
  return { proposalId, executionId };
}

const ROOT = path.resolve(__dirname, '../../..');
const extra = process.env.CONTRACT_TEST_MODULES;
const req = createRequire(extra ? path.join(extra, 'x.js') : import.meta.url);
export let solc: any;
export let ganache: any;
try {
  solc = req('solc');
  ganache = req('ganache');
} catch {
  /* tools not installed: live-mode suite skips */
}

export function compile() {
  const files = ['contracts/ChamaTreasury.sol', 'contracts/ChamaTreasuryFactory.sol', 'contracts/PlatformRegistry.sol', 'test/MockERC20.sol'];
  const sources: Record<string, { content: string }> = {};
  for (const f of files) sources[f] = { content: fs.readFileSync(path.join(ROOT, f), 'utf8') };
  const findImport = (p: string) => {
    for (const base of [ROOT, path.join(ROOT, 'node_modules')]) {
      const fp = path.join(base, p);
      if (fs.existsSync(fp)) return { contents: fs.readFileSync(fp, 'utf8') };
    }
    return { error: `not found: ${p}` };
  };
  const out = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity', sources,
    settings: { optimizer: { enabled: true, runs: 1 }, viaIR: true, evmVersion: 'shanghai', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } },
  }), { import: findImport }));
  const errors = (out.errors || []).filter((e: any) => e.severity === 'error');
  if (errors.length) throw new Error(errors.map((e: any) => e.formattedMessage).join('\n'));
  const art: Record<string, { abi: any; bytecode: string }> = {};
  for (const f of Object.keys(out.contracts)) for (const c of Object.keys(out.contracts[f])) {
    const o = out.contracts[f][c];
    if (o.evm?.bytecode?.object) art[c] = { abi: o.abi, bytecode: '0x' + o.evm.bytecode.object };
  }
  return art;
}

