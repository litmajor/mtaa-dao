// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/proxy/utils/Initializable.sol";

// Minimal interface for notifying modules (implemented in RotationModule)
interface IRotationModule {
    function onTreasuryProposalExecuted(uint256 proposalId, address recipient, uint256 amount) external;
}

// Minimal interface for StrategyRegistry integration
interface IStrategyRegistry {
    function isStrategyActive(uint256 strategyId) external view returns (bool);
}

// Minimal interface for FloatingAPYCalculator
interface IFloatingAPYCalculator {
    function getCurrentAPY() external view returns (uint256);
}

// Platform-level settings. The platform can change only these values, and the treasury bounds
// the fee itself. The registry has no power over signers, thresholds, timelocks or funds.
interface IPlatformRegistry {
    function feeBps() external view returns (uint256);
    function feeCollector() external view returns (address);
    function strategyRegistry() external view returns (address);
    function apyCalculator() external view returns (address);
}

/**
 * @title ChamaTreasury v2
 * @notice On-chain treasury for informal savings groups (chamas)
 *
 * Authority model
 * - There is no deployer role. initialize() runs once from the factory; nothing privileged remains.
 * - Every privileged change (signers, threshold, timelocks, going live, pause, modules, subscription
 *   pulls) is an ADMIN proposal: proposed by a signer, confirmed by the threshold of signers,
 *   executed after the large timelock.
 * - The platform registry supplies the fee and collector. The treasury caps the fee itself.
 *
 * Approvals
 * - A signer's proposal counts as that signer's first approval. Threshold means exactly what it says:
 *   a proposal needs `threshold` distinct approvals. The threshold is at least 2, so a proposer can
 *   never execute alone.
 * - A signer-set epoch invalidates every pending proposal whenever signers or the threshold change,
 *   or the treasury goes live.
 * - Proposals expire.
 *
 * Modes: LEDGER_ONLY (records only, no token movement) then LIVE_VAULT (real stablecoin). The switch
 * is one way and needs a quorum.
 */
