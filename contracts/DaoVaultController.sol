// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IChamaTreasuryAuthority {
    function daoId() external view returns (string memory);
    function isSigner(address account) external view returns (bool);
    function requiredSignatures() external view returns (uint256);
    function signerEpoch() external view returns (uint256);
    function getProposal(uint256 proposalId)
        external
        view
        returns (
            uint8 proposalType,
            address proposedBy,
            address recipient,
            uint256 amount,
            uint256 amountKES,
            string memory reason,
            uint8 status,
            uint256 confirmations,
            uint256 executableAfter,
            bool cancelled,
            uint256 loanApyBp
        );
}

interface IMaonoVaultFactoryDao {
    function deployDaoVault(
        address asset,
        string memory name,
        string memory symbol,
        uint256 vaultType,
        address daoOwner,
        bytes32 daoId,
        address beneficiaryTreasury,
        bytes32 deploymentRef
    ) external returns (address vault);
}

interface IMaonoVaultDao {
    function asset() external view returns (address);
    function deposit(uint256 assets, address receiver) external returns (uint256);
    function redeem(uint256 shares, address receiver, address shareOwner) external returns (uint256);
    function approveStrategyManager(uint256 amount) external;
    function revokeStrategyManagerApproval() external;
    function pause() external;
    function unpause() external;
}

/**
 * @title DaoVaultController
 * @notice Thin execution adapter that derives 100% of its governance authority
 *         live from the canonical `ChamaTreasury` contract.
 * @dev Governance & Capital Safety Model:
 *      - `ChamaTreasury` intentionally prohibits arbitrary calldata (`AdminAction` is a closed enum)
 *        and `proposeWithdrawal` only specifies `(recipient, amount, ProposalType)`.
 *      - Therefore, `ChamaTreasury` approves & executes the capital disbursement to this controller,
 *        and `DaoVaultController` (using the exact same canonical signers, threshold, and epoch)
 *        binds each executed `treasuryProposalId` (`ProposalType.INVESTMENT`, `ProposalStatus.EXECUTED`)
 *        to a target `MaonoVault` and prevents replay or unbacked funding.
 *      - `sweepIdleToTreasury()` cannot sweep funds reserved by active `FUND_VAULT` proposals in the
 *        current `signerEpoch`, and `nonReentrant` prevents sweeping during an active deposit/redeem.
 */
