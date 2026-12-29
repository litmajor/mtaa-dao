// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./DaoVaultController.sol";

/**
 * @title DaoVaultControllerFactory
 * @notice Canonical factory ensuring at most one `DaoVaultController` per `ChamaTreasury`.
 * @dev Derives all DAO governance from the target `ChamaTreasury` (`daoId()` and
 *      `requiredSignatures() >= 2` validated in `DaoVaultController` constructor).
 */
contract DaoVaultControllerFactory {
    mapping(address => address) public controllerByTreasury;
    mapping(address => bool) public isLegitimateController;
    address[] public deployedControllers;

    event DaoVaultControllerDeployed(
        address indexed controller,
        address indexed chamaTreasury,
        bytes32 indexed daoId,
        address deployedBy,
        uint256 timestamp
    );

    error ZeroAddress();
    error NotContract(address target);
    error ControllerAlreadyDeployed(address chamaTreasury, address existingController);

    function deployController(address chamaTreasury) external returns (address controller) {
        if (chamaTreasury == address(0)) revert ZeroAddress();
        if (chamaTreasury.code.length == 0) revert NotContract(chamaTreasury);

        address existing = controllerByTreasury[chamaTreasury];
        if (existing != address(0)) {
            revert ControllerAlreadyDeployed(chamaTreasury, existing);
        }

        DaoVaultController deployed = new DaoVaultController(chamaTreasury);
        controller = address(deployed);

        controllerByTreasury[chamaTreasury] = controller;
        isLegitimateController[controller] = true;
        deployedControllers.push(controller);

        emit DaoVaultControllerDeployed(
            controller,
            chamaTreasury,
            deployed.daoId(),
            msg.sender,
            block.timestamp
        );
    }

    function totalControllersDeployed() external view returns (uint256) {
        return deployedControllers.length;
    }
}
