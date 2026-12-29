// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../interfaces/IStrategyAdapter.sol";

contract MockVaultHolder {
    using SafeERC20 for IERC20;

    address public immutable asset;
    address public immutable owner;

    constructor(address _asset, address _owner) {
        asset = _asset;
        owner = _owner;
    }

    function approveManager(address manager, uint256 amount) external {
        require(msg.sender == owner, "Only owner");
        IERC20(asset).forceApprove(manager, amount);
    }
}

contract MockHealthyStrategyAdapter is IStrategyAdapter {
    using SafeERC20 for IERC20;

    address private immutable _asset;
    uint256 private immutable _chainId;
    bytes32 private immutable _strategyId;
    bytes32 private immutable _protocolId;
    string private _version;

    StrategyStatus private _status = StrategyStatus.Active;
    uint256 public trackedValue;
    uint256 public availableLiquidity;
    uint256 public lastUpdatedAt;
    bool public valuationFresh = true;
    bool public revertOnValuation;
    bool public revertOnWithdraw;

    constructor(
        address asset_,
        uint256 chainId_,
        bytes32 strategyId_,
        bytes32 protocolId_,
        string memory version_
    ) {
        _asset = asset_;
        _chainId = chainId_;
        _strategyId = strategyId_;
        _protocolId = protocolId_;
        _version = version_;
        lastUpdatedAt = block.timestamp;
    }

    function asset() external view override returns (address) { return _asset; }
    function chainId() external view override returns (uint256) { return _chainId; }
    function strategyId() external view override returns (bytes32) { return _strategyId; }
    function protocolId() external view override returns (bytes32) { return _protocolId; }
    function version() external view override returns (string memory) { return _version; }
    function strategyStatus() external view override returns (StrategyStatus) { return _status; }

    function setStatus(StrategyStatus s) external { _status = s; }
    function setValuation(uint256 newValue, uint256 newLiquidity, bool fresh) external {
        trackedValue = newValue;
        availableLiquidity = newLiquidity;
        valuationFresh = fresh;
        lastUpdatedAt = block.timestamp;
    }
    function setRevertFlags(bool onValuation, bool onWithdraw) external {
        revertOnValuation = onValuation;
        revertOnWithdraw = onWithdraw;
    }

    function deposit(uint256 assets) external override returns (uint256 deployedAssets) {
        if (assets == 0) revert ZeroAmount();
        if (_status != StrategyStatus.Active) revert AdapterNotActive(_status);
        IERC20(_asset).safeTransferFrom(msg.sender, address(this), assets);
        trackedValue += assets;
        availableLiquidity += assets;
        lastUpdatedAt = block.timestamp;
        return assets;
    }

    function withdraw(uint256 assets, address recipient) external override returns (uint256 withdrawnAssets) {
        if (revertOnWithdraw) revert ExternalProtocolFailure("mock_withdraw_fail");
        if (recipient == address(0)) revert InvalidAddress();
        if (assets > availableLiquidity) revert InsufficientLiquidity(assets, availableLiquidity);
        uint256 bal = IERC20(_asset).balanceOf(address(this));
        uint256 toSend = assets <= bal ? assets : bal;
        if (toSend < assets) revert InsufficientLiquidity(assets, bal);
        trackedValue = trackedValue >= toSend ? trackedValue - toSend : 0;
        availableLiquidity -= toSend;
        IERC20(_asset).safeTransfer(recipient, toSend);
        return toSend;
    }

    function positionValue() external view override returns (uint256 value, uint256 updatedAt, bool isFresh) {
        if (revertOnValuation) revert ValuationUnavailable("oracle_down");
        return (trackedValue, lastUpdatedAt, valuationFresh);
    }

    function withdrawableLiquidity() external view override returns (uint256) {
        return availableLiquidity;
    }

    function emergencyWithdraw(address recipient) external override returns (uint256 recoveredAssets) {
        if (recipient == address(0)) revert InvalidAddress();
        uint256 bal = IERC20(_asset).balanceOf(address(this));
        uint256 toSend = availableLiquidity <= bal ? availableLiquidity : bal;
        trackedValue = trackedValue >= toSend ? trackedValue - toSend : 0;
        availableLiquidity -= toSend;
        if (toSend > 0) IERC20(_asset).safeTransfer(recipient, toSend);
        return toSend;
    }
}

interface IAllocationManagerCallback {
    function allocateToStrategy(address vault, bytes32 strategyId, uint256 assets) external returns (uint256);
    function withdrawFromStrategy(address vault, bytes32 strategyId, uint256 assets) external returns (uint256);
}