contract DaoVaultController is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 private constant PROPOSAL_TYPE_INVESTMENT = 2;
    uint8 private constant PROPOSAL_STATUS_EXECUTED = 2;

    enum ActionKind {
        DEPLOY_VAULT,
        FUND_VAULT,
        REDEEM_TO_TREASURY,
        APPROVE_STRATEGY_MANAGER,
        REVOKE_STRATEGY_MANAGER,
        PAUSE_VAULT,
        UNPAUSE_VAULT
    }

    struct ActionProposal {
        uint256 id;
        ActionKind kind;
        address target;
        address asset;
        uint256 amount;
        bytes32 ref;
        string name;
        string symbol;
        uint256 vaultType;
        uint256 epoch;
        uint256 treasuryProposalId;
        uint256 confirmations;
        bool executed;
        bool cancelled;
    }

    address public immutable chamaTreasury;
    bytes32 public immutable daoId;
    uint256 public nextActionId = 1;

    mapping(uint256 => ActionProposal) public actions;
    mapping(uint256 => mapping(address => bool)) public confirmedBy;
    mapping(uint256 => bool) public executedTreasuryProposals;
    mapping(uint256 => mapping(address => uint256)) public reservedInEpoch;

    event ActionProposed(uint256 indexed actionId, ActionKind kind, address indexed proposer, uint256 epoch);
    event ActionConfirmed(uint256 indexed actionId, address indexed signer, uint256 confirmations, uint256 epoch);
    event ActionCancelled(uint256 indexed actionId, address indexed cancelledBy);
    event ActionExecuted(uint256 indexed actionId, ActionKind kind, address resultAddress, uint256 resultAmount);
    event TokensSweptToTreasury(address indexed token, address indexed treasury, uint256 amount);

    error ZeroAddress();
    error InvalidAmount();
    error InvalidCanonicalTreasury();
    error NotCanonicalTreasurySigner(address caller);
    error ActionNotFound(uint256 actionId);
    error AlreadyConfirmed(uint256 actionId, address signer);
    error AlreadyExecuted(uint256 actionId);
    error AlreadyCancelled(uint256 actionId);
    error StaleProposalEpoch(uint256 proposalEpoch, uint256 currentEpoch);
    error InsufficientConfirmations(uint256 have, uint256 need);
    error InsufficientControllerBalance(uint256 needed, uint256 available);
    error InvalidTreasuryProposal(uint256 treasuryProposalId);
    error TreasuryProposalAlreadyUsed(uint256 treasuryProposalId);
    error VaultAssetMismatch(address expected, address actual);

    modifier onlyCanonicalSigner() {
        if (!IChamaTreasuryAuthority(chamaTreasury).isSigner(msg.sender)) {
            revert NotCanonicalTreasurySigner(msg.sender);
        }
        _;
    }

    constructor(address _chamaTreasury) {
        if (_chamaTreasury == address(0)) revert ZeroAddress();
        string memory rawDaoId = IChamaTreasuryAuthority(_chamaTreasury).daoId();
        if (bytes(rawDaoId).length == 0) revert InvalidCanonicalTreasury();
        if (IChamaTreasuryAuthority(_chamaTreasury).requiredSignatures() < 2) {
            revert InvalidCanonicalTreasury();
        }
        chamaTreasury = _chamaTreasury;
        daoId = keccak256(bytes(rawDaoId));
    }

    function isCanonicalSigner(address account) external view returns (bool) {
        return IChamaTreasuryAuthority(chamaTreasury).isSigner(account);
    }

    function canonicalThreshold() external view returns (uint256) {
        return IChamaTreasuryAuthority(chamaTreasury).requiredSignatures();
    }

    function canonicalEpoch() external view returns (uint256) {
        return IChamaTreasuryAuthority(chamaTreasury).signerEpoch();
    }

    function proposeDeployVault(
        address factory,
        address asset,
        string calldata name,
        string calldata symbol,
        uint256 vaultType,
        bytes32 deploymentRef
    ) external onlyCanonicalSigner returns (uint256 actionId) {
        if (factory == address(0) || asset == address(0)) revert ZeroAddress();
        actionId = _createProposal(ActionKind.DEPLOY_VAULT, factory, asset, 0, deploymentRef, name, symbol, vaultType, 0);
    }

    /**
     * @notice Propose funding `vault` using an already-executed `ChamaTreasury` INVESTMENT proposal.
     */
    function proposeFundVault(
        address vault,
        address asset,
        uint256 amount,
        uint256 treasuryProposalId
    ) external onlyCanonicalSigner returns (uint256 actionId) {
        if (vault == address(0) || asset == address(0)) revert ZeroAddress();
        if (amount == 0) revert InvalidAmount();
        if (IMaonoVaultDao(vault).asset() != asset) {
            revert VaultAssetMismatch(IMaonoVaultDao(vault).asset(), asset);
        }
        _validateTreasuryInvestmentProposal(treasuryProposalId, amount);

        uint256 currentEpoch = IChamaTreasuryAuthority(chamaTreasury).signerEpoch();
        uint256 bal = IERC20(asset).balanceOf(address(this));
        uint256 reserved = reservedInEpoch[currentEpoch][asset];
        uint256 unreserved = bal > reserved ? bal - reserved : 0;
        if (unreserved < amount) revert InsufficientControllerBalance(amount, unreserved);

        reservedInEpoch[currentEpoch][asset] = reserved + amount;
        actionId = _createProposal(ActionKind.FUND_VAULT, vault, asset, amount, bytes32(0), "", "", 0, treasuryProposalId);
    }

    function proposeRedeemToTreasury(
        address vault,
        uint256 shares
    ) external onlyCanonicalSigner returns (uint256 actionId) {
        if (vault == address(0)) revert ZeroAddress();
        if (shares == 0) revert InvalidAmount();
        actionId = _createProposal(ActionKind.REDEEM_TO_TREASURY, vault, address(0), shares, bytes32(0), "", "", 0, 0);
    }

    function proposeApproveStrategyManager(
        address vault,
        uint256 amount
    ) external onlyCanonicalSigner returns (uint256 actionId) {
        if (vault == address(0)) revert ZeroAddress();
        actionId = _createProposal(ActionKind.APPROVE_STRATEGY_MANAGER, vault, address(0), amount, bytes32(0), "", "", 0, 0);
    }

    function proposeRevokeStrategyManager(address vault) external onlyCanonicalSigner returns (uint256 actionId) {
        if (vault == address(0)) revert ZeroAddress();
        actionId = _createProposal(ActionKind.REVOKE_STRATEGY_MANAGER, vault, address(0), 0, bytes32(0), "", "", 0, 0);
    }

    function proposePauseVault(address vault) external onlyCanonicalSigner returns (uint256 actionId) {
        if (vault == address(0)) revert ZeroAddress();
        actionId = _createProposal(ActionKind.PAUSE_VAULT, vault, address(0), 0, bytes32(0), "", "", 0, 0);
    }

    function proposeUnpauseVault(address vault) external onlyCanonicalSigner returns (uint256 actionId) {
        if (vault == address(0)) revert ZeroAddress();
        actionId = _createProposal(ActionKind.UNPAUSE_VAULT, vault, address(0), 0, bytes32(0), "", "", 0, 0);
    }

    function confirmAction(uint256 actionId) external onlyCanonicalSigner {
        ActionProposal storage p = actions[actionId];
        if (p.id == 0) revert ActionNotFound(actionId);
        if (p.executed) revert AlreadyExecuted(actionId);
        if (p.cancelled) revert AlreadyCancelled(actionId);

        uint256 currentEpoch = IChamaTreasuryAuthority(chamaTreasury).signerEpoch();
        if (p.epoch != currentEpoch) revert StaleProposalEpoch(p.epoch, currentEpoch);
        if (confirmedBy[actionId][msg.sender]) revert AlreadyConfirmed(actionId, msg.sender);

        confirmedBy[actionId][msg.sender] = true;
        p.confirmations++;
        emit ActionConfirmed(actionId, msg.sender, p.confirmations, currentEpoch);
    }

    function cancelAction(uint256 actionId) external onlyCanonicalSigner {
        ActionProposal storage p = actions[actionId];
        if (p.id == 0) revert ActionNotFound(actionId);
        if (p.executed) revert AlreadyExecuted(actionId);
        if (p.cancelled) revert AlreadyCancelled(actionId);

        p.cancelled = true;
        if (p.kind == ActionKind.FUND_VAULT) {
            uint256 res = reservedInEpoch[p.epoch][p.asset];
            reservedInEpoch[p.epoch][p.asset] = res >= p.amount ? res - p.amount : 0;
        }
        emit ActionCancelled(actionId, msg.sender);
    }

    function executeAction(uint256 actionId)
        external
        onlyCanonicalSigner
        nonReentrant
        returns (address resultAddr, uint256 resultAmt)
    {
        ActionProposal storage p = actions[actionId];
        if (p.id == 0) revert ActionNotFound(actionId);
        if (p.executed) revert AlreadyExecuted(actionId);
        if (p.cancelled) revert AlreadyCancelled(actionId);

        uint256 currentEpoch = IChamaTreasuryAuthority(chamaTreasury).signerEpoch();
        if (p.epoch != currentEpoch) revert StaleProposalEpoch(p.epoch, currentEpoch);

        uint256 threshold = IChamaTreasuryAuthority(chamaTreasury).requiredSignatures();
        if (p.confirmations < threshold) revert InsufficientConfirmations(p.confirmations, threshold);

        p.executed = true;

        if (p.kind == ActionKind.DEPLOY_VAULT) {
            resultAddr = IMaonoVaultFactoryDao(p.target).deployDaoVault(
                p.asset,
                p.name,
                p.symbol,
                p.vaultType,
                address(this),
                daoId,
                chamaTreasury,
                p.ref
            );
        } else if (p.kind == ActionKind.FUND_VAULT) {
            _validateTreasuryInvestmentProposal(p.treasuryProposalId, p.amount);
            executedTreasuryProposals[p.treasuryProposalId] = true;
            uint256 res = reservedInEpoch[p.epoch][p.asset];
            reservedInEpoch[p.epoch][p.asset] = res >= p.amount ? res - p.amount : 0;

            uint256 bal = IERC20(p.asset).balanceOf(address(this));
            if (bal < p.amount) revert InsufficientControllerBalance(p.amount, bal);
            IERC20(p.asset).forceApprove(p.target, p.amount);
            resultAmt = IMaonoVaultDao(p.target).deposit(p.amount, address(this));
            IERC20(p.asset).forceApprove(p.target, 0);
        } else if (p.kind == ActionKind.REDEEM_TO_TREASURY) {
            resultAmt = IMaonoVaultDao(p.target).redeem(p.amount, chamaTreasury, address(this));
            resultAddr = chamaTreasury;
        } else if (p.kind == ActionKind.APPROVE_STRATEGY_MANAGER) {
            IMaonoVaultDao(p.target).approveStrategyManager(p.amount);
        } else if (p.kind == ActionKind.REVOKE_STRATEGY_MANAGER) {
            IMaonoVaultDao(p.target).revokeStrategyManagerApproval();
        } else if (p.kind == ActionKind.PAUSE_VAULT) {
            IMaonoVaultDao(p.target).pause();
        } else if (p.kind == ActionKind.UNPAUSE_VAULT) {
            IMaonoVaultDao(p.target).unpause();
        }

        emit ActionExecuted(actionId, p.kind, resultAddr, resultAmt);
    }

    /**
     * @notice Safe, idempotent recovery sweep: returns only unreserved idle tokens
     *         (never tokens reserved by active `FUND_VAULT` proposals in the current epoch).
     */
    function sweepIdleToTreasury(address token) external onlyCanonicalSigner nonReentrant returns (uint256 swept) {
        if (token == address(0)) revert ZeroAddress();
        uint256 currentEpoch = IChamaTreasuryAuthority(chamaTreasury).signerEpoch();
        uint256 bal = IERC20(token).balanceOf(address(this));
        uint256 reserved = reservedInEpoch[currentEpoch][token];
        swept = bal > reserved ? bal - reserved : 0;
        if (swept > 0) {
            IERC20(token).safeTransfer(chamaTreasury, swept);
        }
        emit TokensSweptToTreasury(token, chamaTreasury, swept);
    }

    function _validateTreasuryInvestmentProposal(uint256 treasuryProposalId, uint256 expectedAmount) internal view {
        if (executedTreasuryProposals[treasuryProposalId]) {
            revert TreasuryProposalAlreadyUsed(treasuryProposalId);
        }
        try IChamaTreasuryAuthority(chamaTreasury).getProposal(treasuryProposalId) returns (
            uint8 proposalType,
            address,
            address recipient,
            uint256 amount,
            uint256,
            string memory,
            uint8 status,
            uint256,
            uint256,
            bool cancelled,
            uint256
        ) {
            if (
                cancelled ||
                proposalType != PROPOSAL_TYPE_INVESTMENT ||
                status != PROPOSAL_STATUS_EXECUTED ||
                recipient != address(this) ||
                amount < expectedAmount
            ) {
                revert InvalidTreasuryProposal(treasuryProposalId);
            }
        } catch {
            revert InvalidTreasuryProposal(treasuryProposalId);
        }
    }

    function _createProposal(
        ActionKind kind,
        address target,
        address asset,
        uint256 amount,
        bytes32 ref,
        string memory name,
        string memory symbol,
        uint256 vaultType,
        uint256 treasuryProposalId
    ) internal returns (uint256 actionId) {
        uint256 currentEpoch = IChamaTreasuryAuthority(chamaTreasury).signerEpoch();
        actionId = nextActionId++;
        ActionProposal storage p = actions[actionId];
        p.id = actionId;
        p.kind = kind;
        p.target = target;
        p.asset = asset;
        p.amount = amount;
        p.ref = ref;
        p.name = name;
        p.symbol = symbol;
        p.vaultType = vaultType;
        p.epoch = currentEpoch;
        p.treasuryProposalId = treasuryProposalId;
        p.confirmations = 1;
        confirmedBy[actionId][msg.sender] = true;

        emit ActionProposed(actionId, kind, msg.sender, currentEpoch);
        emit ActionConfirmed(actionId, msg.sender, 1, currentEpoch);
    }
}
