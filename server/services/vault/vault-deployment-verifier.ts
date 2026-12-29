import { ethers } from 'ethers';

export interface DeploymentVerificationInput {
  vaultId: string;
  vaultType: string;
  contractAddress: string;
  deploymentTxHash: string;
  expectedOwnerWallet: string;
  ownershipType?: 'PERSONAL' | 'DAO';
  expectedBeneficiaryDaoId?: string;
  expectedBeneficiaryTreasury?: string;
  expectedChainId?: number;
  expectedFactoryAddress?: string;
  expectedAssetAddress?: string;
  expectedDeploymentRef?: string;
  expectedLockedUntil?: Date | null;
}

export interface VerifiedDeploymentResult {
  verified: true;
  chainId: number;
  factoryAddress: string;
  contractAddress: string;
  deploymentTxHash: string;
  onChainOwner: string;
  onChainAsset: string;
  deploymentRef?: string;
  withdrawalPolicy?: number;
  vaultMaturityAt?: number;
  blockNumber: number;
}

export class DeploymentVerificationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number = 400,
  ) {
    super(message);
    this.name = 'DeploymentVerificationError';
  }
}

const SAVINGS_FACTORY_ABI = [
  'event SavingsVaultDeployed(address indexed vault, address indexed owner, address indexed asset, bytes32 deploymentRef, uint8 withdrawalPolicy, uint256 chainId, uint256 timestamp)',
  'function isLegitimateVault(address vault) view returns (bool)',
  'function deploymentByRef(bytes32 deploymentRef) view returns (address)',
];

const MAONO_FACTORY_ABI = [
  'event VaultDeployed(address indexed vault, address indexed owner, address indexed asset, string name, uint256 vaultType, address implementation, uint256 timestamp)',
  'event DaoVaultDeployed(address indexed vault, address indexed daoOwner, bytes32 indexed daoId, address beneficiaryTreasury, address asset, bytes32 deploymentRef, address implementation, uint256 timestamp)',
  'function isLegitimateVault(address vault) view returns (bool)',
];

const SAVINGS_VAULT_ABI = [
  'function owner() view returns (address)',
  'function asset() view returns (address)',
  'function factory() view returns (address)',
  'function withdrawalPolicy() view returns (uint8)',
  'function vaultMaturityAt() view returns (uint64)',
  'function activePrincipal() view returns (uint256)',
  'function withdrawableAmount() view returns (uint256)',
];

const MAONO_VAULT_ABI = [
  'function owner() view returns (address)',
  'function asset() view returns (address)',
  'function vaultType() view returns (uint8)',
  'function getVaultStatus() view returns (uint8)',
  'function platformAdmin() view returns (address)',
  'function ownershipType() view returns (uint8)',
  'function beneficiaryDaoId() view returns (bytes32)',
  'function beneficiaryTreasury() view returns (address)',
];

const DAO_CONTROLLER_ABI = [
  'function chamaTreasury() view returns (address)',
  'function daoId() view returns (bytes32)',
  'function canonicalThreshold() view returns (uint256)',
];

const CHAMA_TREASURY_ID_ABI = [
  'function daoId() view returns (string)',
];

export function resolveRpcUrlForChain(chainId: number): string | null {
  const byChain: Record<number, string | undefined> = {
    42220: process.env.CELO_MAINNET_RPC_URL || process.env.CELO_RPC_URL,
    44787: process.env.CELO_ALFAJORES_RPC_URL || process.env.ALFAJORES_RPC_URL,
    8453: process.env.BASE_RPC_URL,
    137: process.env.POLYGON_RPC_URL,
    1: process.env.ETHEREUM_RPC_URL,
    31337: process.env.HARDHAT_RPC_URL || 'http://127.0.0.1:8545',
  };
  return byChain[chainId] || process.env.RPC_URL || null;
}

