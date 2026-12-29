import { describe, expect, it, vi } from 'vitest';
import { ethers } from 'ethers';
import {
  DeploymentVerificationError,
  verifyOnChainVaultDeployment,
} from '../services/vault/vault-deployment-verifier';

describe('DAO-Owned MaonoVault Verification', () => {
  const factoryAddr = '0x1111111111111111111111111111111111111111';
  const vaultAddr = '0x2222222222222222222222222222222222222222';
  const daoOwnerAddr = '0x3333333333333333333333333333333333333333';
  const treasuryAddr = '0x4444444444444444444444444444444444444444';
  const wrongTreasuryAddr = '0x5555555555555555555555555555555555555555';
  const assetAddr = '0x765de816845861e75a25fca122bb6898b8b1282a';
  const implAddr = '0x6666666666666666666666666666666666666666';
  const txHash = '0x' + 'ab'.repeat(32);
  const daoId = 'dao-chama-1';
  const daoIdHash = ethers.keccak256(ethers.toUtf8Bytes(daoId));
  const deploymentRef = ethers.keccak256(ethers.toUtf8Bytes('ref-1'));

  function buildMockProvider(overrides?: {
    emittedTreasury?: string;
    emittedOwner?: string;
    onChainOwnershipType?: bigint;
    onChainTreasury?: string;
  }) {
    const factoryIface = new ethers.Interface([
      'event DaoVaultDeployed(address indexed vault, address indexed daoOwner, bytes32 indexed daoId, address beneficiaryTreasury, address asset, bytes32 deploymentRef, address implementation, uint256 timestamp)',
      'function isLegitimateVault(address vault) view returns (bool)',
    ]);
    const vaultIface = new ethers.Interface([
      'function owner() view returns (address)',
      'function asset() view returns (address)',
      'function vaultType() view returns (uint8)',
      'function getVaultStatus() view returns (uint8)',
      'function platformAdmin() view returns (address)',
      'function ownershipType() view returns (uint8)',
      'function beneficiaryDaoId() view returns (bytes32)',
      'function beneficiaryTreasury() view returns (address)',
    ]);
    const ctrlIface = new ethers.Interface([
      'function chamaTreasury() view returns (address)',
      'function daoId() view returns (bytes32)',
      'function canonicalThreshold() view returns (uint256)',
    ]);
    const treasuryIface = new ethers.Interface(['function daoId() view returns (string)']);

    const logData = factoryIface.encodeEventLog(
      factoryIface.getEvent('DaoVaultDeployed')!,
      [
        vaultAddr,
        overrides?.emittedOwner ?? daoOwnerAddr,
        daoIdHash,
        overrides?.emittedTreasury ?? treasuryAddr,
        assetAddr,
        deploymentRef,
        implAddr,
        1700000000n,
      ],
    );

    const provider = {
      getNetwork: vi.fn().mockResolvedValue({ chainId: 42220n }),
      getTransaction: vi.fn().mockResolvedValue({ hash: txHash, to: daoOwnerAddr, from: '0x9999999999999999999999999999999999999999' }),
      getTransactionReceipt: vi.fn().mockResolvedValue({
        status: 1,
        to: daoOwnerAddr,
        blockNumber: 12345,
        logs: [{ address: factoryAddr, topics: logData.topics, data: logData.data }],
      }),
      call: vi.fn().mockImplementation(async (tx: { to: string; data: string }) => {
        const to = String(tx.to).toLowerCase();
        const selector = String(tx.data).slice(0, 10);
        if (to === factoryAddr.toLowerCase()) {
          return factoryIface.encodeFunctionResult('isLegitimateVault', [true]);
        }
        if (to === vaultAddr.toLowerCase()) {
          if (selector === vaultIface.getFunction('owner')!.selector) {
            return vaultIface.encodeFunctionResult('owner', [overrides?.emittedOwner ?? daoOwnerAddr]);
          }
          if (selector === vaultIface.getFunction('asset')!.selector) {
            return vaultIface.encodeFunctionResult('asset', [assetAddr]);
          }
          if (selector === vaultIface.getFunction('platformAdmin')!.selector) {
            return vaultIface.encodeFunctionResult('platformAdmin', [factoryAddr]);
          }
          if (selector === vaultIface.getFunction('ownershipType')!.selector) {
            return vaultIface.encodeFunctionResult('ownershipType', [overrides?.onChainOwnershipType ?? 1n]);
          }
          if (selector === vaultIface.getFunction('beneficiaryDaoId')!.selector) {
            return vaultIface.encodeFunctionResult('beneficiaryDaoId', [daoIdHash]);
          }
          if (selector === vaultIface.getFunction('beneficiaryTreasury')!.selector) {
            return vaultIface.encodeFunctionResult('beneficiaryTreasury', [overrides?.onChainTreasury ?? treasuryAddr]);
          }
        }
        if (to === (overrides?.emittedOwner ?? daoOwnerAddr).toLowerCase()) {
          if (selector === ctrlIface.getFunction('chamaTreasury')!.selector) {
            return ctrlIface.encodeFunctionResult('chamaTreasury', [overrides?.onChainTreasury ?? treasuryAddr]);
          }
          if (selector === ctrlIface.getFunction('daoId')!.selector) {
            return ctrlIface.encodeFunctionResult('daoId', [daoIdHash]);
          }
          if (selector === ctrlIface.getFunction('canonicalThreshold')!.selector) {
            return ctrlIface.encodeFunctionResult('canonicalThreshold', [2n]);
          }
        }
        if (to === (overrides?.onChainTreasury ?? treasuryAddr).toLowerCase()) {
          if (selector === treasuryIface.getFunction('daoId')!.selector) {
            return treasuryIface.encodeFunctionResult('daoId', [daoId]);
          }
        }
        return '0x';
      }),
    } as unknown as ethers.Provider;

    return provider;
  }

  it('verifies a legitimate DAO-owned MaonoVault deployment', async () => {
    const provider = buildMockProvider();
    const res = await verifyOnChainVaultDeployment(
      {
        vaultId: 'v-dao-1',
        vaultType: 'yield',
        contractAddress: vaultAddr,
        deploymentTxHash: txHash,
        expectedOwnerWallet: daoOwnerAddr,
        ownershipType: 'DAO',
        expectedBeneficiaryDaoId: daoId,
        expectedBeneficiaryTreasury: treasuryAddr,
        expectedChainId: 42220,
        expectedFactoryAddress: factoryAddr,
        expectedAssetAddress: assetAddr,
        expectedDeploymentRef: deploymentRef,
      },
      provider,
    );
    expect(res.verified).toBe(true);
    expect(res.onChainOwner.toLowerCase()).toBe(daoOwnerAddr.toLowerCase());
    expect(res.deploymentRef?.toLowerCase()).toBe(deploymentRef.toLowerCase());
  });

  it('rejects wrong beneficiary treasury and non-DAO initialized vaults', async () => {
    await expect(
      verifyOnChainVaultDeployment(
        {
          vaultId: 'v-dao-2',
          vaultType: 'yield',
          contractAddress: vaultAddr,
          deploymentTxHash: txHash,
          expectedOwnerWallet: daoOwnerAddr,
          ownershipType: 'DAO',
          expectedBeneficiaryDaoId: daoId,
          expectedBeneficiaryTreasury: treasuryAddr,
          expectedChainId: 42220,
          expectedFactoryAddress: factoryAddr,
        },
        buildMockProvider({ emittedTreasury: wrongTreasuryAddr }),
      ),
    ).rejects.toThrow(DeploymentVerificationError);

    await expect(
      verifyOnChainVaultDeployment(
        {
          vaultId: 'v-dao-3',
          vaultType: 'yield',
          contractAddress: vaultAddr,
          deploymentTxHash: txHash,
          expectedOwnerWallet: daoOwnerAddr,
          ownershipType: 'DAO',
          expectedBeneficiaryDaoId: daoId,
          expectedBeneficiaryTreasury: treasuryAddr,
          expectedChainId: 42220,
          expectedFactoryAddress: factoryAddr,
        },
        buildMockProvider({ onChainOwnershipType: 0n }),
      ),
    ).rejects.toThrow(DeploymentVerificationError);
  });
});
