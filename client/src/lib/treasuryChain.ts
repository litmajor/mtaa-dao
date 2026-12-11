/**
 * Talking to the treasury API and signing with the member's own wallet.
 *
 * The platform never signs for anyone: the API returns an unsigned transaction, the member's wallet sends
 * it, and the API is then told the hash so it can verify it on chain.
 */
import { authClient } from '@/utils/authClient';

export class TreasuryApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
    this.name = 'TreasuryApiError';
  }
}

export async function treasuryFetch<T = any>(daoId: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api/v1/daos/${daoId}/treasury${path}`, {
    method: init.method ?? 'GET',
    headers: { 'Content-Type': 'application/json', ...authClient.getAuthHeaders() },
    credentials: 'include',
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    /* an empty or non-JSON body is handled below */
  }
  if (!res.ok || json?.success === false) {
    throw new TreasuryApiError(json?.error || json?.message || `Request failed (${res.status})`, res.status, json?.code);
  }
  return json as T;
}

export interface PreparedTx {
  chainId: number;
  from: string;
  to: string;
  data: string;
  value: string;
}

export const shortAddress = (a: string, lead = 6, tail = 4) => (a.length <= lead + tail + 1 ? a : `${a.slice(0, lead)}…${a.slice(-tail)}`);

/** Sends one prepared transaction from the connected wallet and waits for it to be included. */
export async function sendPrepared(prepared: PreparedTx, switchChain?: (chainId: number) => Promise<unknown>): Promise<string> {
  const { getBrowserSignerClient } = await import('@/utils/viemBrowser');
  try {
    await getBrowserSignerClient(prepared.chainId);
  } catch (err) {
    if (!switchChain) throw err;
    await switchChain(prepared.chainId);
  }
  const { publicClient, walletClient, accountAddress } = await getBrowserSignerClient(prepared.chainId);
  if (accountAddress.toLowerCase() !== prepared.from.toLowerCase()) {
    throw new Error(`Switch your wallet to ${shortAddress(prepared.from)}, the wallet verified on your account.`);
  }
  const hash = await walletClient.sendTransaction({
    account: accountAddress,
    chain: null,
    to: prepared.to as `0x${string}`,
    data: prepared.data as `0x${string}`,
    value: BigInt(prepared.value || '0x0'),
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (!receipt || receipt.status !== 'success') throw new Error(`The transaction ${shortAddress(hash, 10, 8)} failed on chain.`);
  return hash;
}

/** prepare -> the member's wallet sends -> tell the platform so it can verify and record it. */
export async function signSignerAction(
  daoId: string,
  action: 'proposeAdmin' | 'confirmProposal' | 'executeProposal' | 'cancelProposal' | 'revokeConfirmation' | 'proposeWithdrawal',
  params: Record<string, unknown>,
  switchChain?: (chainId: number) => Promise<unknown>
): Promise<string> {
  const prepared = await treasuryFetch<{ data: PreparedTx }>(daoId, '/onchain/prepare', { method: 'POST', body: { action, params } });
  const hash = await sendPrepared(prepared.data, switchChain);
  await treasuryFetch(daoId, '/onchain/record', { method: 'POST', body: { txHash: hash } });
  return hash;
}

// ---------------------------------------------------------------------------
// DAO votes that gate treasury changes

export interface GovernanceVote {
  id: string;
  title: string;
  status: string;
  proposalType: string;
  executionData?: any;
  metadata?: any;
  voteEndTime?: string;
}

export async function listVotes(daoId: string): Promise<GovernanceVote[]> {
  const res = await fetch(`/api/v1/daos/${daoId}/proposals?limit=100`, {
    headers: authClient.getAuthHeaders(),
    credentials: 'include',
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new TreasuryApiError(json?.error || 'Could not load DAO votes', res.status);
  return Array.isArray(json?.data) ? json.data : [];
}

export async function createVote(
  daoId: string,
  input: { type: 'treasury_activation' | 'signer_change'; title: string; description: string; executionData?: Record<string, unknown>; days?: number }
): Promise<GovernanceVote> {
  const res = await fetch(`/api/v1/daos/${daoId}/proposals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authClient.getAuthHeaders() },
    credentials: 'include',
    body: JSON.stringify({
      title: input.title,
      description: input.description,
      proposalType: input.type,
      executionData: input.executionData ?? {},
      voteEndTime: new Date(Date.now() + (input.days ?? 3) * 86_400_000).toISOString(),
    }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new TreasuryApiError(json?.error || 'Could not start the vote', res.status);
  return json.data;
}
