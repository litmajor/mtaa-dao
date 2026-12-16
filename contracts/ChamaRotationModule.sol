// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title ChamaRotationModule
 * @notice Merry-go-round (ROSCA) rotation for a live ChamaTreasury v2. Nobody owns it.
 *
 * Authority:
 *  - The treasury's signers, by the treasury's own threshold, start a rotation, replace a member's wallet,
 *    or cancel it. The platform has no role.
 *  - A member is counted as having paid a cycle only from the treasury's own deposit record
 *    (ChamaTreasury.contributions), so nothing is "recorded" by an oracle.
 *  - The payout is a treasury withdrawal proposal. The module can only propose it: the signers confirm it
 *    and the treasury's timelock applies. The amount and recipient are fixed by the module's own state, so
 *    anyone may ask for it to be proposed and nobody can change it.
 *
 * Missing contributions: if enough members paid, the recipient is still paid the pool that was collected.
 * Members who did not pay are recorded on chain (ContributionMissed, missedCount) so the application can
 * apply its reputation rules. The order of a running rotation cannot be changed except by a quorum
 * replacing a member's wallet.
 *
 * Contributions are deposited by each member to the treasury (deposit()), in stablecoin from their own
 * wallet, and are net of the treasury's deposit fee. claimContribution() turns deposited credit into a
 * paid cycle.
 */

interface ITreasuryForRotation {
    function isSigner(address) external view returns (bool);
    function requiredSignatures() external view returns (uint256);
    function signerEpoch() external view returns (uint256);
    function mode() external view returns (uint8);
    function approvedProposers(address) external view returns (bool);
    function contributions(address)
        external
        view
        returns (uint256 totalAmountStable, uint256 totalAmountKES, uint256 contributionCount, uint256 lastContribution, uint256 missedCount);
    function proposeWithdrawalByModule(
        address recipient,
        uint256 amount,
        uint256 amountKES,
        string calldata reason,
        uint8 proposalTypeType,
        uint256 strategyId
    ) external returns (uint256 proposalId);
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
    function getProposalMeta(uint256 proposalId)
        external
        view
        returns (uint8 kind, uint256 required, uint256 epoch, uint256 expiresAt, uint256 cancelVotes, bool stale, bool expired);
}

