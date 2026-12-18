/**
 * Settlement assets: one per treasury, in the token's own units. Nothing here may assume 18 decimals.
 */
import { describe, expect, test } from 'vitest';
import { ethers } from 'ethers';
import {
  AssetError, SETTLEMENT_ASSETS, currencyMatchesAsset, displaySymbol, findAssetByAddress, findAssetBySymbol,
  resolveNewTreasuryAsset, verifiedDecimals,
} from '../services/assetRegistry';
import { resolveChamaTimelockConfig } from '../config/treasuryTimelockConfig';
import { verifyTreasuryReadBack, type TreasuryChain } from '../services/treasuryDeploymentService';
import { createWithdrawal, type WithdrawalChain } from '../services/treasuryWithdrawalService';
import { seedApprovedProposal, seedDao, wallet } from './helpers/treasuryTestKit';

const USDC = ethers.getAddress('0xcebA9300f2b948710d2653dD7B07f33A8B32118C');
const USDM = ethers.getAddress('0x765DE816845861e75A25fCA122bb6898B8B1282a');

describe('the approved asset list', () => {
  test('the Mento dollar answers to cUSD and USDm; USDC and USDT have 6 decimals', () => {
    expect(findAssetBySymbol('cUSD')?.address).toBe(USDM);
    expect(findAssetBySymbol('USDm')?.address).toBe(USDM);
    expect(findAssetBySymbol('usdc')?.decimals).toBe(6);
    expect(findAssetBySymbol('USDT')?.decimals).toBe(6);
    expect(SETTLEMENT_ASSETS.find((a) => a.symbol === 'USDM')?.decimals).toBe(18);
    expect(findAssetByAddress(USDC.toLowerCase())?.symbol).toBe('USDC');
  });

  test('a new treasury gets the Mento dollar by default, an approved choice, and nothing else', () => {
    expect(resolveNewTreasuryAsset().symbol).toBe('USDM');
    expect(resolveNewTreasuryAsset('  ').symbol).toBe('USDM');
    expect(resolveNewTreasuryAsset('USDC').address).toBe(USDC);
    expect(resolveNewTreasuryAsset(USDC.toLowerCase()).symbol).toBe('USDC');
    expect(() => resolveNewTreasuryAsset('DAI')).toThrowError(AssetError);
    expect(() => resolveNewTreasuryAsset(ethers.getAddress(wallet()))).toThrowError(/not an approved treasury asset/);
  });

  test('decimals read from a known token must agree with the list; unusable values are refused', () => {
    expect(verifiedDecimals(USDC, 6)).toBe(6);
    expect(() => verifiedDecimals(USDC, 18)).toThrowError(/approved asset list says 6/);
    expect(() => verifiedDecimals(USDM, 6)).toThrowError(AssetError);
    expect(verifiedDecimals(ethers.getAddress(wallet()), 8)).toBe(8); // unknown token: the chain's word stands
    expect(() => verifiedDecimals(USDC, 255)).toThrowError(/unusable decimals/);
  });

  test('currency labels match the asset they name, and only that one', () => {
    expect(currencyMatchesAsset('cUSD', USDM)).toBe(true);
    expect(currencyMatchesAsset('USDM', USDM)).toBe(true);
    expect(currencyMatchesAsset('cUSD', USDC)).toBe(false);
    expect(currencyMatchesAsset('KES', USDC)).toBe(false);
    expect(displaySymbol(USDC)).toBe('USDC');
    expect(displaySymbol(ethers.getAddress(wallet()))).toBe('TOKEN');
  });
});

