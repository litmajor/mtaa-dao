// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/**
 * @dev Test-only ERC20s for adversarial SavingsVault testing (reentrancy, fee-on-transfer,
 *      failing transfer, USDT-style no-return transfer, and non-18 decimals).
 */
contract FeeOnTransferTestToken is ERC20 {
    uint256 public constant FEE_BPS = 1000; // 10%

    constructor(address initialHolder) ERC20("FeeToken", "FEE") {
        _mint(initialHolder, 1_000_000 * 1e18);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 fee = (value * FEE_BPS) / 10_000;
            super._update(from, address(0), fee);
            super._update(from, to, value - fee);
        } else {
            super._update(from, to, value);
        }
    }
}

contract FailingTransferTestToken is ERC20 {
    bool public failTransfers;

    constructor(address initialHolder) ERC20("FailToken", "FAIL") {
        _mint(initialHolder, 1_000_000 * 1e18);
    }

    function setFailTransfers(bool _fail) external {
        failTransfers = _fail;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        if (failTransfers) return false;
        return super.transfer(to, value);
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        if (failTransfers) return false;
        return super.transferFrom(from, to, value);
    }
}

interface ISavingsVaultTarget {
    function withdraw(uint256 amount, address recipient) external;
    function withdrawTranche(uint256 trancheId, uint256 amount, address recipient) external;
    function emergencyExit(address recipient) external returns (uint256);
    function deposit(uint256 amount) external returns (uint256);
    function acceptOwnership() external;
}

contract ReentrantTestToken is ERC20 {
    address public attackTarget;
    bool public attackEnabled;
    uint8 public attackMode; // 0 = withdraw, 1 = withdrawTranche, 2 = emergencyExit, 3 = deposit

    // Error(string) selector (0x08c379a0) for "ReentrancyGuard: reentrant call"
    bytes4 public constant ERROR_STRING_SELECTOR = 0x08c379a0;

    error ReentrancySucceededUnexpectedly();
    error ReentrancyNotBlockedByGuard(bytes4 actualSelector);

    constructor(address initialHolder) ERC20("ReentrantToken", "REENT") {
        _mint(initialHolder, 1_000_000 * 1e18);
    }

    function configureAttack(address target, bool enabled) external {
        attackTarget = target;
        attackEnabled = enabled;
        attackMode = 0;
    }

    function configureAttackMode(address target, bool enabled, uint8 mode) external {
        attackTarget = target;
        attackEnabled = enabled;
        attackMode = mode;
    }

    function acceptVaultOwnership(address target) external {
        ISavingsVaultTarget(target).acceptOwnership();
    }

    function executeAsOwner(address target, bytes calldata data) external returns (bytes memory) {
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
        return ret;
    }

    function _triggerAttack(address recipient) internal {
        if (attackEnabled && attackTarget != address(0)) {
            attackEnabled = false;
            bytes memory callData;
            if (attackMode == 0) {
                callData = abi.encodeWithSelector(ISavingsVaultTarget.withdraw.selector, 1e18, recipient);
            } else if (attackMode == 1) {
                callData = abi.encodeWithSelector(ISavingsVaultTarget.withdrawTranche.selector, 0, 1e18, recipient);
            } else if (attackMode == 2) {
                callData = abi.encodeWithSelector(ISavingsVaultTarget.emergencyExit.selector, recipient);
            } else {
                callData = abi.encodeWithSelector(ISavingsVaultTarget.deposit.selector, 1e18);
            }

            (bool ok, bytes memory ret) = attackTarget.call(callData);
            if (ok) revert ReentrancySucceededUnexpectedly();
            bytes4 sel = ret.length >= 4 ? bytes4(ret) : bytes4(0);
            if (sel != ERROR_STRING_SELECTOR) revert ReentrancyNotBlockedByGuard(sel);

            // Re-bubble the exact Error("ReentrancyGuard: reentrant call") revert
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        _triggerAttack(to);
        return super.transfer(to, value);
    }

    function transferFrom(address from, address to, uint256 value) public override returns (bool) {
        _triggerAttack(from);
        return super.transferFrom(from, to, value);
    }
}

contract NonStandardDecimalsTestToken is ERC20 {
    uint8 private immutable _customDecimals;

    constructor(
        address initialHolder,
        uint8 customDecimals_
    ) ERC20("USDC-Sim", "USDC6") {
        _customDecimals = customDecimals_;
        _mint(initialHolder, 1_000_000 * (10 ** customDecimals_));
    }

    function decimals() public view override returns (uint8) {
        return _customDecimals;
    }
}

/**
 * @dev Simulates USDT-style ERC20 whose `transfer` / `transferFrom` return nothing (void).
 */
contract NoReturnERC20TestToken {
    string public name = "NoReturnToken";
    string public symbol = "NRT";
    uint8 public decimals = 6;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(address initialHolder) {
        uint256 supply = 1_000_000 * 1e6;
        totalSupply = supply;
        balanceOf[initialHolder] = supply;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external {
        require(balanceOf[msg.sender] >= amount, "insufficient");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }

    function transferFrom(address from, address to, uint256 amount) external {
        require(balanceOf[from] >= amount, "insufficient");
        require(allowance[from][msg.sender] >= amount, "allowance");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}