contract ChamaRotationModule {
    // -------------------------------------------------------------------------
    // Types
    // -------------------------------------------------------------------------

    enum ActionKind { SETUP, REPLACE_MEMBER, CANCEL }

    struct Setup {
        address[] order;        // recipients in payout order, one cycle each
        uint256 contribution;   // stablecoin units per member per cycle (net of the treasury's deposit fee)
        uint16 minimumBps;      // share of members who must pay before a payout can be requested (5000..10000)
        uint64 cycleSeconds;    // length of a cycle (at least one day)
        uint64 startAt;         // first cycle starts at max(startAt, execution time)
    }

    struct Action {
        ActionKind kind;
        address treasury;
        uint256 epoch;          // signer epoch when proposed; stale if the signers change
        uint256 required;       // threshold when proposed
        uint256 confirmations;
        bool executed;
        address a;              // REPLACE_MEMBER: old wallet
        address b;              // REPLACE_MEMBER: new wallet
        Setup setup;            // SETUP only
    }

    struct Rotation {
        bool active;
        bool completed;
        uint256 members;
        uint256 contribution;
        uint16 minimumBps;
        uint64 cycleSeconds;
        uint64 startedAt;
        uint256 currentCycle;   // 1-based
    }

    uint256 public constant MAX_MEMBERS = 50;
    uint64 public constant MIN_CYCLE_SECONDS = 1 days;
    uint8 private constant LIVE_VAULT = 1;
    uint8 private constant STATUS_EXECUTED = 2;

    // -------------------------------------------------------------------------
    // State
    // -------------------------------------------------------------------------

    uint256 public actionCount;
    mapping(uint256 => Action) private actions;
    mapping(uint256 => mapping(address => bool)) public confirmedBy;

    mapping(address => Rotation) public rotations;                        // by treasury
    mapping(address => address[]) private orders;                         // by treasury: position -> wallet
    mapping(address => mapping(address => uint256)) public positionOf;    // treasury -> wallet -> position + 1
    mapping(address => mapping(uint256 => uint256)) private baseline;     // treasury -> position -> deposits counted before
    mapping(address => mapping(uint256 => uint256)) private consumed;     // treasury -> position -> deposits already used
    mapping(address => mapping(uint256 => mapping(uint256 => bool))) public paid;  // treasury -> cycle -> position
    mapping(address => mapping(uint256 => uint256)) public paidCount;
    mapping(address => mapping(uint256 => uint256)) public pool;
    mapping(address => mapping(uint256 => bool)) public closed;           // no more claims once a payout is requested
    mapping(address => mapping(uint256 => uint256)) public payoutProposal; // proposal id + 1
    mapping(address => mapping(uint256 => bool)) public distributed;
    mapping(address => mapping(uint256 => uint256)) private cycleOfProposal; // treasury -> proposal id -> cycle
    mapping(address => mapping(address => uint256)) public missedCount;   // treasury -> wallet

    // -------------------------------------------------------------------------
    // Events
    // -------------------------------------------------------------------------

    event ActionProposed(uint256 indexed id, address indexed treasury, ActionKind kind, address indexed by);
    event ActionConfirmed(uint256 indexed id, address indexed by, uint256 confirmations);
    event ActionExecuted(uint256 indexed id, address indexed treasury, ActionKind kind);
    event RotationStarted(address indexed treasury, uint256 members, uint256 contribution, uint64 cycleSeconds, uint64 startedAt);
    event MemberReplaced(address indexed treasury, uint256 position, address oldWallet, address newWallet);
    event ContributionClaimed(address indexed treasury, uint256 indexed cycle, address indexed member, uint256 amount);
    event PayoutRequested(address indexed treasury, uint256 indexed cycle, address indexed recipient, uint256 amount, uint256 proposalId);
    event PayoutReleased(address indexed treasury, uint256 indexed cycle, uint256 proposalId);
    event CycleDistributed(address indexed treasury, uint256 indexed cycle, address indexed recipient, uint256 amount, uint256 paidMembers, uint256 members);
    event ContributionMissed(address indexed treasury, uint256 indexed cycle, address indexed member, uint256 totalMissed);
    event RotationCompleted(address indexed treasury, uint256 cycles);
    event RotationCancelled(address indexed treasury);

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------

    error NotSigner();
    error NotTreasury();
    error NotLive();
    error ModuleNotApproved();
    error InvalidSetup();
    error AlreadyActive();
    error NotActive();
    error UnknownAction();
    error ActionStale();
    error AlreadyConfirmed();
    error AlreadyExecuted();
    error NotAMember();
    error AlreadyPaid();
    error NothingToClaim();
    error CycleClosed();
    error CycleNotOver();
    error InsufficientParticipation(uint256 paidMembers, uint256 needed);
    error PayoutPending();
    error NoPayoutPending();
    error PayoutStillLive();
    error NotDistributed();
    error NotYetStarted();
    error InvalidReplacement();

    // -------------------------------------------------------------------------
    // Quorum actions (the treasury's signers, by the treasury's threshold)
    // -------------------------------------------------------------------------

    function proposeSetup(address treasury, Setup calldata s) external returns (uint256 id) {
        _onlySigner(treasury);
        _validateSetup(s);
        id = _newAction(ActionKind.SETUP, treasury);
        Action storage a = actions[id];
        a.setup = s;
        _confirm(id, a);
    }

    function proposeReplaceMember(address treasury, address oldWallet, address newWallet) external returns (uint256 id) {
        _onlySigner(treasury);
        if (!rotations[treasury].active) revert NotActive();
        if (positionOf[treasury][oldWallet] == 0 || newWallet == address(0) || positionOf[treasury][newWallet] != 0) revert InvalidReplacement();
        id = _newAction(ActionKind.REPLACE_MEMBER, treasury);
        actions[id].a = oldWallet;
        actions[id].b = newWallet;
        _confirm(id, actions[id]);
    }

    function proposeCancel(address treasury) external returns (uint256 id) {
        _onlySigner(treasury);
        if (!rotations[treasury].active) revert NotActive();
        id = _newAction(ActionKind.CANCEL, treasury);
        _confirm(id, actions[id]);
    }

    function confirmAction(uint256 id) external {
        Action storage a = actions[id];
        if (a.treasury == address(0)) revert UnknownAction();
        _onlySigner(a.treasury);
        _confirm(id, a);
    }

    function getAction(uint256 id)
        external
        view
        returns (ActionKind kind, address treasury, uint256 epoch, uint256 required, uint256 confirmations, bool isExecuted, address a, address b)
    {
        Action storage x = actions[id];
        return (x.kind, x.treasury, x.epoch, x.required, x.confirmations, x.executed, x.a, x.b);
    }

    function getSetup(uint256 id) external view returns (Setup memory) {
        return actions[id].setup;
    }

    function _onlySigner(address treasury) private view {
        if (treasury == address(0) || !ITreasuryForRotation(treasury).isSigner(msg.sender)) revert NotSigner();
    }

    function _newAction(ActionKind kind, address treasury) private returns (uint256 id) {
        ITreasuryForRotation t = ITreasuryForRotation(treasury);
        id = ++actionCount;
        Action storage a = actions[id];
        a.kind = kind;
        a.treasury = treasury;
        a.epoch = t.signerEpoch();
        a.required = t.requiredSignatures();
        emit ActionProposed(id, treasury, kind, msg.sender);
    }

    function _confirm(uint256 id, Action storage a) private {
        if (a.executed) revert AlreadyExecuted();
        if (a.epoch != ITreasuryForRotation(a.treasury).signerEpoch()) revert ActionStale();
        if (confirmedBy[id][msg.sender]) revert AlreadyConfirmed();
        confirmedBy[id][msg.sender] = true;
        a.confirmations++;
        emit ActionConfirmed(id, msg.sender, a.confirmations);
        if (a.confirmations >= a.required) {
            a.executed = true;
            _execute(a);
            emit ActionExecuted(id, a.treasury, a.kind);
        }
    }

    function _execute(Action storage a) private {
        address treasury = a.treasury;
        Rotation storage r = rotations[treasury];
        if (a.kind == ActionKind.SETUP) {
            if (r.active) revert AlreadyActive();
            ITreasuryForRotation t = ITreasuryForRotation(treasury);
            if (t.mode() != LIVE_VAULT) revert NotLive();
            if (!t.approvedProposers(address(this))) revert ModuleNotApproved();
            _validateSetup(a.setup);
            uint256 n = a.setup.order.length;
            // A previous, finished or cancelled rotation leaves nothing that carries over.
            _wipe(treasury);
            for (uint256 i = 0; i < n; i++) {
                address w = a.setup.order[i];
                orders[treasury].push(w);
                positionOf[treasury][w] = i + 1;
                (uint256 total,,,,) = t.contributions(w);
                baseline[treasury][i] = total; // deposits made before the rotation do not count
            }
            uint64 start = a.setup.startAt > block.timestamp ? a.setup.startAt : uint64(block.timestamp);
            rotations[treasury] = Rotation({
                active: true, completed: false, members: n, contribution: a.setup.contribution,
                minimumBps: a.setup.minimumBps, cycleSeconds: a.setup.cycleSeconds, startedAt: start, currentCycle: 1
            });
            emit RotationStarted(treasury, n, a.setup.contribution, a.setup.cycleSeconds, start);
        } else if (a.kind == ActionKind.REPLACE_MEMBER) {
            if (!r.active) revert NotActive();
            uint256 p = positionOf[treasury][a.a];
            // A wallet that has already been paid out cannot be swapped, and the new wallet must be free.
            if (p == 0 || positionOf[treasury][a.b] != 0) revert InvalidReplacement();
            if (p - 1 < r.currentCycle - 1) revert InvalidReplacement();
            // Once a payout has been requested for a wallet's turn, the proposal already names that wallet.
            if (payoutProposal[treasury][p] != 0 || distributed[treasury][p]) revert InvalidReplacement();
            orders[treasury][p - 1] = a.b;
            positionOf[treasury][a.a] = 0;
            positionOf[treasury][a.b] = p;
            (uint256 total,,,,) = ITreasuryForRotation(treasury).contributions(a.b);
            baseline[treasury][p - 1] = total;
            consumed[treasury][p - 1] = 0;
            emit MemberReplaced(treasury, p - 1, a.a, a.b);
        } else {
            if (!r.active) revert NotActive();
            r.active = false;
            emit RotationCancelled(treasury);
        }
    }

    function _validateSetup(Setup memory s) private pure {
        uint256 n = s.order.length;
        if (n < 2 || n > MAX_MEMBERS) revert InvalidSetup();
        if (s.contribution == 0 || s.minimumBps < 5000 || s.minimumBps > 10000 || s.cycleSeconds < MIN_CYCLE_SECONDS) revert InvalidSetup();
        for (uint256 i = 0; i < n; i++) {
            if (s.order[i] == address(0)) revert InvalidSetup();
            for (uint256 j = 0; j < i; j++) if (s.order[j] == s.order[i]) revert InvalidSetup();
        }
    }

    function _wipe(address treasury) private {
        address[] storage old = orders[treasury];
        for (uint256 i = 0; i < old.length; i++) {
            positionOf[treasury][old[i]] = 0;
            delete baseline[treasury][i];
            delete consumed[treasury][i];
        }
        delete orders[treasury];
        // cycle-keyed state is keyed by cycle number; a new rotation restarts at 1, so clear the cycles used
        uint256 used = rotations[treasury].currentCycle;
        for (uint256 c = 1; c <= used; c++) {
            for (uint256 i = 0; i < rotations[treasury].members; i++) delete paid[treasury][c][i];
            delete paidCount[treasury][c];
            delete pool[treasury][c];
            delete closed[treasury][c];
            delete payoutProposal[treasury][c];
            delete distributed[treasury][c];
        }
        delete rotations[treasury];
    }

    // -------------------------------------------------------------------------
    // Contributions
    // -------------------------------------------------------------------------

    /// @notice Turn a member's deposited credit into a paid current cycle. Anyone may call it for a member.
    function claimContribution(address treasury, address member) external {
        Rotation storage r = rotations[treasury];
        if (!r.active) revert NotActive();
        if (block.timestamp < r.startedAt) revert NotYetStarted();
        uint256 p = positionOf[treasury][member];
        if (p == 0) revert NotAMember();
        uint256 c = r.currentCycle;
        if (closed[treasury][c]) revert CycleClosed();
        if (paid[treasury][c][p - 1]) revert AlreadyPaid();

        (uint256 total,,,,) = ITreasuryForRotation(treasury).contributions(member);
        uint256 credit = total - baseline[treasury][p - 1] - consumed[treasury][p - 1];
        if (credit < r.contribution) revert NothingToClaim();

        consumed[treasury][p - 1] += r.contribution;
        paid[treasury][c][p - 1] = true;
        paidCount[treasury][c]++;
        pool[treasury][c] += r.contribution;
        emit ContributionClaimed(treasury, c, member, r.contribution);
    }

    /// @notice What a member has deposited and not yet used for a cycle.
    function creditOf(address treasury, address member) external view returns (uint256) {
        uint256 p = positionOf[treasury][member];
        if (p == 0) return 0;
        (uint256 total,,,,) = ITreasuryForRotation(treasury).contributions(member);
        uint256 used = baseline[treasury][p - 1] + consumed[treasury][p - 1];
        return total > used ? total - used : 0;
    }

    // -------------------------------------------------------------------------
    // Payout
    // -------------------------------------------------------------------------

    /**
     * @notice Ask the treasury's signers to pay this cycle's pool to its recipient. Anyone may call it; the
     *         recipient and amount come only from this module's state. Needs the minimum participation, and
     *         either every member has paid or the cycle's time is over.
     */
    function requestPayout(address treasury) external returns (uint256 proposalId) {
        Rotation storage r = rotations[treasury];
        if (!r.active) revert NotActive();
        uint256 c = r.currentCycle;
        if (distributed[treasury][c]) revert NotActive();
        if (payoutProposal[treasury][c] != 0) revert PayoutPending();
        if (block.timestamp < r.startedAt) revert NotYetStarted();

        uint256 paidMembers = paidCount[treasury][c];
        uint256 needed = (r.members * r.minimumBps + 9999) / 10000;
        if (paidMembers < needed) revert InsufficientParticipation(paidMembers, needed);
        bool cycleOver = block.timestamp >= uint256(r.startedAt) + uint256(r.cycleSeconds) * c;
        if (paidMembers < r.members && !cycleOver) revert CycleNotOver();

        closed[treasury][c] = true;
        uint256 amount = pool[treasury][c];
        address recipient = orders[treasury][c - 1];
        proposalId = ITreasuryForRotation(treasury).proposeWithdrawalByModule(recipient, amount, 0, "Rotation payout", 0, 0);
        payoutProposal[treasury][c] = proposalId + 1;
        cycleOfProposal[treasury][proposalId] = c;
        emit PayoutRequested(treasury, c, recipient, amount, proposalId);
    }

    /// @notice The treasury calls this after it executes a payout this module proposed.
    function onTreasuryProposalExecuted(uint256 proposalId, address, uint256) external {
        _finalize(msg.sender, proposalId);
    }

    /// @notice If the callback did not land (it cannot revert the treasury's payout), anyone can finish the
    ///         bookkeeping once the treasury shows the proposal as executed.
    function syncPayout(address treasury, uint256 cycle) external {
        uint256 stored = payoutProposal[treasury][cycle];
        if (stored == 0) revert NoPayoutPending();
        uint256 id = stored - 1;
        (,,,,,, uint8 status,,,,) = ITreasuryForRotation(treasury).getProposal(id);
        if (status != STATUS_EXECUTED) revert NotDistributed();
        _finalize(treasury, id);
    }

    /// @notice If the signers cancelled the payout proposal, or it can no longer execute, free the cycle so it
    ///         can be requested again. The collected pool is untouched.
    function releasePayout(address treasury, uint256 cycle) external {
        uint256 stored = payoutProposal[treasury][cycle];
        if (stored == 0 || distributed[treasury][cycle]) revert NoPayoutPending();
        uint256 id = stored - 1;
        ITreasuryForRotation t = ITreasuryForRotation(treasury);
        (,,,,,, uint8 status,,,,) = t.getProposal(id);
        (,,,,, bool stale, bool expired) = t.getProposalMeta(id);
        if (status == STATUS_EXECUTED || (status != 3 && !stale && !expired)) revert PayoutStillLive();
        delete payoutProposal[treasury][cycle];
        delete cycleOfProposal[treasury][id];
        emit PayoutReleased(treasury, cycle, id);
    }

    function _finalize(address treasury, uint256 proposalId) private {
        Rotation storage r = rotations[treasury];
        uint256 c = cycleOfProposal[treasury][proposalId];
        if (!r.active || c == 0 || payoutProposal[treasury][c] != proposalId + 1) revert NoPayoutPending();
        if (distributed[treasury][c]) return; // already booked
        distributed[treasury][c] = true;

        address recipient = orders[treasury][c - 1];
        emit CycleDistributed(treasury, c, recipient, pool[treasury][c], paidCount[treasury][c], r.members);
        for (uint256 i = 0; i < r.members; i++) {
            if (!paid[treasury][c][i]) {
                address w = orders[treasury][i];
                missedCount[treasury][w]++;
                emit ContributionMissed(treasury, c, w, missedCount[treasury][w]);
            }
        }
        if (c < r.members) {
            r.currentCycle = c + 1;
        } else {
            r.active = false;
            r.completed = true;
            emit RotationCompleted(treasury, r.members);
        }
    }

    // -------------------------------------------------------------------------
    // Views
    // -------------------------------------------------------------------------

    function getOrder(address treasury) external view returns (address[] memory) {
        return orders[treasury];
    }

    function cycleWindow(address treasury, uint256 cycle) external view returns (uint256 start, uint256 end) {
        Rotation storage r = rotations[treasury];
        start = uint256(r.startedAt) + uint256(r.cycleSeconds) * (cycle - 1);
        end = start + r.cycleSeconds;
    }

    function hasPaid(address treasury, uint256 cycle, address member) external view returns (bool) {
        uint256 p = positionOf[treasury][member];
        return p != 0 && paid[treasury][cycle][p - 1];
    }
}
