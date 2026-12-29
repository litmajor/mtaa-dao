import { apiRequest } from '../lib/queryClient';

export type ProposalVoteChoice = 'for' | 'against' | 'abstain';
type ApiProposalVote = 'yes' | 'no' | 'abstain';

function toApiVote(choice: ProposalVoteChoice): ApiProposalVote {
  if (choice === 'for') return 'yes';
  if (choice === 'against') return 'no';
  return 'abstain';
}

export async function submitProposalVote(daoId: string, proposalId: string, choice: ProposalVoteChoice): Promise<void> {
  await apiRequest(
    'POST',
    `/api/v1/daos/${daoId}/proposals/${proposalId}/vote`,
    { vote: toApiVote(choice) }
  );
}
