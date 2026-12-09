// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/Ownable2Step.sol";

/**
 * @title PlatformRegistry
 * @notice Platform-level settings read by every ChamaTreasury: the protocol fee, where it goes, and
 *         two optional integration addresses.
 *
 * Trust boundary: the owner of this contract can change only these four values. Each treasury caps
 * the fee itself (ChamaTreasury.MAX_FEE_BPS), so even a hostile owner cannot raise it past that,
 * cannot touch signers, thresholds, timelocks or funds, and cannot block withdrawals (a failing
 * registry is treated by treasuries as "no fee").
 */
contract PlatformRegistry is Ownable2Step {
    /// Mirrors ChamaTreasury.MAX_FEE_BPS. Kept equal so a bad setting is refused here too.
    uint256 public constant MAX_FEE_BPS = 100;

    uint256 public feeBps;
    address public feeCollector;
    address public strategyRegistry;
    address public apyCalculator;

    event FeeUpdated(uint256 feeBps, address indexed collector);
    event StrategyRegistryUpdated(address indexed value);
    event ApyCalculatorUpdated(address indexed value);

    error FeeTooHigh();

    constructor(address owner_, uint256 feeBps_, address feeCollector_) Ownable(owner_) {
        _setFee(feeBps_, feeCollector_);
    }

    function setFee(uint256 feeBps_, address feeCollector_) external onlyOwner {
        _setFee(feeBps_, feeCollector_);
    }

    function setStrategyRegistry(address value) external onlyOwner {
        strategyRegistry = value;
        emit StrategyRegistryUpdated(value);
    }

    function setApyCalculator(address value) external onlyOwner {
        apyCalculator = value;
        emit ApyCalculatorUpdated(value);
    }

    function _setFee(uint256 feeBps_, address feeCollector_) internal {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = feeBps_;
        feeCollector = feeCollector_;
        emit FeeUpdated(feeBps_, feeCollector_);
    }
}
