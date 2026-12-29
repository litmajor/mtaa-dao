// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract TestSpawnGateway {
    event SpawnCreditConsumed(address indexed user, uint256 vaultType);

    function consumeSpawnCredit(address user, uint256 vaultType) external {
        emit SpawnCreditConsumed(user, vaultType);
    }
}

contract TestPriceOracle {
    uint256 public price = 1e18; // $1.00

    function setPrice(uint256 newPrice) external {
        price = newPrice;
    }

    function getPrice() external view returns (uint256) {
        return price;
    }
}
