import { describe, expect, test } from 'vitest';
import { ethers } from 'ethers';
import { v4 as uuidv4 } from 'uuid';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { daos, daoTreasuryDeployments, treasuryOnchainActions, users } from '../../shared/schema';
import {
  SignerFlowError,
  prepareSignerTx,
  recordSignerTx,
  refreshAction,
  type ChainReceipt,
  type ChainTx,
  type SignerChain,
} from '../services/treasurySignerService';

const CHAIN_ID = 42220;
const IFACE = new ethers.Interface([
  'function proposeWithdrawal(address recipient, uint256 amount, uint256 amountKES, string reason, uint8 proposalType, uint256 strategyId) returns (uint256)',
  'function confirmProposal(uint256 proposalId)',
  'function selfdestructLike()',
  'event ProposalCreated(uint256 indexed proposalId, uint8 proposalType, address indexed proposedBy, address indexed recipient, uint256 amount, uint256 executableAfter)',
]);
const wallet = () => ethers.Wallet.createRandom().address;

interface World {
  treasury: string;
  signers: string[];
  txs: Record<string, ChainTx>;
  receipts: Record<string, ChainReceipt>;
  simulateRevert?: string;
}

function fakeChain(w: World): SignerChain {
  return {
    chainId: async () => CHAIN_ID,
    readSigners: async () => w.signers,
    getTransaction: async (h) => w.txs[h.toLowerCase()] ?? null,
    getReceipt: async (h) => w.receipts[h.toLowerCase()] ?? null,
    simulate: async () => (w.simulateRevert ? { ok: false, reason: w.simulateRevert } : { ok: true }),
  };
}

async function seed(opts: { wallet?: string | null; verified?: boolean; deployed?: boolean } = {}) {
  const userId = uuidv4();
  const w = opts.wallet === undefined ? wallet() : opts.wallet;
  await db.insert(users).values({
    id: userId, username: `u-${userId}`, password: 'x',
    walletAddress: w, walletVerifiedAt: opts.verified === false ? null : new Date(),
  } as any);
  const daoId = uuidv4();
  await db.insert(daos).values({ id: daoId, name: `dao-${daoId}`, description: '', creatorId: userId, founderId: userId, daoType: 'savings', access: 'public', memberCount: 3, status: 'active' } as any);
  const treasury = ethers.getAddress(`0x${daoId.replace(/-/g, '')}00000000`);
  await db.insert(daoTreasuryDeployments).values({
    daoId, chainId: CHAIN_ID, status: opts.deployed === false ? 'not_deployed' : 'deployed',
    controlType: opts.deployed === false ? 'application_approval' : 'onchain_multisig',
    address: opts.deployed === false ? null : treasury, requiredSignatures: 2, totalSigners: 3,
    verifiedAt: opts.deployed === false ? null : new Date(),
  } as any);
  const world: World = { treasury, signers: w ? [ethers.getAddress(w), wallet(), wallet()] : [wallet()], txs: {}, receipts: {} };
  return { userId, daoId, wallet: w ? ethers.getAddress(w) : null, world };
}

const hashOf = () => ethers.hexlify(ethers.randomBytes(32));
const rejected = async (p: Promise<unknown>, code: string) => {
  const err = await p.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(SignerFlowError);
  expect((err as SignerFlowError).code).toBe(code);
};

describe('prepare', () => {
  test('builds a transaction for the signer to send from their own wallet', async () => {
    const s = await seed();
    const tx = await prepareSignerTx(
      { daoId: s.daoId, userId: s.userId, action: 'confirmProposal', params: { proposalId: 3 } },
      fakeChain(s.world)
    );
    expect(tx.from).toBe(s.wallet);
    expect(tx.to).toBe(s.world.treasury);
    expect(tx.value).toBe('0x0');
    expect(IFACE.parseTransaction({ data: tx.data })?.name).toBe('confirmProposal');
  });

  test('refuses a user who is not a signer on the contract', async () => {
    const s = await seed();
    s.world.signers = [wallet(), wallet(), wallet()];
    await rejected(prepareSignerTx({ daoId: s.daoId, userId: s.userId, action: 'confirmProposal', params: { proposalId: 1 } }, fakeChain(s.world)), 'NOT_A_SIGNER');
  });

  test('refuses an unverified wallet, no wallet, an undeployed treasury and an unknown action', async () => {
    const a = await seed({ verified: false });
    await rejected(prepareSignerTx({ daoId: a.daoId, userId: a.userId, action: 'confirmProposal', params: { proposalId: 1 } }, fakeChain(a.world)), 'WALLET_NOT_VERIFIED');
    const b = await seed({ wallet: null });
    await rejected(prepareSignerTx({ daoId: b.daoId, userId: b.userId, action: 'confirmProposal', params: { proposalId: 1 } }, fakeChain(b.world)), 'WALLET_NOT_VERIFIED');
    const c = await seed({ deployed: false });
    await rejected(prepareSignerTx({ daoId: c.daoId, userId: c.userId, action: 'confirmProposal', params: { proposalId: 1 } }, fakeChain(c.world)), 'TREASURY_NOT_DEPLOYED');
    const d = await seed();
    await rejected(prepareSignerTx({ daoId: d.daoId, userId: d.userId, action: 'transferOwnership', params: {} }, fakeChain(d.world)), 'BAD_ACTION');
  });

  test('passes on a revert reason before the signer pays for gas', async () => {
    const s = await seed();
    s.world.simulateRevert = 'AlreadyConfirmed';
    await rejected(prepareSignerTx({ daoId: s.daoId, userId: s.userId, action: 'confirmProposal', params: { proposalId: 1 } }, fakeChain(s.world)), 'WOULD_REVERT');
  });

  test('bad parameters are refused', async () => {
    const s = await seed();
    await rejected(prepareSignerTx({ daoId: s.daoId, userId: s.userId, action: 'proposeWithdrawal', params: { recipient: 'nope', amount: 1 } }, fakeChain(s.world)), 'BAD_PARAMS');
    await rejected(prepareSignerTx({ daoId: s.daoId, userId: s.userId, action: 'confirmProposal', params: { proposalId: -1 } }, fakeChain(s.world)), 'BAD_PARAMS');
  });
});