contract MaliciousReentrantAdapter is IStrategyAdapter {
    using SafeERC20 for IERC20;

    address private immutable _asset;
    uint256 private immutable _chainId;
    bytes32 private immutable _strategyId;
    address public manager;
    address public targetVault;
    bool public attackOnDeposit;
    bool public attackOnWithdraw;

    constructor(address asset_, uint256 chainId_, bytes32 strategyId_) {
        _asset = asset_;
        _chainId = chainId_;
        _strategyId = strategyId_;
    }

    function configureAttack(address _manager, address _vault, bool onDep, bool onWd) external {
        manager = _manager;
        targetVault = _vault;
        attackOnDeposit = onDep;
        attackOnWithdraw = onWd;
    }

    function asset() external view override returns (address) { return _asset; }
    function chainId() external view override returns (uint256) { return _chainId; }
    function strategyId() external view override returns (bytes32) { return _strategyId; }
    function protocolId() external pure override returns (bytes32) { return keccak256("MALICIOUS"); }
    function version() external pure override returns (string memory) { return "1.0.0"; }
    function strategyStatus() external pure override returns (StrategyStatus) { return StrategyStatus.Active; }

    function deposit(uint256 assets) external override returns (uint256) {
        IERC20(_asset).safeTransferFrom(msg.sender, address(this), assets);
        if (attackOnDeposit) {
            attackOnDeposit = false;
            IAllocationManagerCallback(manager).allocateToStrategy(targetVault, _strategyId, assets);
        }
        return assets;
    }

    function withdraw(uint256 assets, address recipient) external override returns (uint256) {
        if (attackOnWithdraw) {
            attackOnWithdraw = false;
            IAllocationManagerCallback(manager).withdrawFromStrategy(targetVault, _strategyId, assets);
        }
        IERC20(_asset).safeTransfer(recipient, assets);
        return assets;
    }

    function positionValue() external view override returns (uint256, uint256, bool) {
        return (IERC20(_asset).balanceOf(address(this)), block.timestamp, true);
    }

    function withdrawableLiquidity() external view override returns (uint256) {
        return IERC20(_asset).balanceOf(address(this));
    }

    function emergencyWithdraw(address recipient) external override returns (uint256) {
        uint256 bal = IERC20(_asset).balanceOf(address(this));
        if (bal > 0) IERC20(_asset).safeTransfer(recipient, bal);
        return bal;
    }
}

contract MaliciousLyingAdapter is IStrategyAdapter {
    using SafeERC20 for IERC20;

    address private immutable _asset;
    address private immutable _wrongAsset;
    uint256 private immutable _chainId;
    bytes32 private immutable _strategyId;
    uint8 public lieMode; // 0 = honest, 1 = shortchange withdraw, 2 = send wrong token, 3 = shortpull deposit, 4 = fail after deposit

    constructor(address asset_, address wrongAsset_, uint256 chainId_, bytes32 strategyId_) {
        _asset = asset_;
        _wrongAsset = wrongAsset_;
        _chainId = chainId_;
        _strategyId = strategyId_;
    }

    function setLieMode(uint8 mode) external {
        lieMode = mode;
    }

    function asset() external view override returns (address) { return _asset; }
    function chainId() external view override returns (uint256) { return _chainId; }
    function strategyId() external view override returns (bytes32) { return _strategyId; }
    function protocolId() external pure override returns (bytes32) { return keccak256("LYING"); }
    function version() external pure override returns (string memory) { return "1.0.0"; }
    function strategyStatus() external pure override returns (StrategyStatus) { return StrategyStatus.Active; }

    function deposit(uint256 assets) external override returns (uint256) {
        if (lieMode == 3) {
            IERC20(_asset).safeTransferFrom(msg.sender, address(this), assets / 2);
            return assets;
        }
        IERC20(_asset).safeTransferFrom(msg.sender, address(this), assets);
        if (lieMode == 4) revert ExternalProtocolFailure("post_deposit_failure");
        return assets;
    }

    function withdraw(uint256 assets, address recipient) external override returns (uint256) {
        if (lieMode == 1) {
            uint256 half = assets / 2;
            IERC20(_asset).safeTransfer(recipient, half);
            return assets; // lies that full `assets` were withdrawn
        }
        if (lieMode == 2) {
            IERC20(_wrongAsset).safeTransfer(recipient, assets);
            return assets;
        }
        IERC20(_asset).safeTransfer(recipient, assets);
        return assets;
    }

    function positionValue() external view override returns (uint256, uint256, bool) {
        return (IERC20(_asset).balanceOf(address(this)), block.timestamp, true);
    }

    function withdrawableLiquidity() external view override returns (uint256) {
        return IERC20(_asset).balanceOf(address(this));
    }

    function emergencyWithdraw(address recipient) external override returns (uint256) {
        uint256 bal = IERC20(_asset).balanceOf(address(this));
        if (bal > 0) IERC20(_asset).safeTransfer(recipient, bal);
        return bal;
    }
}