describe('limits are set in the token\'s own units', () => {
  test('the same preset is 50 whole tokens at 18 and at 6 decimals', async () => {
    const at18 = await resolveChamaTimelockConfig({}, { daoType: 'savings', decimals: 18 });
    const at6 = await resolveChamaTimelockConfig({}, { daoType: 'savings', decimals: 6 });
    const whole = at6.smallTransferLimitCusd;
    expect(at6.smallTransferLimitWei).toBe(ethers.parseUnits(String(whole), 6).toString());
    expect(at18.smallTransferLimitWei).toBe(ethers.parseUnits(String(whole), 18).toString());
    expect(BigInt(at18.smallTransferLimitWei) / BigInt(at6.smallTransferLimitWei)).toBe(10n ** 12n);
  });
  test('absurd decimals are refused', async () => {
    await expect(resolveChamaTimelockConfig({}, { daoType: 'savings', decimals: 30 })).rejects.toThrow(/decimals/);
  });
});

describe('a deployed treasury must hold the asset the DAO chose', () => {
  const signers = [ethers.getAddress(wallet()), ethers.getAddress(wallet()), ethers.getAddress(wallet())];
  const chainWith = (stablecoin: string | undefined, stablecoinDecimals: number | undefined): TreasuryChain => ({
    chainId: async () => 42220,
    getCode: async () => '0x6001',
    readConfig: async () => ({ version: 2, mode: 0, signers, requiredSignatures: 2, stablecoin, stablecoinDecimals }),
    factoryTreasury: async () => null,
    txState: async () => ({ state: 'unknown' }),
    deploy: async () => ({ txHash: '0x' }),
  } as any);
  const expected = { chainId: 42220, signers, threshold: 2, asset: { address: USDC, decimals: 6 } };

  test('the right token passes', async () => {
    expect((await verifyTreasuryReadBack(chainWith(USDC, 6), ethers.getAddress(wallet()), expected)).ok).toBe(true);
  });
  test('a different token, wrong decimals or an unreadable token fail', async () => {
    const other = await verifyTreasuryReadBack(chainWith(USDM, 18), ethers.getAddress(wallet()), expected);
    expect(other.ok).toBe(false);
    expect(other.mismatches.join(' ')).toMatch(/is not the chosen asset/);
    const dec = await verifyTreasuryReadBack(chainWith(USDC, 18), ethers.getAddress(wallet()), expected);
    expect(dec.mismatches.join(' ')).toMatch(/decimals on chain 18/);
    expect((await verifyTreasuryReadBack(chainWith(undefined, undefined), ethers.getAddress(wallet()), expected)).ok).toBe(false);
  });
});

describe('a payout is checked against the treasury\'s own token', () => {
  const live = (token: string, decimals: number): WithdrawalChain => ({
    treasuryMode: async () => 'live_vault',
    stablecoin: async () => token,
    tokenDecimals: async () => decimals,
    readProposal: async () => null,
    findExecution: async () => null,
    getReceipt: async () => null,
    blockNumber: async () => 1,
  });
  async function approved() {
    const s = await seedDao({ officers: 1, deployment: { chainId: 42220, address: ethers.getAddress(wallet()) } });
    const p = await seedApprovedProposal(s.daoId, s.founder);
    return { s, p };
  }
  const base = { recipient: ethers.getAddress(wallet()), currency: 'USDC' };

  test('more decimal places than the token has is refused', async () => {
    const { s, p } = await approved();
    const err = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, ...base, amount: '1.0000001', createdBy: s.founder }, live(USDC, 6)).catch((e) => e);
    expect(err.code).toBe('BAD_AMOUNT');
    expect(err.message).toMatch(/at most 6 decimal places/);
  });
  test('a payout in another asset than the treasury holds is refused', async () => {
    const { s, p } = await approved();
    const err = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, ...base, currency: 'cUSD', amount: '5', createdBy: s.founder }, live(USDC, 6)).catch((e) => e);
    expect(err.code).toBe('WRONG_ASSET');
  });
  test('the right asset and precision creates the on-chain withdrawal', async () => {
    const { s, p } = await approved();
    const w = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, ...base, amount: '12.345678', createdBy: s.founder }, live(USDC, 6));
    expect(w.settlementMode).toBe('onchain');
  });
});
