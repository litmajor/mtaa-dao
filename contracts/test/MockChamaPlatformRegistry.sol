// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/proxy/Clones.sol";

contract MockChamaPlatformRegistry {
    uint256 public feeBps;
    address public feeCollector;
    address public strategyRegistry;
    address public apyCalculator;

    constructor(address _collector) {
        feeCollector = _collector;
        strategyRegistry = address(this);
    }

    function isStrategyActive(uint256) external pure returns (bool) {
        return true;
    }

    function cloneTreasury(address impl) external returns (address) {
        return Clones.clone(impl);
    }
}
