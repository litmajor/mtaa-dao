import type { ProposalInfo } from '../api/dashboardApi';

function toTimestamp(value: string | Date): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

export function findOpenProposal(
  proposals: readonly ProposalInfo[],
  daoId: string,
  now = Date.now()
): ProposalInfo | undefined {
  return proposals.find((proposal) => {
    if (proposal.daoId !== daoId || proposal.status !== 'active' || !proposal.votingEndsAt) {
      return false;
    }

    const endTime = toTimestamp(proposal.votingEndsAt);
    if (!Number.isFinite(endTime) || endTime <= now) return false;

    if (proposal.votingStartsAt == null) return true;
    const startTime = toTimestamp(proposal.votingStartsAt);
    return Number.isFinite(startTime) && startTime <= now;
  });
}
