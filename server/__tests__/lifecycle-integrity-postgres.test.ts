import { afterEach, describe, expect, test } from 'vitest';
import { and, eq, inArray, sum } from 'drizzle-orm';
import { v4 as uuid } from 'uuid';
import { db } from '../db';
import {
  auditLogs,
  anonymousVoteClaims,
  daoContributionTypes,
  daoContributions,
  daoInvitations,
  daoMemberships,
  daos,
  proposals,
  users,
  votes,
} from '../../shared/schema';
import { acceptInvitation, createInvitation, rejectInvitation } from '../api/invitation_service';
import { recordProposalVote } from '../services/proposalVotingIntegrity';
import { logConsolidatedAuditEvent } from '../services/auditConsolidated';

const createdUserIds = new Set<string>();
const createdDaoIds = new Set<string>();
const createdProposalIds = new Set<string>();
const createdInviteIds = new Set<string>();
const createdAuditTargetIds = new Set<string>();

async function createUser(email?: string): Promise<string> {
  const id = uuid();
  await db.insert(users).values({
    id,
    username: `lifecycle-${id}`,
    password: 'integration-test',
    email,
  });
  createdUserIds.add(id);
  return id;
}

async function createDao(creatorId: string): Promise<string> {
  const [dao] = await db.insert(daos).values({
    name: `Lifecycle test ${uuid()}`,
    creatorId,
  }).returning({ id: daos.id });
  createdDaoIds.add(dao.id);
  return dao.id;
}

async function createProposal(
  daoId: string,
  proposerId: string,
  pollOptions?: Array<{ id: string; votes: number }>,
) {
  const [proposal] = await db.insert(proposals).values({
    title: `Lifecycle proposal ${uuid()}`,
    description: 'PostgreSQL integration fixture',
    proposer: proposerId,
    proposerId,
    userId: proposerId,
    daoId,
    voteEndTime: new Date(Date.now() + 60 * 60 * 1000),
    pollOptions,
  }).returning({ id: proposals.id });
  createdProposalIds.add(proposal.id);
  return proposal.id;
}

afterEach(async () => {
  const proposalIds = [...createdProposalIds];
  if (proposalIds.length) {
    await db.delete(votes).where(
      proposalIds.length === 1
        ? eq(votes.proposalId, proposalIds[0])
        : inArray(votes.proposalId, proposalIds),
    );
    await db.delete(anonymousVoteClaims).where(
      proposalIds.length === 1
        ? eq(anonymousVoteClaims.proposalId, proposalIds[0])
        : inArray(anonymousVoteClaims.proposalId, proposalIds),
    );
    await db.delete(proposals).where(
      proposalIds.length === 1
        ? eq(proposals.id, proposalIds[0])
        : inArray(proposals.id, proposalIds),
    );
    createdProposalIds.clear();
  }

  const inviteIds = [...createdInviteIds];
  if (inviteIds.length) {
    await db.delete(daoInvitations).where(
      inviteIds.length === 1
        ? eq(daoInvitations.id, inviteIds[0])
        : inArray(daoInvitations.id, inviteIds),
    );
    createdInviteIds.clear();
  }

  const daoIds = [...createdDaoIds];
  if (daoIds.length) {
    await db.delete(daoMemberships).where(
      daoIds.length === 1
        ? eq(daoMemberships.daoId, daoIds[0])
        : inArray(daoMemberships.daoId, daoIds),
    );
    await db.delete(daos).where(
      daoIds.length === 1
        ? eq(daos.id, daoIds[0])
        : inArray(daos.id, daoIds),
    );
    createdDaoIds.clear();
  }

  const auditTargetIds = [...createdAuditTargetIds];
  if (auditTargetIds.length) {
    await db.delete(auditLogs).where(inArray(auditLogs.resourceId, auditTargetIds));
    createdAuditTargetIds.clear();
  }

  const userIds = [...createdUserIds];
  if (userIds.length) {
    await db.delete(users).where(
      userIds.length === 1
        ? eq(users.id, userIds[0])
        : inArray(users.id, userIds),
    );
    createdUserIds.clear();
  }
});

