import { createHmac } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { anonymousVoteClaims, daoMemberships, proposals, votes } from '../../shared/schema';
import { db } from '../db';

type PollOption = {
  id: string;
  votes?: number;
  [key: string]: unknown;
};

type RecordProposalVoteInput = {
  proposalId: string;
  daoId?: string;
  userId: string;
  voteType: string;
  isAnonymous?: boolean;
  votingPower?: string;
  weight?: string;
  isDelegated?: boolean;
  delegatedBy?: string;
  pollOptionIds?: string[];
  incrementCounts?: boolean;
  incrementLegacyCountAliases?: boolean;
};

export class ProposalVoteError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = 'ProposalVoteError';
  }
}

function getAnonymousVoterKey(proposalId: string, userId: string): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new ProposalVoteError('Anonymous voting is temporarily unavailable', 503, 'anonymous_voting_unavailable');
  }

  return createHmac('sha256', secret)
    .update(`proposal-vote:v1:${proposalId}:${userId}`)
    .digest('hex');
}

function toTimestamp(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

function isPollOption(value: unknown): value is PollOption {
  return Boolean(
    value &&
    typeof value === 'object' &&
    'id' in value &&
    typeof value.id === 'string'
  );
}

export async function recordProposalVote(input: RecordProposalVoteInput) {
  if (input.isAnonymous && input.userId === 'guest') {
    throw new ProposalVoteError('An authenticated voter is required', 401, 'authentication_required');
  }

  return db.transaction(async (tx) => {
    const [proposal] = await tx.select()
      .from(proposals)
      .where(eq(proposals.id, input.proposalId))
      .for('update')
      .limit(1);

    if (!proposal || (input.daoId && proposal.daoId !== input.daoId)) {
      throw new ProposalVoteError('Proposal not found', 404, 'proposal_not_found');
    }

    const now = Date.now();
    const voteStartTime = toTimestamp(proposal.voteStartTime);
    const voteEndTime = toTimestamp(proposal.voteEndTime);
    if (
      proposal.status !== 'active' ||
      voteEndTime === null ||
      !Number.isFinite(voteEndTime) ||
      now >= voteEndTime ||
      (voteStartTime !== null && (!Number.isFinite(voteStartTime) || now < voteStartTime))
    ) {
      throw new ProposalVoteError('Proposal is not accepting votes', 409, 'voting_closed');
    }

    const [membership] = await tx.select({ userId: daoMemberships.userId })
      .from(daoMemberships)
      .where(and(
        eq(daoMemberships.daoId, proposal.daoId),
        eq(daoMemberships.userId, input.userId),
        eq(daoMemberships.status, 'approved'),
        eq(daoMemberships.isBanned, false),
      ))
      .limit(1);

    if (!membership) {
      throw new ProposalVoteError('An approved, active DAO membership is required to vote', 403, 'membership_required');
    }

    let voterKey: string | undefined;
    if (input.isAnonymous) {
      const [legacyAnonymousVote] = await tx.select({ id: votes.id })
        .from(votes)
        .where(and(
          eq(votes.proposalId, input.proposalId),
          eq(votes.userId, 'guest'),
        ))
        .limit(1);

      if (legacyAnonymousVote) {
        throw new ProposalVoteError(
          'Anonymous voting is unavailable for this proposal because earlier anonymous ballots cannot be safely deduplicated',
          409,
          'legacy_anonymous_ballots_unresolved',
        );
      }

      voterKey = getAnonymousVoterKey(input.proposalId, input.userId);
    }

    const [vote] = await tx.insert(votes).values({
      proposalId: input.proposalId,
      userId: input.isAnonymous ? null : input.userId,
      daoId: proposal.daoId,
      voteType: input.voteType,
      votingPower: input.votingPower ?? '1',
      weight: input.weight ?? '1.0',
      isDelegated: input.isDelegated ?? false,
      delegatedBy: input.delegatedBy,
    }).onConflictDoNothing().returning();

    if (!vote) {
      throw new ProposalVoteError('Already voted on this proposal', 409, 'duplicate_vote');
    }

    if (voterKey) {
      const [claim] = await tx.insert(anonymousVoteClaims).values({
        proposalId: input.proposalId,
        voterKey,
      }).onConflictDoNothing().returning();

      if (!claim) {
        throw new ProposalVoteError('Already voted on this proposal', 409, 'duplicate_vote');
      }
    }

    if (input.voteType === 'poll') {
      const options = Array.isArray(proposal.pollOptions) ? proposal.pollOptions : [];
      if (!input.pollOptionIds?.length || !options.every(isPollOption)) {
        throw new ProposalVoteError('Invalid poll option selection', 400, 'invalid_poll_options');
      }

      const selectedOptionIds = new Set(input.pollOptionIds);
      if (
        selectedOptionIds.size !== input.pollOptionIds.length ||
        [...selectedOptionIds].some((optionId) => !options.some((option) => option.id === optionId))
      ) {
        throw new ProposalVoteError('Invalid poll option selection', 400, 'invalid_poll_options');
      }

      const updatedOptions = options.map((option) => selectedOptionIds.has(option.id)
        ? { ...option, votes: (typeof option.votes === 'number' ? option.votes : 0) + 1 }
        : option);

      await tx.update(proposals)
        .set({ pollOptions: updatedOptions, updatedAt: new Date() })
        .where(eq(proposals.id, input.proposalId));
    } else if (input.incrementCounts !== false) {
      if (input.voteType === 'yes') {
        await tx.update(proposals).set({
          yesVotes: sql`COALESCE(${proposals.yesVotes}, 0) + 1`,
          ...(input.incrementLegacyCountAliases
            ? { forVotes: sql`COALESCE(${proposals.forVotes}, 0) + 1` }
            : {}),
          updatedAt: new Date(),
        }).where(eq(proposals.id, input.proposalId));
      } else if (input.voteType === 'no') {
        await tx.update(proposals).set({
          noVotes: sql`COALESCE(${proposals.noVotes}, 0) + 1`,
          ...(input.incrementLegacyCountAliases
            ? { againstVotes: sql`COALESCE(${proposals.againstVotes}, 0) + 1` }
            : {}),
          updatedAt: new Date(),
        }).where(eq(proposals.id, input.proposalId));
      } else if (input.voteType === 'abstain' || input.voteType === 'maybe') {
        await tx.update(proposals).set({
          abstainVotes: sql`COALESCE(${proposals.abstainVotes}, 0) + 1`,
          updatedAt: new Date(),
        }).where(eq(proposals.id, input.proposalId));
      }
    }

    return vote;
  });
}
