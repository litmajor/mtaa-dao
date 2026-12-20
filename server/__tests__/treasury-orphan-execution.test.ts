/**
 * A validly signed but unauthorized treasury movement: a quorum (or a compromised backend replaying
 * chain events) acts on a treasury with no matching internal instruction. Reconciliation must surface
 * it rather than absorb it. The balance rule cannot catch this on its own, because an indexer that
 * faithfully records the outflow agrees with the chain.
 */
import { describe, expect, it } from 'vitest';
import { eq, like } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { db } from '../db';
import { financialReconciliationFindings } from '../../shared/schema';
import { TreasuryEventListenerWorker } from '../workers/treasuryEventListenerWorker';

const hex = (bytes: number) => '0x' + randomBytes(bytes).toString('hex');

function worker(): any {
  const w: any = Object.create(TreasuryEventListenerWorker.prototype);
  w.logger = { info() {}, warn() {}, error() {}, debug() {} };
  return w;
}

const event = (eventType: 'ProposalCreated' | 'ProposalExecuted', over: Record<string, any> = {}) => ({
  eventType,
  proposalId: '41',
  transactionHash: hex(32),
  blockNumber: 12345,
  blockHash: hex(32),
  logIndex: 3,
  recipient: hex(20),
  amount: '900000000000000000000',
  ...over,
});

const findingFor = async (type: string, contract: string, tx: string, logIndex: number) =>
  db.select().from(financialReconciliationFindings)
    .where(eq(financialReconciliationFindings.findingKey, `R09:onchain-event:${type}:${contract.toLowerCase()}:${tx.toLowerCase()}:${logIndex}`));

describe('unauthorized on-chain activity is surfaced', () => {
  it('an execution with no internal record raises one high-severity finding, even if the event is delivered twice', async () => {
    const contract = hex(20);
    const e = event('ProposalExecuted');
    await worker().handleProposalExecuted(contract, e);
    await worker().handleProposalExecuted(contract, e); // queue redelivery, or a second worker
    const rows = await findingFor('ProposalExecuted', contract, e.transactionHash, e.logIndex);
    expect(rows).toHaveLength(1);
    expect(rows[0].severity).toBe('high');
    expect(rows[0].ruleId).toBe('R09');
    expect(JSON.stringify(rows[0].observedState)).toMatch(/does not match|No (submitted )?database/i);
    expect(JSON.stringify(rows[0].observedState)).toContain(e.transactionHash);
  });

  it('a proposal created outside the platform, with no internal instruction, is surfaced too', async () => {
    const contract = hex(20);
    const e = event('ProposalCreated', { proposalId: '77' });
    await worker().handleProposalCreated(contract, e);
    const rows = await findingFor('ProposalCreated', contract, e.transactionHash, e.logIndex);
    expect(rows).toHaveLength(1);
    expect(rows[0].severity).toBe('high');
  });

  it('two different unauthorized executions are two findings, so one cannot hide behind another', async () => {
    const contract = hex(20);
    const first = event('ProposalExecuted', { proposalId: '1' });
    const second = event('ProposalExecuted', { proposalId: '2' });
    await worker().handleProposalExecuted(contract, first);
    await worker().handleProposalExecuted(contract, second);
    const rows = await db.select().from(financialReconciliationFindings)
      .where(like(financialReconciliationFindings.findingKey, `R09:onchain-event:ProposalExecuted:${contract.toLowerCase()}:%`));
    expect(rows).toHaveLength(2);
  });
});