describe('PostgreSQL proposal voting integrity', () => {
  test('concurrent authenticated votes create one ballot and increment counts once', async () => {
    const creatorId = await createUser();
    const voterId = await createUser();
    const daoId = await createDao(creatorId);
    const proposalId = await createProposal(daoId, creatorId);
    await db.insert(daoMemberships).values({ daoId, userId: voterId, status: 'approved' });

    const input = { proposalId, daoId, userId: voterId, voteType: 'yes' };
    const results = await Promise.allSettled([
      recordProposalVote(input),
      recordProposalVote(input),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const ballots = await db.select().from(votes).where(eq(votes.proposalId, proposalId));
    const [proposal] = await db.select().from(proposals).where(eq(proposals.id, proposalId));
    expect(ballots).toHaveLength(1);
    expect(proposal.yesVotes).toBe(1);
  });

  test('anonymous retries keep identity out of ballots and claims enforce uniqueness', async () => {
    const creatorId = await createUser();
    const voterId = await createUser();
    const daoId = await createDao(creatorId);
    const proposalId = await createProposal(daoId, creatorId);
    await db.insert(daoMemberships).values({ daoId, userId: voterId, status: 'approved' });

    const input = { proposalId, daoId, userId: voterId, voteType: 'yes', isAnonymous: true };
    const results = await Promise.allSettled([
      recordProposalVote(input),
      recordProposalVote(input),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);

    const ballots = await db.select().from(votes).where(eq(votes.proposalId, proposalId));
    const claims = await db.select().from(anonymousVoteClaims)
      .where(eq(anonymousVoteClaims.proposalId, proposalId));
    expect(ballots).toHaveLength(1);
    expect(ballots[0].userId).toBeNull();
    expect(claims).toHaveLength(1);
    expect(claims[0].voterKey).not.toBe(voterId);
    expect(claims[0].voterKey).toMatch(/^[a-f0-9]{64}$/);
  });

  test('a failed poll vote rolls back the ballot and counter changes', async () => {
    const creatorId = await createUser();
    const voterId = await createUser();
    const daoId = await createDao(creatorId);
    const proposalId = await createProposal(daoId, creatorId, [{ id: 'valid', votes: 0 }]);
    await db.insert(daoMemberships).values({ daoId, userId: voterId, status: 'approved' });

    await expect(recordProposalVote({
      proposalId,
      daoId,
      userId: voterId,
      voteType: 'poll',
      pollOptionIds: ['missing'],
    })).rejects.toMatchObject({ code: 'invalid_poll_options' });

    expect(await db.select().from(votes).where(eq(votes.proposalId, proposalId))).toHaveLength(0);
    const [proposal] = await db.select().from(proposals).where(eq(proposals.id, proposalId));
    expect(proposal.pollOptions).toEqual([{ id: 'valid', votes: 0 }]);
  });
});

describe('PostgreSQL invitation lifecycle', () => {
  async function createInvite(daoId: string, inviterId: string, recipientEmail: string) {
    const invite = await createInvitation(daoId, inviterId, recipientEmail);
    createdInviteIds.add(invite.id);
    return invite;
  }

  test('acceptance activates membership once and repeated use is rejected', async () => {
    const inviterId = await createUser();
    const recipientId = await createUser('invitee@example.test');
    const daoId = await createDao(inviterId);
    const invite = await createInvite(daoId, inviterId, 'invitee@example.test');

    const membership = await acceptInvitation(invite.inviteLink, recipientId);
    expect(membership).toMatchObject({ daoId, userId: recipientId, status: 'approved', isBanned: false });
    await expect(acceptInvitation(invite.inviteLink, recipientId)).rejects.toThrow(/already been used/i);
    expect(await db.select().from(daoMemberships).where(and(
      eq(daoMemberships.daoId, daoId),
      eq(daoMemberships.userId, recipientId),
    ))).toHaveLength(1);
  });

  test('wrong recipient is rejected without consuming the invitation', async () => {
    const inviterId = await createUser();
    const recipientId = await createUser('correct@example.test');
    const wrongAccountId = await createUser('wrong@example.test');
    const daoId = await createDao(inviterId);
    const invite = await createInvite(daoId, inviterId, 'correct@example.test');

    await expect(acceptInvitation(invite.inviteLink, wrongAccountId)).rejects.toThrow(/different email/i);
    const [storedInvite] = await db.select().from(daoInvitations)
      .where(eq(daoInvitations.id, invite.id));
    expect(storedInvite.status).toBe('pending');
    expect(await db.select().from(daoMemberships).where(and(
      eq(daoMemberships.daoId, daoId),
      eq(daoMemberships.userId, recipientId),
    ))).toHaveLength(0);
  });

  test('expired acceptance persists the expired state', async () => {
    const inviterId = await createUser();
    const recipientId = await createUser('expired@example.test');
    const daoId = await createDao(inviterId);
    const invite = await createInvite(daoId, inviterId, 'expired@example.test');
    await db.update(daoInvitations).set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(daoInvitations.id, invite.id));

    await expect(acceptInvitation(invite.inviteLink, recipientId)).rejects.toThrow(/expired/i);
    const [storedInvite] = await db.select().from(daoInvitations)
      .where(eq(daoInvitations.id, invite.id));
    expect(storedInvite.status).toBe('expired');
  });

  test('concurrent acceptance attempts create only one membership', async () => {
    const inviterId = await createUser();
    const recipientId = await createUser('race@example.test');
    const daoId = await createDao(inviterId);
    const invite = await createInvite(daoId, inviterId, 'race@example.test');

    const results = await Promise.allSettled([
      acceptInvitation(invite.inviteLink, recipientId),
      acceptInvitation(invite.inviteLink, recipientId),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await db.select().from(daoMemberships).where(and(
      eq(daoMemberships.daoId, daoId),
      eq(daoMemberships.userId, recipientId),
    ))).toHaveLength(1);
  });

  test('rejected, revoked, and invalid invitations cannot be accepted again', async () => {
    const inviterId = await createUser();
    const recipientId = await createUser('state@example.test');
    const daoId = await createDao(inviterId);
    const rejected = await createInvite(daoId, inviterId, 'state@example.test');
    await rejectInvitation(rejected.inviteLink, 'not joining', recipientId);
    await expect(rejectInvitation(rejected.inviteLink, 'again', recipientId)).rejects.toThrow(/already been rejected/i);
    await expect(acceptInvitation(rejected.inviteLink, recipientId)).rejects.toThrow(/already been rejected/i);

    const revoked = await createInvite(daoId, inviterId, 'state@example.test');
    await db.update(daoInvitations).set({ status: 'revoked' })
      .where(eq(daoInvitations.id, revoked.id));
    await expect(acceptInvitation(revoked.inviteLink, recipientId)).rejects.toThrow(/revoked/i);
    await expect(acceptInvitation('invalid-invitation-token', recipientId)).rejects.toThrow(/invalid invitation/i);
  });
});

describe('PostgreSQL contribution idempotency and auditability', () => {
  test('duplicate idempotency keys are constrained per contributor and totals stay currency-scoped', async () => {
    const ownerId = await createUser();
    const firstContributorId = await createUser();
    const secondContributorId = await createUser();
    const daoId = await createDao(ownerId);
    const [type] = await db.insert(daoContributionTypes).values({
      daoId,
      name: 'Integration contribution',
      requiresApproval: true,
      approvalsNeeded: 1,
    }).returning({ id: daoContributionTypes.id });
    const idempotencyKey = `integration-${uuid()}`;
    const insertContribution = (contributorId: string, currency: string, key: string) => db
      .insert(daoContributions)
      .values({
        daoId,
        contributorId,
        contributionTypeId: type.id,
        amount: '5.00',
        currency,
        requiredApprovals: 1,
        metadata: { idempotencyKey: key },
      })
      .returning();

    const duplicates = await Promise.allSettled([
      insertContribution(firstContributorId, 'KES', idempotencyKey),
      insertContribution(firstContributorId, 'KES', idempotencyKey),
    ]);
    expect(duplicates.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(duplicates.filter((result) => result.status === 'rejected')).toHaveLength(1);

    const [otherContributor] = await insertContribution(secondContributorId, 'KES', idempotencyKey);
    const [differentCurrency] = await insertContribution(firstContributorId, 'cUSD', `${idempotencyKey}-cusd`);
    const [firstContribution] = await db.select().from(daoContributions)
      .where(and(
        eq(daoContributions.daoId, daoId),
        eq(daoContributions.contributorId, firstContributorId),
        eq(daoContributions.currency, 'KES'),
      ))
      .limit(1);
    const auditTargetId = firstContribution.id;
    createdAuditTargetIds.add(auditTargetId);

    const auditEvent = {
      actorId: ownerId,
      actionType: 'contribution_submitted',
      targetType: 'contribution',
      targetId: auditTargetId,
      result: 'success' as const,
      metadata: { daoId, amount: '5.00', currency: 'KES' },
    };
    const auditKey = `${daoId}:${firstContributorId}:${idempotencyKey}:submitted`;
    await logConsolidatedAuditEvent(auditEvent, { required: true, idempotencyKey: auditKey });
    await logConsolidatedAuditEvent(auditEvent, { required: true, idempotencyKey: auditKey });
    expect(await db.select().from(auditLogs).where(eq(auditLogs.resourceId, auditTargetId))).toHaveLength(1);

    const totals = await db.select({
      currency: daoContributions.currency,
      amount: sum(daoContributions.amount),
    }).from(daoContributions)
      .where(eq(daoContributions.daoId, daoId))
      .groupBy(daoContributions.currency);
    expect(totals).toEqual(expect.arrayContaining([
      expect.objectContaining({ currency: 'KES', amount: '10.00' }),
      expect.objectContaining({ currency: 'cUSD', amount: '5.00' }),
    ]));
    expect(otherContributor.contributorId).toBe(secondContributorId);
    expect(differentCurrency.currency).toBe('cUSD');
  });
});