export function resolveExpectedFactoryAddress(
  vaultType: string,
  chainId?: number,
): string | null {
  const isYield = vaultType === 'yield';
  const specificKey = chainId
    ? isYield
      ? `MAONO_VAULT_FACTORY_${chainId}`
      : `SAVINGS_VAULT_FACTORY_${chainId}`
    : null;
  if (specificKey && process.env[specificKey]) {
    return process.env[specificKey]!;
  }
  if (isYield) {
    return process.env.MAONO_VAULT_FACTORY_ADDRESS || null;
  }
  return process.env.SAVINGS_VAULT_FACTORY_ADDRESS || null;
}

/**
 * Independently verifies an on-chain vault deployment against the chain provider,
 * factory registry, emitted deployment event, and deployed contract state.
 */
export async function verifyOnChainVaultDeployment(
  input: DeploymentVerificationInput,
  injectedProvider?: ethers.Provider,
): Promise<VerifiedDeploymentResult> {
  if (!/^0x[a-fA-F0-9]{40}$/.test(input.contractAddress)) {
    throw new DeploymentVerificationError('INVALID_ADDRESS', 'Valid contractAddress (0x...) is required');
  }
  if (!/^0x[a-fA-F0-9]{64}$/.test(input.deploymentTxHash)) {
    throw new DeploymentVerificationError('INVALID_TX_HASH', 'Valid deploymentTxHash (0x...) is required');
  }
  if (!/^0x[a-fA-F0-9]{40}$/.test(input.expectedOwnerWallet)) {
    throw new DeploymentVerificationError(
      'USER_WALLET_REQUIRED',
      'User must have a verified wallet address to confirm on-chain vault ownership',
      400,
    );
  }

  const expectedFactory =
    input.expectedFactoryAddress || resolveExpectedFactoryAddress(input.vaultType, input.expectedChainId);

  if (!expectedFactory || !/^0x[a-fA-F0-9]{40}$/.test(expectedFactory)) {
    throw new DeploymentVerificationError(
      'FACTORY_NOT_CONFIGURED',
      'Expected vault factory address is not configured for this network',
      503,
    );
  }

  let provider = injectedProvider;
  if (!provider) {
    const chainId = input.expectedChainId ?? 42220;
    const rpcUrl = resolveRpcUrlForChain(chainId);
    if (!rpcUrl) {
      throw new DeploymentVerificationError(
        'RPC_NOT_CONFIGURED',
        `No RPC provider configured for chainId ${chainId}`,
        503,
      );
    }
    provider = new ethers.JsonRpcProvider(rpcUrl);
  }

  const network = await provider.getNetwork();
  const actualChainId = Number(network.chainId);
  if (input.expectedChainId !== undefined && actualChainId !== input.expectedChainId) {
    throw new DeploymentVerificationError(
      'CHAIN_MISMATCH',
      `Chain ID mismatch: expected ${input.expectedChainId}, connected provider is ${actualChainId}`,
    );
  }

  const [tx, receipt] = await Promise.all([
    provider.getTransaction(input.deploymentTxHash),
    provider.getTransactionReceipt(input.deploymentTxHash),
  ]);

  if (!tx || !receipt) {
    throw new DeploymentVerificationError(
      'RECEIPT_NOT_FOUND',
      'Deployment transaction receipt not found on chain',
    );
  }

  if (receipt.status !== 1) {
    throw new DeploymentVerificationError(
      'DEPLOYMENT_TX_FAILED',
      'Deployment transaction failed on chain',
    );
  }

  const isYield = input.vaultType === 'yield';
  const isDaoYield = isYield && input.ownershipType === 'DAO';

  const txTarget = (receipt.to || tx.to || '').toLowerCase();
  if (!isDaoYield && txTarget !== expectedFactory.toLowerCase()) {
    throw new DeploymentVerificationError(
      'WRONG_FACTORY',
      `Deployment transaction targeted ${txTarget || 'null'}, expected factory ${expectedFactory}`,
    );
  }

  if (!isDaoYield && tx.from && tx.from.toLowerCase() !== input.expectedOwnerWallet.toLowerCase()) {
    throw new DeploymentVerificationError(
      'OWNER_TX_MISMATCH',
      'Deployment transaction sender does not match authenticated user wallet',
      403,
    );
  }

  const factoryIface = new ethers.Interface(isYield ? MAONO_FACTORY_ABI : SAVINGS_FACTORY_ABI);
  const expectedEventName = isDaoYield ? 'DaoVaultDeployed' : isYield ? 'VaultDeployed' : 'SavingsVaultDeployed';

  let matchedLog: ethers.LogDescription | null = null;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== expectedFactory.toLowerCase()) continue;
    try {
      const parsed = factoryIface.parseLog({ topics: [...log.topics], data: log.data });
      if (parsed && parsed.name === expectedEventName) {
        matchedLog = parsed;
        break;
      }
    } catch {
      // ignore non-matching logs
    }
  }

  if (!matchedLog) {
    throw new DeploymentVerificationError(
      'DEPLOYMENT_EVENT_MISSING',
      `Transaction did not emit ${expectedEventName} from expected factory`,
    );
  }

  const emittedVault = String(matchedLog.args.vault).toLowerCase();
  const emittedOwner = String(isDaoYield ? matchedLog.args.daoOwner : matchedLog.args.owner).toLowerCase();
  const emittedAsset = String(matchedLog.args.asset).toLowerCase();

  if (isDaoYield) {
    const emittedTreasury = String(matchedLog.args.beneficiaryTreasury).toLowerCase();
    const emittedDaoId = String(matchedLog.args.daoId).toLowerCase();
    if (
      input.expectedBeneficiaryTreasury &&
      emittedTreasury !== input.expectedBeneficiaryTreasury.toLowerCase()
    ) {
      throw new DeploymentVerificationError(
        'BENEFICIARY_TREASURY_MISMATCH',
        `Emitted beneficiaryTreasury ${emittedTreasury} does not match DAO ChamaTreasury ${input.expectedBeneficiaryTreasury}`,
      );
    }
    if (input.expectedBeneficiaryDaoId) {
      const expectedDaoHash = /^0x[a-fA-F0-9]{64}$/.test(input.expectedBeneficiaryDaoId)
        ? input.expectedBeneficiaryDaoId.toLowerCase()
        : ethers.keccak256(ethers.toUtf8Bytes(input.expectedBeneficiaryDaoId)).toLowerCase();
      if (emittedDaoId !== expectedDaoHash) {
        throw new DeploymentVerificationError(
          'BENEFICIARY_DAO_MISMATCH',
          'Emitted beneficiaryDaoId does not match expected DAO',
        );
      }
    }
  }

  if (emittedVault !== input.contractAddress.toLowerCase()) {
    throw new DeploymentVerificationError(
      'VAULT_ADDRESS_MISMATCH',
      `Emitted vault address ${emittedVault} does not match requested ${input.contractAddress}`,
    );
  }

  if (emittedOwner !== input.expectedOwnerWallet.toLowerCase()) {
    throw new DeploymentVerificationError(
      'OWNER_MISMATCH',
      `Emitted vault owner ${emittedOwner} does not match user wallet ${input.expectedOwnerWallet}`,
      403,
    );
  }

  if (
    input.expectedAssetAddress &&
    emittedAsset !== input.expectedAssetAddress.toLowerCase()
  ) {
    throw new DeploymentVerificationError(
      'ASSET_MISMATCH',
      `Emitted asset ${emittedAsset} does not match configured asset ${input.expectedAssetAddress}`,
    );
  }

  let emittedDeploymentRef: string | undefined;
  if ((!isYield || isDaoYield) && matchedLog.args.deploymentRef !== undefined) {
    emittedDeploymentRef = String(matchedLog.args.deploymentRef);
    if (
      input.expectedDeploymentRef &&
      emittedDeploymentRef.toLowerCase() !== input.expectedDeploymentRef.toLowerCase()
    ) {
      throw new DeploymentVerificationError(
        'DEPLOYMENT_REF_MISMATCH',
        'Deployment reference in event does not match vault deployment reference',
      );
    }
  }

  // Verify factory registry recognizes the deployed clone
  const factoryContract = new ethers.Contract(
    expectedFactory,
    isYield ? MAONO_FACTORY_ABI : SAVINGS_FACTORY_ABI,
    provider,
  );
  const isLegitimate: boolean = await factoryContract.isLegitimateVault(input.contractAddress);
  if (!isLegitimate) {
    throw new DeploymentVerificationError(
      'UNRECOGNIZED_VAULT',
      'Deployed vault is not registered as legitimate by the expected factory',
    );
  }

  // Verify on-chain vault state
  const vaultContract = new ethers.Contract(
    input.contractAddress,
    isYield ? MAONO_VAULT_ABI : SAVINGS_VAULT_ABI,
    provider,
  );
  const [onChainOwner, onChainAsset] = await Promise.all([
    vaultContract.owner() as Promise<string>,
    vaultContract.asset() as Promise<string>,
  ]);

  if (onChainOwner.toLowerCase() !== input.expectedOwnerWallet.toLowerCase()) {
    throw new DeploymentVerificationError(
      'ONCHAIN_OWNER_MISMATCH',
      `On-chain owner ${onChainOwner} does not match user wallet`,
      403,
    );
  }

  if (isDaoYield) {
    const [onChainOwnershipType, onChainBeneficiaryTreasury, onChainBeneficiaryDaoId] = await Promise.all([
      vaultContract.ownershipType() as Promise<bigint>,
      vaultContract.beneficiaryTreasury() as Promise<string>,
      vaultContract.beneficiaryDaoId() as Promise<string>,
    ]);
    if (Number(onChainOwnershipType) !== 1) {
      throw new DeploymentVerificationError(
        'NOT_DAO_OWNED_VAULT',
        'On-chain MaonoVault is not initialized with DAO ownershipType',
      );
    }
    if (
      input.expectedBeneficiaryTreasury &&
      onChainBeneficiaryTreasury.toLowerCase() !== input.expectedBeneficiaryTreasury.toLowerCase()
    ) {
      throw new DeploymentVerificationError(
        'ONCHAIN_TREASURY_MISMATCH',
        'On-chain beneficiaryTreasury does not match DAO ChamaTreasury',
      );
    }

    // Verify canonical authority binding on the DAO controller contract
    const controllerContract = new ethers.Contract(onChainOwner, DAO_CONTROLLER_ABI, provider);
    try {
      const [ctrlTreasury, ctrlDaoId, ctrlThreshold] = await Promise.all([
        controllerContract.chamaTreasury() as Promise<string>,
        controllerContract.daoId() as Promise<string>,
        controllerContract.canonicalThreshold() as Promise<bigint>,
      ]);
      if (ctrlTreasury.toLowerCase() !== onChainBeneficiaryTreasury.toLowerCase()) {
        throw new DeploymentVerificationError(
          'CONTROLLER_TREASURY_MISMATCH',
          'DaoVaultController chamaTreasury does not match beneficiaryTreasury',
        );
      }
      if (ctrlDaoId.toLowerCase() !== onChainBeneficiaryDaoId.toLowerCase()) {
        throw new DeploymentVerificationError(
          'CONTROLLER_DAO_MISMATCH',
          'DaoVaultController daoId does not match vault beneficiaryDaoId',
        );
      }
      if (ctrlThreshold < 2n) {
        throw new DeploymentVerificationError(
          'INVALID_CANONICAL_THRESHOLD',
          'Canonical ChamaTreasury threshold must be >= 2',
        );
      }
    } catch (err) {
      if (err instanceof DeploymentVerificationError) throw err;
      throw new DeploymentVerificationError(
        'INVALID_DAO_CONTROLLER',
        'On-chain DAO owner must be a valid DaoVaultController bound to ChamaTreasury',
      );
    }

    if (input.expectedBeneficiaryDaoId) {
      const treasuryContract = new ethers.Contract(onChainBeneficiaryTreasury, CHAMA_TREASURY_ID_ABI, provider);
      try {
        const treasuryDaoStr = await (treasuryContract.daoId() as Promise<string>);
        if (treasuryDaoStr !== input.expectedBeneficiaryDaoId) {
          throw new DeploymentVerificationError(
            'TREASURY_DAO_ID_MISMATCH',
            'ChamaTreasury daoId does not match expected DAO ID',
          );
        }
      } catch (err) {
        if (err instanceof DeploymentVerificationError) throw err;
      }
    }
  }

  if (
    input.expectedAssetAddress &&
    onChainAsset.toLowerCase() !== input.expectedAssetAddress.toLowerCase()
  ) {
    throw new DeploymentVerificationError(
      'ONCHAIN_ASSET_MISMATCH',
      `On-chain asset ${onChainAsset} does not match configured asset`,
    );
  }

  let withdrawalPolicy: number | undefined;
  let vaultMaturityAt: number | undefined;
  if (isYield) {
    // Verify implementation was emitted by MaonoVaultFactory and clone points to factory as platformAdmin
    const emittedImpl = String(matchedLog.args.implementation || '');
    if (!/^0x[a-fA-F0-9]{40}$/.test(emittedImpl) || emittedImpl === ethers.ZeroAddress) {
      throw new DeploymentVerificationError(
        'INVALID_IMPLEMENTATION',
        'MaonoVault deployment event missing valid implementation address',
      );
    }
    const platformAdmin: string = await vaultContract.platformAdmin();
    if (platformAdmin.toLowerCase() !== expectedFactory.toLowerCase()) {
      throw new DeploymentVerificationError(
        'PLATFORM_ADMIN_MISMATCH',
        'MaonoVault platformAdmin does not match expected MaonoVaultFactory',
      );
    }
  } else {
    const [policyRaw, maturityRaw] = await Promise.all([
      vaultContract.withdrawalPolicy(),
      vaultContract.vaultMaturityAt(),
    ]);
    withdrawalPolicy = Number(policyRaw);
    vaultMaturityAt = Number(maturityRaw);

    if (input.vaultType === 'locked_savings' && withdrawalPolicy === 0) {
      throw new DeploymentVerificationError(
        'POLICY_MISMATCH',
        'Locked savings vault cannot use FLEXIBLE on-chain withdrawal policy',
      );
    }
    if (
      input.expectedLockedUntil &&
      withdrawalPolicy === 1 &&
      Math.abs(vaultMaturityAt - Math.floor(input.expectedLockedUntil.getTime() / 1000)) > 300
    ) {
      throw new DeploymentVerificationError(
        'MATURITY_MISMATCH',
        'On-chain vault maturity timestamp does not match configured lock date',
      );
    }
  }

  return {
    verified: true,
    chainId: actualChainId,
    factoryAddress: expectedFactory,
    contractAddress: input.contractAddress,
    deploymentTxHash: input.deploymentTxHash,
    onChainOwner,
    onChainAsset,
    deploymentRef: emittedDeploymentRef,
    withdrawalPolicy,
    vaultMaturityAt,
    blockNumber: Number(receipt.blockNumber),
  };
}