describe('record', () => {
  const sent = (s: Awaited<ReturnType<typeof seed>>, data: string, over: Partial<ChainTx> = {}) => {
    const hash = hashOf();
    s.world.txs[hash] = { from: s.wallet!, to: s.world.treasury, data, ...over };
    return hash;
  };
  const receipt = (confirmations: number, status = 1, logs: ChainReceipt['logs'] = []): ChainReceipt => ({ status, blockNumber: 500, confirmations, logs });

  test('records a confirmation the signer sent, and is idempotent', async () => {
    const s = await seed();
    const hash = sent(s, IFACE.encodeFunctionData('confirmProposal', [7]));
    s.world.receipts[hash] = receipt(10);
    const row = await recordSignerTx({ daoId: s.daoId, userId: s.userId, txHash: hash }, fakeChain(s.world));
    expect(row.action).toBe('confirmProposal');
    expect(row.proposalId).toBe('7');
    expect(row.state).toBe('confirmed');
    const again = await recordSignerTx({ daoId: s.daoId, userId: s.userId, txHash: hash }, fakeChain(s.world));
    expect(again.id).toBe(row.id);
    expect(await db.select().from(treasuryOnchainActions).where(eq(treasuryOnchainActions.daoId, s.daoId))).toHaveLength(1);
  });

  test('the new proposal id comes from the chain event, not from the client', async () => {
    const s = await seed();
    const recipient = wallet();
    const hash = sent(s, IFACE.encodeFunctionData('proposeWithdrawal', [recipient, 5, 0, 'rent', 0, 0]));
    const ev = IFACE.getEvent('ProposalCreated')!;
    const log = IFACE.encodeEventLog(ev, [42, 0, s.wallet, recipient, 5, 0]);
    s.world.receipts[hash] = receipt(10, 1, [{ address: s.world.treasury, topics: [...log.topics], data: log.data }]);
    const row = await recordSignerTx({ daoId: s.daoId, userId: s.userId, txHash: hash }, fakeChain(s.world));
    expect(row.action).toBe('proposeWithdrawal');
    expect(row.proposalId).toBe('42');
  });

  test('state follows the chain: submitted, included, confirmed, and a revert is failed', async () => {
    const s = await seed();
    const hash = sent(s, IFACE.encodeFunctionData('confirmProposal', [1]));
    let row = await recordSignerTx({ daoId: s.daoId, userId: s.userId, txHash: hash }, fakeChain(s.world));
    expect(row.state).toBe('submitted');
    s.world.receipts[hash] = receipt(1);
    row = await refreshAction(row.id, fakeChain(s.world));
    expect(row.state).toBe('included');
    s.world.receipts[hash] = receipt(5);
    row = await refreshAction(row.id, fakeChain(s.world));
    expect(row.state).toBe('confirmed');

    const bad = sent(s, IFACE.encodeFunctionData('confirmProposal', [2]));
    s.world.receipts[bad] = receipt(10, 0);
    const failed = await recordSignerTx({ daoId: s.daoId, userId: s.userId, txHash: bad }, fakeChain(s.world));
    expect(failed.state).toBe('failed');
    expect(failed.failureReason).toMatch(/reverted/);
  });

  test('refuses a transaction to another contract, from another wallet, or that is not a signer action', async () => {
    const s = await seed();
    const data = IFACE.encodeFunctionData('confirmProposal', [1]);
    await rejected(recordSignerTx({ daoId: s.daoId, userId: s.userId, txHash: sent(s, data, { to: wallet() }) }, fakeChain(s.world)), 'WRONG_TARGET');
    await rejected(recordSignerTx({ daoId: s.daoId, userId: s.userId, txHash: sent(s, data, { from: wallet() }) }, fakeChain(s.world)), 'WRONG_SENDER');
    await rejected(recordSignerTx({ daoId: s.daoId, userId: s.userId, txHash: sent(s, IFACE.encodeFunctionData('selfdestructLike', [])) }, fakeChain(s.world)), 'NOT_A_SIGNER_ACTION');
    await rejected(recordSignerTx({ daoId: s.daoId, userId: s.userId, txHash: hashOf() }, fakeChain(s.world)), 'TX_NOT_FOUND');
    await rejected(recordSignerTx({ daoId: s.daoId, userId: s.userId, txHash: 'not-a-hash' }, fakeChain(s.world)), 'BAD_HASH');
  });

  test('a signer cannot record another signer\'s transaction as their own', async () => {
    const s = await seed();
    const other = wallet();
    s.world.signers.push(other);
    const hash = sent(s, IFACE.encodeFunctionData('confirmProposal', [1]), { from: other });
    await rejected(recordSignerTx({ daoId: s.daoId, userId: s.userId, txHash: hash }, fakeChain(s.world)), 'WRONG_SENDER');
  });
});

describe('no platform signing', () => {
  test('the on-chain service exposes no method that signs a signer action', async () => {
    const { TreasuryOnchainService } = await import('../services/treasuryOnchainService');
    const proto: any = (TreasuryOnchainService as any).prototype ?? {};
    for (const name of ['proposeWithdrawal', 'confirmProposal', 'executeProposal', 'cancelProposal']) {
      expect(typeof proto[name]).toBe('undefined');
    }
  });
});