contract ChamaTreasury is ReentrancyGuard, Initializable {
    using SafeERC20 for IERC20;

    uint256 public constant VERSION = 2;

    // =========================================================================
    // ENUMS
    // =========================================================================

    enum TreasuryMode {
        LEDGER_ONLY,  // Manual recording, no real token transfers
        LIVE_VAULT    // Real stablecoin deposits and withdrawals
    }

    enum ProposalStatus {
        PENDING,    // Awaiting approvals
        APPROVED,   // Enough approvals, in timelock
        EXECUTED,   // Completed
        CANCELLED   // Cancelled
    }

    enum ProposalType {
        WITHDRAWAL,
        LOAN,
        INVESTMENT,
        PENALTY,
        SIGNER_CHANGE
    }

    enum ProposalKind {
        WITHDRAWAL,
        ADMIN
    }

    // The complete list of privileged actions. There is no arbitrary calldata.
    enum AdminAction {
        ADD_SIGNER,         // target = new signer, text = name
        REMOVE_SIGNER,      // target = signer to remove
        SWAP_SIGNER,        // target = old signer, target2 = new signer, text = name
        SET_THRESHOLD,      // a = new threshold
        SET_TIMELOCKS,      // a = small limit, b = small delay, c = large delay
        ACTIVATE_LIVE,      // one way switch to LIVE_VAULT
        SET_PAUSE,          // a = pause duration in seconds (0 = unpause)
        SET_APPROVED_MODULE,// target = module, a = 1 approve / 0 revoke
        SET_SUBSCRIPTION,   // target = manager (0 disables), a = cap per pull
        SET_FAST_LANE       // a = daily fast-lane cap, b = share of the balance in basis points
    }

    // =========================================================================
    // STRUCTS
    // =========================================================================

    struct Proposal {
        uint256 id;
        ProposalKind kind;
        ProposalType proposalType;
        address proposedBy;
        address recipient;
        uint256 amount;             // stablecoin units (18 decimals)
        uint256 amountKES;          // KES display amount (off-chain reference)
        uint256 loanApyBp;
        uint256 strategyId;
        string reason;
        ProposalStatus status;
        uint256 confirmations;
        uint256 required;           // approvals needed, fixed at creation
        uint256 createdAt;
        uint256 executableAfter;    // timelock expiry
        uint256 expiresAt;
        uint256 epoch;              // signer epoch at creation
        uint256 cancelVotes;
        uint256 fastCharge;         // amount drawn from the fast-lane budget at creation (0 = slow lane)
        mapping(address => bool) confirmedBy;
        mapping(address => bool) cancelVotedBy;
    }

    struct AdminPayload {
        AdminAction action;
        address target;
        address target2;
        uint256 a;
        uint256 b;
        uint256 c;
        string text;
    }

    struct ContributionRecord {
        uint256 totalAmountStable;
        uint256 totalAmountKES;
        uint256 contributionCount;
        uint256 lastContribution;
        uint256 missedCount;
    }

    struct SignerInfo {
        address addr;
        string name;
        uint256 addedAt;
        bool active;
    }

    struct InitParams {
        string chamaName;
        string daoId;
        address[] signers;
        string[] signerNames;
        uint256 threshold;
        address stablecoin;
        address registry;
        uint256 smallTransferLimit;
        uint256 smallTransferDelay;
        uint256 largeTransferDelay;
        uint256 fastLaneCap;        // most that may take the short delay in any rolling day
        uint256 fastLaneBps;        // ...and never more than this share of the balance
    }

    // =========================================================================
    // CONSTANTS
    // =========================================================================

    uint256 public constant MIN_SIGNERS = 3;
    uint256 public constant MAX_SIGNERS = 10;
    uint256 public constant MIN_THRESHOLD = 2;
    /** The treasury never charges more than this, whatever the registry says. */
    uint256 public constant MAX_FEE_BPS = 100;
    uint256 public constant MIN_DELAY = 1 hours;
    /** The long delay can never be set below this, so a compromised quorum cannot shrink the window
     *  in which honest signers and members can notice a large withdrawal. */
    uint256 public constant MIN_LARGE_DELAY = 6 hours;
    uint256 public constant MAX_DELAY = 30 days;
    uint256 public constant EXPIRY_WINDOW = 7 days;
    uint256 public constant PAUSE_MAX = 24 hours;      // single signer emergency pause
    uint256 public constant PAUSE_COOLDOWN = 24 hours; // gap after an emergency pause ends
    uint256 public constant MAX_QUORUM_PAUSE = 30 days;
    uint256 public constant SUBSCRIPTION_INTERVAL = 28 days;
    /** Loosening the delays or the fast-lane budget always waits at least this long, so a
     *  compromised quorum cannot shorten its own detection window and drain inside it. */
    uint256 public constant SECURITY_DELAY = 3 days;
    uint256 public constant FAST_LANE_WINDOW = 1 days;
    uint256 public constant MAX_FAST_LANE_BPS = 5000;

    // =========================================================================
    // STATE
    // =========================================================================

    string public chamaName;
    string public daoId;

    TreasuryMode public mode;
    IERC20 public stablecoin;
    IPlatformRegistry public registry;

    address[] public signers;
    mapping(address => bool) public isSigner;
    mapping(address => SignerInfo) public signerInfo;
    uint256 public requiredSignatures;
    /** Bumps on every signer or threshold change and on going live. Pending proposals die with it. */
    uint256 public signerEpoch;

    uint256 public smallTransferLimit;
    uint256 public smallTransferDelay;
    uint256 public largeTransferDelay;

    /** Rolling fast-lane budget (live mode). Withdrawals within it use smallTransferDelay; the rest wait largeTransferDelay. */
    uint256 public fastLaneCap;
    uint256 public fastLaneBps;
    /** Packed into one slot on purpose: every update is a single write, so the gas of a proposal or
     *  a cancel does not depend on which second the block lands in (a wallet's estimate stays valid). */
    uint128 public fastLaneUsed;
    uint64 public fastLaneUsedAt;

    uint256 public proposalCount;
    mapping(uint256 => Proposal) private proposals;
    mapping(uint256 => AdminPayload) private adminPayloads;
    mapping(address => bool) public approvedProposers;

    // Pause: while block.timestamp < pausedUntil the treasury is paused.
    uint256 public pausedUntil;
    uint256 public emergencyPauseAvailableAt;

    // Opt-in subscription pull, granted by quorum and bounded.
    address public subscriptionManager;
    uint256 public subscriptionCap;
    uint256 public lastSubscriptionPull;

    address[] public members;
    mapping(address => bool) public isMember;
    mapping(address => ContributionRecord) public contributions;
    uint256 public totalContributionsStable;
    uint256 public totalContributionsKES;

    // =========================================================================
    // EVENTS
    // =========================================================================

    event ContributionRecorded(
        address indexed member, uint256 amountStable, uint256 amountKES,
        string referenceCode, address recordedBy, uint256 timestamp
    );
    event ContributionDeposited(address indexed member, uint256 amount, uint256 timestamp);
    event ProposalCreated(
        uint256 indexed proposalId, ProposalType proposalType, address indexed proposedBy,
        address indexed recipient, uint256 amount, uint256 executableAfter
    );
    event AdminProposalCreated(
        uint256 indexed proposalId, AdminAction action, address indexed proposedBy,
        address target, address target2, uint256 a, uint256 b, uint256 c
    );
    event ProposalConfirmed(uint256 indexed proposalId, address indexed confirmedBy, uint256 totalConfirmations);
    event ProposalExecuted(uint256 indexed proposalId, address indexed executedBy, address indexed recipient, uint256 amount);
    event ProposalCancelled(uint256 indexed proposalId, address indexed cancelledBy);
    event CancelVoted(uint256 indexed proposalId, address indexed voter, uint256 votes);
    event ConfirmationRevoked(uint256 indexed proposalId, address indexed revokedBy);
    event SignerAdded(address indexed signer, string name);
    event SignerRemoved(address indexed signer);
    event SignerSwapped(address indexed oldSigner, address indexed newSigner, string name);
    event ThresholdUpdated(uint256 newThreshold);
    event EpochBumped(uint256 newEpoch);
    event MemberAdded(address indexed member);
    event ModeActivated(TreasuryMode newMode, uint256 timestamp);
    event TimelockUpdated(uint256 smallLimit, uint256 smallDelay, uint256 largeDelay);
    event FastLaneUpdated(uint256 cap, uint256 bps);
    event PausedUntil(uint256 until, address indexed by);
    event ApprovedProposerUpdated(address indexed proposer, bool approved);
    event SubscriptionConfigured(address indexed manager, uint256 capPerPull);
    event MissedContribution(address indexed member, uint256 cycleTimestamp);

    // =========================================================================
    // ERRORS
    // =========================================================================

    error NotSigner();
    error NotMember();
    error AlreadySigner();
    error InvalidSignerCount();
    error InvalidThreshold();
    error ProposalNotFound();
    error ProposalNotApproved();
    error ProposalAlreadyExecuted();
    error ProposalCancelledError();
    error ProposalExpired();
    error StaleProposal();
    error AlreadyConfirmed();
    error NotConfirmed();
    error AlreadyVoted();
    error NotProposalKind();
    error TimelockNotExpired(uint256 executableAfter);
    error InsufficientConfirmations(uint256 have, uint256 need);
    error InsufficientVaultBalance(uint256 available, uint256 requested);
    error WrongMode(TreasuryMode required);
    error AlreadyInLiveMode();
    error ZeroAmount();
    error ZeroAddress();
    error InvalidRecipient(); // the treasury itself or its own token: funds sent there cannot be recovered
    error StrategyNotActive();
    error NamesLengthMismatch();
    error DuplicateSigner();
    error InvalidDelay();
    error InvalidAdminAction();
    error TreasuryPaused();
    error PauseNotAvailable();
    error NotSubscriptionManager();
    error SubscriptionNotAllowed();

    // =========================================================================
    // MODIFIERS
    // =========================================================================

    modifier onlySigner() {
        if (!isSigner[msg.sender]) revert NotSigner();
        _;
    }

    modifier proposalExists(uint256 proposalId) {
        if (proposalId >= proposalCount) revert ProposalNotFound();
        _;
    }

    modifier inLiveMode() {
        if (mode != TreasuryMode.LIVE_VAULT) revert WrongMode(TreasuryMode.LIVE_VAULT);
        _;
    }

    modifier whenNotPaused() {
        if (block.timestamp < pausedUntil) revert TreasuryPaused();
        _;
    }

    // =========================================================================
    // INITIALIZATION (runs once, from the factory)
    // =========================================================================

    constructor() {
        _disableInitializers();
    }

    function initialize(InitParams calldata p) external initializer {
        uint256 n = p.signers.length;
        if (n < MIN_SIGNERS || n > MAX_SIGNERS) revert InvalidSignerCount();
        // The threshold must leave room for one unavailable signer, or one lost wallet freezes the funds.
        if (p.threshold < MIN_THRESHOLD || p.threshold > n - 1) revert InvalidThreshold();
        if (p.stablecoin == address(0) || p.registry == address(0)) revert ZeroAddress();
        if (p.signerNames.length != n) revert NamesLengthMismatch();
        _checkDelays(p.smallTransferDelay, p.largeTransferDelay);
        if (p.fastLaneBps > MAX_FAST_LANE_BPS) revert InvalidAdminAction();

        chamaName = p.chamaName;
        daoId = p.daoId;
        stablecoin = IERC20(p.stablecoin);
        registry = IPlatformRegistry(p.registry);
        requiredSignatures = p.threshold;
        smallTransferLimit = p.smallTransferLimit;
        smallTransferDelay = p.smallTransferDelay;
        largeTransferDelay = p.largeTransferDelay;
        fastLaneCap = p.fastLaneCap;
        fastLaneBps = p.fastLaneBps;

        for (uint256 i = 0; i < n; i++) {
            address s = p.signers[i];
            if (s == address(0)) revert ZeroAddress();
            if (isSigner[s]) revert DuplicateSigner();
            _addSigner(s, p.signerNames[i]);
        }
        mode = TreasuryMode.LEDGER_ONLY;
    }

    // =========================================================================
    // CONTRIBUTION RECORDING (LEDGER_ONLY mode only)
    // =========================================================================

    function recordContribution(
        address member,
        uint256 amountKES,
        uint256 amountStable,
        string calldata referenceCode
    ) external onlySigner {
        // In live mode the books come from real deposits. A signer recording numbers by hand would
        // distort every member's share.
        if (mode != TreasuryMode.LEDGER_ONLY) revert WrongMode(TreasuryMode.LEDGER_ONLY);
        if (amountKES == 0) revert ZeroAmount();
        if (member == address(0)) revert ZeroAddress();

        _ensureMember(member);

        ContributionRecord storage record = contributions[member];
        record.totalAmountKES += amountKES;
        record.totalAmountStable += amountStable;
        record.contributionCount++;
        record.lastContribution = block.timestamp;

        totalContributionsKES += amountKES;
        totalContributionsStable += amountStable;
        emit ContributionRecorded(member, amountStable, amountKES, referenceCode, msg.sender, block.timestamp);
    }

    function recordMissedContribution(address member) external onlySigner {
        if (!isMember[member]) revert NotMember();
        contributions[member].missedCount++;
        emit MissedContribution(member, block.timestamp);
    }

    // =========================================================================
    // DIRECT DEPOSITS (LIVE_VAULT mode)
    // =========================================================================

    function deposit(uint256 amount) external nonReentrant inLiveMode whenNotPaused {
        if (amount == 0) revert ZeroAmount();
        _ensureMember(msg.sender);

        uint256 feeAmount = _feeOn(amount);
        uint256 netAmount = amount - feeAmount;

        stablecoin.safeTransferFrom(msg.sender, address(this), amount);
        if (feeAmount > 0) _routeFee(feeAmount);

        ContributionRecord storage record = contributions[msg.sender];
        record.totalAmountStable += netAmount;
        record.contributionCount++;
        record.lastContribution = block.timestamp;
        totalContributionsStable += netAmount;

        emit ContributionDeposited(msg.sender, amount, block.timestamp);
    }

    // =========================================================================
    // SUBSCRIPTION PULL (opt-in, bounded)
    // =========================================================================

    /**
     * @notice Pull a platform subscription fee. Disabled until a quorum grants it with
     *         SET_SUBSCRIPTION, and then limited to the granted cap, once per interval.
     */
    function paySubscription(uint256 amount) external nonReentrant inLiveMode whenNotPaused {
        if (subscriptionManager == address(0) || msg.sender != subscriptionManager) revert NotSubscriptionManager();
        if (amount == 0) return;
        if (amount > subscriptionCap) revert SubscriptionNotAllowed();
        if (lastSubscriptionPull != 0 && block.timestamp < lastSubscriptionPull + SUBSCRIPTION_INTERVAL)
            revert SubscriptionNotAllowed();
        address collector = _collector();
        if (collector == address(0)) return;

        lastSubscriptionPull = block.timestamp;
        stablecoin.safeTransfer(collector, amount);
    }

    // =========================================================================
    // WITHDRAWAL PROPOSALS
    // =========================================================================

    /// @notice A signer's proposal counts as that signer's first approval.
    function proposeWithdrawal(
        address recipient,
        uint256 amount,
        uint256 amountKES,
        string calldata reason,
        ProposalType proposalType,
        uint256 strategyId
    ) external onlySigner returns (uint256 proposalId) {
        proposalId = _createWithdrawal(recipient, amount, amountKES, reason, proposalType, strategyId, msg.sender);
        Proposal storage p = proposals[proposalId];
        p.confirmedBy[msg.sender] = true;
        p.confirmations = 1;
        emit ProposalConfirmed(proposalId, msg.sender, 1);
    }

    /// @notice Approved modules (e.g. the rotation module) can propose. They carry no approval of
    ///         their own: the full threshold of signers is needed.
    function proposeWithdrawalByModule(
        address recipient,
        uint256 amount,
        uint256 amountKES,
        string calldata reason,
        uint8 proposalTypeType,
        uint256 strategyId
    ) external returns (uint256 proposalId) {
        if (!approvedProposers[msg.sender]) revert NotSigner();
        if (proposalTypeType > uint8(ProposalType.SIGNER_CHANGE)) revert InvalidAdminAction();
        return _createWithdrawal(
            recipient, amount, amountKES, reason, ProposalType(proposalTypeType), strategyId, msg.sender
        );
    }

    function _createWithdrawal(
        address recipient,
        uint256 amount,
        uint256 amountKES,
        string calldata reason,
        ProposalType proposalType,
        uint256 strategyId,
        address proposer
    ) internal returns (uint256 proposalId) {
        if (recipient == address(0)) revert ZeroAddress();
        if (recipient == address(this) || recipient == address(stablecoin)) revert InvalidRecipient();
        if (amount == 0) revert ZeroAmount();

        if (mode == TreasuryMode.LIVE_VAULT) {
            uint256 balance = stablecoin.balanceOf(address(this));
            if (balance < amount) revert InsufficientVaultBalance(balance, amount);
        }

        if (proposalType == ProposalType.INVESTMENT) {
            address sr = _strategyRegistry();
            if (sr == address(0)) revert ZeroAddress();
            if (!IStrategyRegistry(sr).isStrategyActive(strategyId)) revert StrategyNotActive();
        }

        uint256 delay = largeTransferDelay;
        uint256 charge;
        if (mode == TreasuryMode.LIVE_VAULT) {
            // One lane for everything: a pile of small proposals cannot add up to a fast drain.
            (, uint256 available, uint256 used) = _fastLane();
            if (amount <= smallTransferLimit && amount <= available && used + amount <= type(uint128).max) {
                charge = amount;
                delay = smallTransferDelay;
                fastLaneUsed = uint128(used + amount);
                fastLaneUsedAt = uint64(block.timestamp);
            }
        } else if (amount <= smallTransferLimit) {
            delay = smallTransferDelay;
        }

        proposalId = proposalCount++;
        Proposal storage p = proposals[proposalId];
        p.id = proposalId;
        p.kind = ProposalKind.WITHDRAWAL;
        p.proposalType = proposalType;
        p.proposedBy = proposer;
        p.recipient = recipient;
        p.amount = amount;
        p.amountKES = amountKES;
        p.strategyId = strategyId;
        p.reason = reason;
        p.status = ProposalStatus.PENDING;
        p.required = requiredSignatures;
        p.createdAt = block.timestamp;
        p.executableAfter = block.timestamp + delay;
        p.expiresAt = p.executableAfter + EXPIRY_WINDOW;
        p.epoch = signerEpoch;
        p.fastCharge = charge;

        if (proposalType == ProposalType.LOAN) {
            address calc = _apyCalculator();
            if (calc != address(0)) {
                try IFloatingAPYCalculator(calc).getCurrentAPY() returns (uint256 apy) {
                    p.loanApyBp = apy;
                } catch {}
            }
        }

        emit ProposalCreated(proposalId, proposalType, proposer, recipient, amount, p.executableAfter);
    }

    // =========================================================================
    // ADMIN PROPOSALS (every privileged change goes through here)
    // =========================================================================

    function proposeAdmin(
        AdminAction action,
        address target,
        address target2,
        uint256 a,
        uint256 b,
        uint256 c,
        string calldata text
    ) external onlySigner returns (uint256 proposalId) {
        _validateAdmin(action, target, target2, a, b, c);

        proposalId = proposalCount++;
        Proposal storage p = proposals[proposalId];
        p.id = proposalId;
        p.kind = ProposalKind.ADMIN;
        p.proposedBy = msg.sender;
        p.reason = text;
        p.status = ProposalStatus.PENDING;
        p.required = requiredSignatures;
        p.createdAt = block.timestamp;
        uint256 adminDelay = largeTransferDelay;
        if ((action == AdminAction.SET_TIMELOCKS || action == AdminAction.SET_FAST_LANE) && adminDelay < SECURITY_DELAY) {
            adminDelay = SECURITY_DELAY;
        }
        p.executableAfter = block.timestamp + adminDelay;
        p.expiresAt = p.executableAfter + EXPIRY_WINDOW;
        p.epoch = signerEpoch;
        p.confirmedBy[msg.sender] = true;
        p.confirmations = 1;

        adminPayloads[proposalId] = AdminPayload(action, target, target2, a, b, c, text);

        emit AdminProposalCreated(proposalId, action, msg.sender, target, target2, a, b, c);
        emit ProposalConfirmed(proposalId, msg.sender, 1);
    }

    function _validateAdmin(AdminAction action, address target, address target2, uint256 a, uint256 b, uint256 c)
        internal
        view
    {
        uint256 n = signers.length;
        if (action == AdminAction.ADD_SIGNER) {
            if (target == address(0)) revert ZeroAddress();
            if (isSigner[target]) revert AlreadySigner();
            if (n >= MAX_SIGNERS) revert InvalidSignerCount();
        } else if (action == AdminAction.REMOVE_SIGNER) {
            if (!isSigner[target]) revert NotSigner();
            if (n - 1 < MIN_SIGNERS) revert InvalidSignerCount();
            if (requiredSignatures > n - 2) revert InvalidThreshold(); // keep one signer of slack
        } else if (action == AdminAction.SWAP_SIGNER) {
            if (!isSigner[target]) revert NotSigner();
            if (target2 == address(0)) revert ZeroAddress();
            if (isSigner[target2]) revert AlreadySigner();
        } else if (action == AdminAction.SET_THRESHOLD) {
            if (a < MIN_THRESHOLD || a > n - 1) revert InvalidThreshold();
        } else if (action == AdminAction.SET_TIMELOCKS) {
            _checkDelays(b, c); // the small limit has no bounds of its own
        } else if (action == AdminAction.ACTIVATE_LIVE) {
            if (mode == TreasuryMode.LIVE_VAULT) revert AlreadyInLiveMode();
        } else if (action == AdminAction.SET_PAUSE) {
            if (a > MAX_QUORUM_PAUSE) revert InvalidDelay();
        } else if (action == AdminAction.SET_APPROVED_MODULE) {
            if (target == address(0)) revert ZeroAddress();
            if (a > 1) revert InvalidAdminAction();
        } else if (action == AdminAction.SET_SUBSCRIPTION) {
            if (target != address(0) && a == 0) revert InvalidAdminAction();
        } else if (action == AdminAction.SET_FAST_LANE) {
            if (b > MAX_FAST_LANE_BPS) revert InvalidAdminAction();
        } else {
            revert InvalidAdminAction();
        }
    }

    function _executeAdmin(uint256 proposalId) internal {
        AdminPayload storage x = adminPayloads[proposalId];
        _validateAdmin(x.action, x.target, x.target2, x.a, x.b, x.c);

        if (x.action == AdminAction.ADD_SIGNER) {
            _addSigner(x.target, x.text);
            _bumpEpoch();
        } else if (x.action == AdminAction.REMOVE_SIGNER) {
            _removeSigner(x.target);
            emit SignerRemoved(x.target);
            _bumpEpoch();
        } else if (x.action == AdminAction.SWAP_SIGNER) {
            _removeSigner(x.target);
            _addSigner(x.target2, x.text);
            emit SignerSwapped(x.target, x.target2, x.text);
            _bumpEpoch();
        } else if (x.action == AdminAction.SET_THRESHOLD) {
            requiredSignatures = x.a;
            emit ThresholdUpdated(x.a);
            _bumpEpoch();
        } else if (x.action == AdminAction.SET_TIMELOCKS) {
            smallTransferLimit = x.a;
            smallTransferDelay = x.b;
            largeTransferDelay = x.c;
            emit TimelockUpdated(x.a, x.b, x.c);
        } else if (x.action == AdminAction.ACTIVATE_LIVE) {
            mode = TreasuryMode.LIVE_VAULT;
            emit ModeActivated(TreasuryMode.LIVE_VAULT, block.timestamp);
            // Anything created while recording only must not settle in live mode.
            _bumpEpoch();
        } else if (x.action == AdminAction.SET_PAUSE) {
            pausedUntil = x.a == 0 ? 0 : block.timestamp + x.a;
            emit PausedUntil(pausedUntil, msg.sender);
        } else if (x.action == AdminAction.SET_APPROVED_MODULE) {
            approvedProposers[x.target] = x.a == 1;
            emit ApprovedProposerUpdated(x.target, x.a == 1);
        } else if (x.action == AdminAction.SET_SUBSCRIPTION) {
            subscriptionManager = x.target;
            subscriptionCap = x.target == address(0) ? 0 : x.a;
            emit SubscriptionConfigured(x.target, subscriptionCap);
        } else if (x.action == AdminAction.SET_FAST_LANE) {
            // Settle what has drained so far under the old budget, then switch.
            (, , uint256 used) = _fastLane();
            fastLaneUsed = uint128(used);
            fastLaneUsedAt = uint64(block.timestamp);
            fastLaneCap = x.a;
            fastLaneBps = x.b;
            emit FastLaneUpdated(x.a, x.b);
        }
    }

    // =========================================================================
    // CONFIRM / REVOKE / EXECUTE / CANCEL
    // =========================================================================

    function confirmProposal(uint256 proposalId) external onlySigner proposalExists(proposalId) {
        Proposal storage p = proposals[proposalId];
        _requireLive(p);
        if (p.confirmedBy[msg.sender]) revert AlreadyConfirmed();

        p.confirmedBy[msg.sender] = true;
        p.confirmations++;
        emit ProposalConfirmed(proposalId, msg.sender, p.confirmations);

        if (p.confirmations >= p.required) p.status = ProposalStatus.APPROVED;
    }

    function revokeConfirmation(uint256 proposalId) external onlySigner proposalExists(proposalId) {
        Proposal storage p = proposals[proposalId];
        if (p.status == ProposalStatus.EXECUTED) revert ProposalAlreadyExecuted();
        if (p.status == ProposalStatus.CANCELLED) revert ProposalCancelledError();
        if (!p.confirmedBy[msg.sender]) revert NotConfirmed();

        p.confirmedBy[msg.sender] = false;
        p.confirmations--;
        if (p.status == ProposalStatus.APPROVED && p.confirmations < p.required) {
            p.status = ProposalStatus.PENDING;
        }
        emit ConfirmationRevoked(proposalId, msg.sender);
    }

    function executeProposal(uint256 proposalId)
        external
        nonReentrant
        onlySigner
        proposalExists(proposalId)
    {
        Proposal storage p = proposals[proposalId];
        _requireLive(p);
        if (p.status != ProposalStatus.APPROVED) revert InsufficientConfirmations(p.confirmations, p.required);
        if (block.timestamp < p.executableAfter) revert TimelockNotExpired(p.executableAfter);

        p.status = ProposalStatus.EXECUTED;

        if (p.kind == ProposalKind.ADMIN) {
            _executeAdmin(proposalId);
            emit ProposalExecuted(proposalId, msg.sender, address(0), 0);
            return;
        }

        if (block.timestamp < pausedUntil) revert TreasuryPaused();

        if (mode == TreasuryMode.LIVE_VAULT) {
            uint256 feeAmount = _feeOn(p.amount);
            uint256 netAmount = p.amount - feeAmount;

            uint256 balance = stablecoin.balanceOf(address(this));
            if (balance < p.amount) revert InsufficientVaultBalance(balance, p.amount);

            stablecoin.safeTransfer(p.recipient, netAmount);
            if (feeAmount > 0) _routeFee(feeAmount);

            if (approvedProposers[p.proposedBy] && p.proposedBy.code.length > 0) {
                try IRotationModule(p.proposedBy).onTreasuryProposalExecuted(proposalId, p.recipient, p.amount) {
                } catch {}
            }
        }

        emit ProposalExecuted(proposalId, msg.sender, p.recipient, p.amount);
    }

    /**
     * @notice The proposer can cancel their own proposal. Any other signer registers a cancel vote;
     *         the proposal is cancelled when the votes reach the proposal's threshold. A proposal
     *         that can no longer execute (stale or expired) can be cleared by any signer.
     */
    function cancelProposal(uint256 proposalId) external onlySigner proposalExists(proposalId) {
        Proposal storage p = proposals[proposalId];
        if (p.status == ProposalStatus.EXECUTED) revert ProposalAlreadyExecuted();
        if (p.status == ProposalStatus.CANCELLED) revert ProposalCancelledError();

        bool dead = p.epoch != signerEpoch || block.timestamp > p.expiresAt;
        if (dead || msg.sender == p.proposedBy) {
            p.status = ProposalStatus.CANCELLED;
            _refundFastLane(p);
            emit ProposalCancelled(proposalId, msg.sender);
            return;
        }

        if (p.cancelVotedBy[msg.sender]) revert AlreadyVoted();
        p.cancelVotedBy[msg.sender] = true;
        p.cancelVotes++;
        emit CancelVoted(proposalId, msg.sender, p.cancelVotes);

        if (p.cancelVotes >= p.required) {
            p.status = ProposalStatus.CANCELLED;
            _refundFastLane(p);
            emit ProposalCancelled(proposalId, msg.sender);
        }
    }

    function _requireLive(Proposal storage p) internal view {
        if (p.status == ProposalStatus.CANCELLED) revert ProposalCancelledError();
        if (p.status == ProposalStatus.EXECUTED) revert ProposalAlreadyExecuted();
        if (p.epoch != signerEpoch) revert StaleProposal();
        if (block.timestamp > p.expiresAt) revert ProposalExpired();
    }

    // =========================================================================
    // EMERGENCY PAUSE
    // =========================================================================

    /**
     * @notice Any signer can pause for at most PAUSE_MAX, then must wait PAUSE_COOLDOWN before
     *         pausing again. Longer or earlier-ended pauses are quorum decisions (SET_PAUSE).
     */
    function emergencyPause() external onlySigner {
        if (block.timestamp < pausedUntil || block.timestamp < emergencyPauseAvailableAt) revert PauseNotAvailable();
        pausedUntil = block.timestamp + PAUSE_MAX;
        emergencyPauseAvailableAt = pausedUntil + PAUSE_COOLDOWN;
        emit PausedUntil(pausedUntil, msg.sender);
    }

    function paused() external view returns (bool) {
        return block.timestamp < pausedUntil;
    }

    // =========================================================================
    // INTERNALS
    // =========================================================================

    /**
     * @dev Token bucket. The budget is the smaller of the daily cap and a share of the current
     *      balance; what has been used drains linearly over FAST_LANE_WINDOW. Returns the budget,
     *      what is left, and the used amount after drain.
     */
    function _fastLane() internal view returns (uint256 budget, uint256 available, uint256 used) {
        budget = (stablecoin.balanceOf(address(this)) * fastLaneBps) / 10000;
        if (budget > fastLaneCap) budget = fastLaneCap;
        // A clock that reads earlier than the last record drains nothing; it must never revert a cancel or execute.
        uint256 elapsed = block.timestamp > fastLaneUsedAt ? block.timestamp - fastLaneUsedAt : 0;
        uint256 drained = (budget * elapsed) / FAST_LANE_WINDOW;
        used = fastLaneUsed > drained ? fastLaneUsed - drained : 0;
        available = budget > used ? budget - used : 0;
    }

    /** A proposal that never executes gives its budget back. */
    function _refundFastLane(Proposal storage p) internal {
        uint256 charge = p.fastCharge;
        if (charge == 0) return;
        p.fastCharge = 0;
        // Subtract from the stored figure and leave its timestamp alone: the drain since then still
        // applies, the result is never below the true remaining use, and the write costs the same
        // whatever the clock says.
        uint256 stored = fastLaneUsed;
        fastLaneUsed = uint128(stored > charge ? stored - charge : 0);
    }

    function fastLaneStatus() external view returns (uint256 budget, uint256 available) {
        (budget, available, ) = _fastLane();
    }

    function _checkDelays(uint256 smallDelay, uint256 largeDelay) internal pure {
        if (smallDelay < MIN_DELAY || largeDelay < smallDelay || largeDelay < MIN_LARGE_DELAY || largeDelay > MAX_DELAY) revert InvalidDelay();
    }

    function _bumpEpoch() internal {
        signerEpoch++;
        emit EpochBumped(signerEpoch);
    }

    function _ensureMember(address who) internal {
        if (!isMember[who]) {
            members.push(who);
            isMember[who] = true;
            emit MemberAdded(who);
        }
    }

    function _addSigner(address s, string memory name) internal {
        signers.push(s);
        isSigner[s] = true;
        signerInfo[s] = SignerInfo({ addr: s, name: name, addedAt: block.timestamp, active: true });
        _ensureMember(s);
        emit SignerAdded(s, name);
    }

    function _removeSigner(address s) internal {
        isSigner[s] = false;
        signerInfo[s].active = false;
        uint256 len = signers.length;
        for (uint256 i = 0; i < len; i++) {
            if (signers[i] == s) {
                signers[i] = signers[len - 1];
                signers.pop();
                break;
            }
        }
    }

    // --- Registry reads. A failing registry must never block the DAO's own money. ---

    function _feeBps() internal view returns (uint256 bps) {
        try registry.feeBps() returns (uint256 v) {
            bps = v > MAX_FEE_BPS ? MAX_FEE_BPS : v;
        } catch {
            bps = 0;
        }
    }

    function _collector() internal view returns (address c) {
        try registry.feeCollector() returns (address v) {
            c = v;
        } catch {
            c = address(0);
        }
    }

    function _strategyRegistry() internal view returns (address c) {
        try registry.strategyRegistry() returns (address v) {
            c = v;
        } catch {
            c = address(0);
        }
    }

    function _apyCalculator() internal view returns (address c) {
        try registry.apyCalculator() returns (address v) {
            c = v;
        } catch {
            c = address(0);
        }
    }

    function _feeOn(uint256 amount) internal view returns (uint256) {
        if (_collector() == address(0)) return 0;
        return (amount * _feeBps()) / 10000;
    }

    function _routeFee(uint256 feeAmount) internal {
        address collector = _collector();
        if (feeAmount == 0 || collector == address(0)) return;
        stablecoin.safeTransfer(collector, feeAmount);
    }

    // =========================================================================
    // VIEW FUNCTIONS
    // =========================================================================

    function getBalance() external view returns (uint256) {
        return stablecoin.balanceOf(address(this));
    }

    function getMemberShareBps(address member) public view returns (uint256) {
        if (mode == TreasuryMode.LIVE_VAULT) {
            if (totalContributionsStable == 0) return 0;
            return (contributions[member].totalAmountStable * 10000) / totalContributionsStable;
        }
        if (totalContributionsKES == 0) return 0;
        return (contributions[member].totalAmountKES * 10000) / totalContributionsKES;
    }

    function getMemberContributions(address member)
        external
        view
        returns (
            uint256 totalKES,
            uint256 totalStable,
            uint256 count,
            uint256 missedCount,
            uint256 lastContribution,
            uint256 shareBps
        )
    {
        ContributionRecord storage r = contributions[member];
        return (
            r.totalAmountKES, r.totalAmountStable, r.contributionCount,
            r.missedCount, r.lastContribution, getMemberShareBps(member)
        );
    }

    function getMembers() external view returns (address[] memory) {
        return members;
    }

    function getSigners() external view returns (address[] memory) {
        return signers;
    }

    function hasConfirmed(uint256 proposalId, address signer) external view returns (bool) {
        return proposals[proposalId].confirmedBy[signer];
    }

    function getProposal(uint256 proposalId)
        external
        view
        proposalExists(proposalId)
        returns (
            ProposalType proposalType,
            address proposedBy,
            address recipient,
            uint256 amount,
            uint256 amountKES,
            string memory reason,
            ProposalStatus status,
            uint256 confirmations,
            uint256 executableAfter,
            bool cancelled,
            uint256 loanApyBp
        )
    {
        Proposal storage p = proposals[proposalId];
        return (
            p.proposalType, p.proposedBy, p.recipient, p.amount, p.amountKES, p.reason, p.status,
            p.confirmations, p.executableAfter, p.status == ProposalStatus.CANCELLED, p.loanApyBp
        );
    }

    /// @notice Everything the backend needs to reconcile a proposal against its own record.
    function getProposalMeta(uint256 proposalId)
        external
        view
        proposalExists(proposalId)
        returns (
            ProposalKind kind,
            uint256 required,
            uint256 epoch,
            uint256 expiresAt,
            uint256 cancelVotes,
            bool stale,
            bool expired
        )
    {
        Proposal storage p = proposals[proposalId];
        return (
            p.kind, p.required, p.epoch, p.expiresAt, p.cancelVotes,
            p.epoch != signerEpoch, block.timestamp > p.expiresAt
        );
    }

    function getAdminPayload(uint256 proposalId)
        external
        view
        proposalExists(proposalId)
        returns (AdminPayload memory)
    {
        return adminPayloads[proposalId];
    }

    function getTreasuryOverview()
        external
        view
        returns (
            string memory name,
            TreasuryMode currentMode,
            uint256 balance,
            uint256 totalKES,
            uint256 totalStable,
            uint256 memberCount,
            uint256 signerCount,
            uint256 activeProposals
        )
    {
        uint256 pending = 0;
        for (uint256 i = 0; i < proposalCount; i++) {
            Proposal storage p = proposals[i];
            if ((p.status == ProposalStatus.PENDING || p.status == ProposalStatus.APPROVED)
                && p.epoch == signerEpoch && block.timestamp <= p.expiresAt) {
                pending++;
            }
        }
        return (
            chamaName, mode, stablecoin.balanceOf(address(this)), totalContributionsKES,
            totalContributionsStable, members.length, signers.length, pending
        );
    }
}