export function resolveExpectedControllerFactoryAddress(chainId?: number): string | null {
  if (chainId && process.env[`DAO_VAULT_CONTROLLER_FACTORY_${chainId}`]) {
    return process.env[`DAO_VAULT_CONTROLLER_FACTORY_${chainId}`]!;
  }
  return process.env.DAO_VAULT_CONTROLLER_FACTORY_ADDRESS || null;
}

const CONTROLLER_FACTORY_ABI = [
  'event DaoVaultControllerDeployed(address indexed controller, address indexed chamaTreasury, bytes32 indexed daoId, address deployedBy, uint256 timestamp)',
  'function isLegitimateController(address controller) view returns (bool)',
  'function controllerByTreasury(address chamaTreasury) view returns (address)',
];

export interface ControllerVerificationInput {
  daoId: string;
  controllerAddress: string;
  deploymentTxHash: string;
  expectedTreasuryAddress: string;
  expectedChainId?: number;
  expectedFactoryAddress?: string;
}

export interface VerifiedControllerResult {
  verified: true;
  chainId: number;
  factoryAddress: string;
  controllerAddress: string;
  deploymentTxHash: string;
  chamaTreasury: string;
  daoIdHash: string;
  canonicalThreshold: number;
  blockNumber: number;
}

export async function verifyOnChainControllerDeployment(
  input: ControllerVerificationInput,
  injectedProvider?: ethers.Provider,
): Promise<VerifiedControllerResult> {
  if (!/^0x[a-fA-F0-9]{40}$/.test(input.controllerAddress)) {
    throw new DeploymentVerificationError('INVALID_CONTROLLER_ADDRESS', 'Valid controllerAddress (0x...) is required');
  }
  if (!/^0x[a-fA-F0-9]{64}$/.test(input.deploymentTxHash)) {
    throw new DeploymentVerificationError('INVALID_TX_HASH', 'Valid deploymentTxHash (0x...) is required');
  }
  if (!/^0x[a-fA-F0-9]{40}$/.test(input.expectedTreasuryAddress)) {
    throw new DeploymentVerificationError('TREASURY_REQUIRED', 'DAO must have a valid ChamaTreasury address');
  }

  const expectedFactory =
    input.expectedFactoryAddress || resolveExpectedControllerFactoryAddress(input.expectedChainId);
  if (!expectedFactory || !/^0x[a-fA-F0-9]{40}$/.test(expectedFactory)) {
    throw new DeploymentVerificationError(
      'CONTROLLER_FACTORY_NOT_CONFIGURED',
      'DaoVaultControllerFactory address is not configured for this network',
      503,
    );
  }

  let provider = injectedProvider;
  if (!provider) {
    const chainId = input.expectedChainId ?? 42220;
    const rpcUrl = resolveRpcUrlForChain(chainId);
    if (!rpcUrl) {
      throw new DeploymentVerificationError('RPC_NOT_CONFIGURED', `No RPC provider configured for chainId ${chainId}`, 503);
    }
    provider = new ethers.JsonRpcProvider(rpcUrl);
  }

  const network = await provider.getNetwork();
  const actualChainId = Number(network.chainId);
  if (input.expectedChainId !== undefined && actualChainId !== input.expectedChainId) {
    throw new DeploymentVerificationError(
      'CHAIN_MISMATCH',
      `Chain ID mismatch: expected ${input.expectedChainId}, connected provider is ${actualChainId}`,
    );
  }

  const [tx, receipt] = await Promise.all([
    provider.getTransaction(input.deploymentTxHash),
    provider.getTransactionReceipt(input.deploymentTxHash),
  ]);
  if (!tx || !receipt) {
    throw new DeploymentVerificationError('RECEIPT_NOT_FOUND', 'Controller deployment receipt not found on chain');
  }
  if (receipt.status !== 1) {
    throw new DeploymentVerificationError('DEPLOYMENT_TX_FAILED', 'Controller deployment transaction failed on chain');
  }

  const txTarget = (receipt.to || tx.to || '').toLowerCase();
  if (txTarget !== expectedFactory.toLowerCase()) {
    throw new DeploymentVerificationError(
      'WRONG_FACTORY',
      `Controller deployment targeted ${txTarget || 'null'}, expected ${expectedFactory}`,
    );
  }

  const factoryIface = new ethers.Interface(CONTROLLER_FACTORY_ABI);
  let matchedLog: ethers.LogDescription | null = null;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== expectedFactory.toLowerCase()) continue;
    try {
      const parsed = factoryIface.parseLog({ topics: [...log.topics], data: log.data });
      if (parsed?.name === 'DaoVaultControllerDeployed') {
        matchedLog = parsed;
        break;
      }
    } catch {
      // ignore non-matching logs
    }
  }
  if (!matchedLog) {
    throw new DeploymentVerificationError(
      'CONTROLLER_EVENT_MISSING',
      'Transaction did not emit DaoVaultControllerDeployed from expected factory',
    );
  }

  const emittedCtrl = String(matchedLog.args.controller).toLowerCase();
  const emittedTreasury = String(matchedLog.args.chamaTreasury).toLowerCase();
  const emittedDaoHash = String(matchedLog.args.daoId).toLowerCase();
  if (emittedCtrl !== input.controllerAddress.toLowerCase()) {
    throw new DeploymentVerificationError('CONTROLLER_ADDRESS_MISMATCH', 'Emitted controller address does not match request');
  }
  if (emittedTreasury !== input.expectedTreasuryAddress.toLowerCase()) {
    throw new DeploymentVerificationError('CONTROLLER_TREASURY_MISMATCH', 'Emitted ChamaTreasury does not match DAO treasury');
  }

  const expectedDaoHash = ethers.keccak256(ethers.toUtf8Bytes(input.daoId)).toLowerCase();
  if (emittedDaoHash !== expectedDaoHash) {
    throw new DeploymentVerificationError('CONTROLLER_DAO_MISMATCH', 'Emitted daoId does not match this DAO');
  }

  const factoryContract = new ethers.Contract(expectedFactory, CONTROLLER_FACTORY_ABI, provider);
  const [isLegit, registeredCtrl] = await Promise.all([
    factoryContract.isLegitimateController(input.controllerAddress) as Promise<boolean>,
    factoryContract.controllerByTreasury(input.expectedTreasuryAddress) as Promise<string>,
  ]);
  if (!isLegit || registeredCtrl.toLowerCase() !== input.controllerAddress.toLowerCase()) {
    throw new DeploymentVerificationError(
      'UNRECOGNIZED_CONTROLLER',
      'Controller is not registered as canonical for this ChamaTreasury in DaoVaultControllerFactory',
    );
  }

  const controllerContract = new ethers.Contract(input.controllerAddress, DAO_CONTROLLER_ABI, provider);
  const [ctrlTreasury, ctrlDaoId, ctrlThreshold] = await Promise.all([
    controllerContract.chamaTreasury() as Promise<string>,
    controllerContract.daoId() as Promise<string>,
    controllerContract.canonicalThreshold() as Promise<bigint>,
  ]);
  if (ctrlTreasury.toLowerCase() !== input.expectedTreasuryAddress.toLowerCase()) {
    throw new DeploymentVerificationError('CONTROLLER_TREASURY_MISMATCH', 'On-chain controller chamaTreasury mismatch');
  }
  if (ctrlDaoId.toLowerCase() !== expectedDaoHash) {
    throw new DeploymentVerificationError('CONTROLLER_DAO_MISMATCH', 'On-chain controller daoId mismatch');
  }
  if (ctrlThreshold < 2n) {
    throw new DeploymentVerificationError('INVALID_CANONICAL_THRESHOLD', 'Canonical ChamaTreasury threshold must be >= 2');
  }

  const treasuryContract = new ethers.Contract(input.expectedTreasuryAddress, CHAMA_TREASURY_ID_ABI, provider);
  const treasuryDaoStr = await (treasuryContract.daoId() as Promise<string>);
  if (treasuryDaoStr !== input.daoId) {
    throw new DeploymentVerificationError('TREASURY_DAO_ID_MISMATCH', 'ChamaTreasury daoId does not match expected DAO');
  }

  return {
    verified: true,
    chainId: actualChainId,
    factoryAddress: expectedFactory,
    controllerAddress: input.controllerAddress,
    deploymentTxHash: input.deploymentTxHash,
    chamaTreasury: input.expectedTreasuryAddress,
    daoIdHash: expectedDaoHash,
    canonicalThreshold: Number(ctrlThreshold),
    blockNumber: Number(receipt.blockNumber),
  };
}
