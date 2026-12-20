// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/utils/math/Math.sol";


interface IUniswapRouter {
    function swapExactTokensForTokens(
        uint amountIn,
        uint amountOutMin,
        address[] calldata path,
        address to,
        uint deadline
    ) external returns (uint[] memory amounts);
    
    function getAmountsOut(
        uint amountIn,
        address[] calldata path
    ) external view returns (uint[] memory amounts);
}

interface IPriceOracle {
    function getPrice(address token) external view returns (uint256);
}

/**
 * @title MultiAssetVault
 * @notice DAO vault that holds multiple cryptocurrencies and mints shares
 * @dev ERC20 share tokens representing proportional ownership of vault assets
 * @dev Supports Phase 1 (BTC, ETH, CELO) → Phase 4 (11+ assets)
 */
contract MultiAssetVault is ERC20, AccessControl, ReentrancyGuard, Pausable {
    using SafeERC20 for IERC20;
    using Math for uint256;
    
    bytes32 public constant MANAGER_ROLE = keccak256("MANAGER_ROLE");
    bytes32 public constant REBALANCER_ROLE = keccak256("REBALANCER_ROLE");
    
    // Vault configuration
    uint256 public totalValueLocked; // In USD (scaled by 1e8 for precision)
    uint256 public performanceFee; // In basis points (e.g., 200 = 2%)
    uint256 public minimumInvestment; // In USD (scaled by 1e8)
    address public feeCollector;
    address public priceOracle; // Oracle for asset pricing
    address public uniswapRouter; // Uniswap V2/V3 router for swaps
    // Slippage control (basis points). Default 50 = 0.5%
    uint256 public maxSlippageBps;
    address public stablecoin; // Primary stablecoin used for buys/sells (e.g., cUSD)
    uint256 public withdrawalLockupPeriod; // seconds (0 = disabled)
    
    // Protocol Fees
    address public platformFeeCollector;
    uint256 public constant PROTOCOL_WITHDRAW_FEE_BPS = 25; // 0.25%
    uint256 public constant PROTOCOL_REBALANCE_FEE_BPS = 15; // 0.15%

    // --- Non-custodial bounds -------------------------------------------------
    // Nothing here lets the admin or manager take depositor funds out of the vault. What they can still
    // do (trade between registered assets, change the oracle or router) is bounded and delayed so
    // depositors can leave first, and exitInKind never depends on the oracle, the router or a pause.
    uint256 public constant CONFIG_DELAY = 3 days;
    uint256 public constant MAX_SLIPPAGE_BPS_CAP = 500;       // 5% per swap, hard cap
    uint256 public constant MAX_LOCKUP = 7 days;
    uint256 public constant MAX_DAILY_TURNOVER_BPS = 2500;    // at most 25% of NAV swapped in a rolling day
    uint256 public constant MAX_ASSETS = 20;

    enum ConfigKind { ORACLE, ROUTER, STABLECOIN }
    struct PendingConfig { address value; uint256 executableAfter; }
    mapping(ConfigKind => PendingConfig) public pendingConfig;

    uint256 public turnoverWindowStart;
    uint256 public turnoverUsed; // USD, 1e8
    event ConfigProposed(ConfigKind indexed kind, address value, uint256 executableAfter);
    event ConfigCancelled(ConfigKind indexed kind);
    event StablecoinUpdated(address indexed stablecoin);
    event ExitInKind(address indexed investor, uint256 sharesBurned);

    // Track user's last deposit timestamp for withdrawal lockup enforcement
    mapping(address => uint256) private lastDepositTime;
    
    // Asset registry - all supported assets
    struct Asset {
        address tokenAddress;
        string symbol;
        uint8 decimals;
        uint256 allocationBasisPoints; // In basis points (10000 = 100%)
        bool isActive;
        uint256 balance; // Current vault balance of this asset
    }
    
    mapping(bytes32 => Asset) public assets; // keccak256(symbol) => Asset
    bytes32[] public activeAssetSymbols; // List of active asset symbols
    
    // Historical allocations for rebalancing
    mapping(uint256 => uint256) public allocationHistory; // Timestamp => allocation bps
    
    // Investment tracking
    struct Investment {
        address investor;
        uint256 sharesMinted;
        uint256 usdValue;
        uint256 timestamp;
    }
    
    Investment[] public investments;
    mapping(address => uint256[]) public userInvestments;
    
    // Events
    event AssetRegistered(bytes32 indexed symbolHash, address indexed token, uint8 decimals);
    event AssetRemoved(bytes32 indexed symbolHash);
    event AllocationUpdated(bytes32 indexed symbolHash, uint256 newAllocation);
    event AssetAcquired(bytes32 indexed symbolHash, address indexed acquiredFrom, uint256 amount, uint256 pricePerUnit);
    event RebalancingTriggered(uint256 timestamp, uint256 totalAssets);
    event InvestmentEvent(address indexed investor, uint256 usdAmount, uint256 sharesMinted, uint256 sharePrice);
    event Withdrawal(address indexed investor, uint256 sharesRedeemed, uint256 usdValue, uint256 fee);
    event Rebalanced(uint256 timestamp, uint256 newTVL);
    event PerformanceFeeUpdated(uint256 newFee);
    event MinimumInvestmentUpdated(uint256 newMinimum);
    event OracleUpdated(address indexed newOracle);
    event RouterUpdated(address indexed newRouter);

    // Errors
    error InvalidStablecoin();
    error AmountMustBePositive();
    error AssetNotActive();
    error DEXEstimateFailed();

    /**
     * @notice Initialize the multi-asset vault
     * @param name Share token name (e.g., "Multi-Asset Pool")
     * @param symbol Share token symbol (e.g., "MAP")
     * @param _feeCollector Address to collect performance fees
     * @param _priceOracle Address of price oracle contract
     * @param _uniswapRouter Address of Uniswap router
     * @param _admin Receives every role; the deployer keeps none
     */
    constructor(
        string memory name,
        string memory symbol,
        address _feeCollector,
        address _priceOracle,
        address _uniswapRouter,
        address _admin
    ) ERC20(name, symbol) {
        require(_admin != address(0), "Invalid admin");
        require(_feeCollector != address(0), "Invalid fee collector");
        require(_priceOracle != address(0), "Invalid price oracle");
        require(_uniswapRouter != address(0), "Invalid router");
        
        // The deployer keeps nothing. The admin should be a multisig or quorum treasury, never a single key.
        _grantRole(DEFAULT_ADMIN_ROLE, _admin);
        _grantRole(MANAGER_ROLE, _admin);
        _grantRole(REBALANCER_ROLE, _admin);
        
        feeCollector = _feeCollector;
        priceOracle = _priceOracle;
        uniswapRouter = _uniswapRouter;
        
        performanceFee = 200; // 2%
        minimumInvestment = 10 * 1e8; // $10 USD
        maxSlippageBps = 50; // 0.5% default (hard cap MAX_SLIPPAGE_BPS_CAP)
        withdrawalLockupPeriod = 0;
    }

    // --- Asset Registration & Management ---

    /**
     * @notice Register a new asset for the vault
     * @param symbol Asset symbol (e.g., "BTC", "ETH")
     * @param tokenAddress Address of token contract
     * @param decimals Token decimals
     * @param initialAllocation Initial allocation in basis points
     */
    function registerAsset(
        string memory symbol,
        address tokenAddress,
        uint8 decimals,
        uint256 initialAllocation
    ) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(tokenAddress != address(0), "Invalid token address");
        require(decimals > 0 && decimals <= 18, "Invalid decimals");
        require(initialAllocation <= 10000, "Allocation cannot exceed 100%");
        
        bytes32 symbolHash = keccak256(abi.encodePacked(symbol));

        // A symbol is registered once. Re-registering would reset its tracked balance and could point it at
        // another token, so a registered symbol is deactivated, never rewritten.
        require(assets[symbolHash].tokenAddress == address(0), "Symbol already registered");
        require(activeAssetSymbols.length < MAX_ASSETS, "Too many assets");
        for (uint256 i = 0; i < activeAssetSymbols.length; ++i) {
            require(assets[activeAssetSymbols[i]].tokenAddress != tokenAddress, "Token already registered");
        }
        activeAssetSymbols.push(symbolHash);
        
        assets[symbolHash] = Asset({
            tokenAddress: tokenAddress,
            symbol: symbol,
            decimals: decimals,
            allocationBasisPoints: initialAllocation,
            isActive: true,
            balance: 0
        });
        
        emit AssetRegistered(symbolHash, tokenAddress, decimals);
    }

    /**
     * @notice Deactivate an asset
     * @param symbol Asset symbol
     */
    function deactivateAsset(string memory symbol) external onlyRole(DEFAULT_ADMIN_ROLE) {
        bytes32 symbolHash = keccak256(abi.encodePacked(symbol));
        require(assets[symbolHash].isActive, "Asset not active");
        
        assets[symbolHash].isActive = false;
        emit AssetRemoved(symbolHash);
    }

    /**
     * @notice Update asset allocation percentages
     * @param symbol Asset symbol
     * @param newAllocation New allocation in basis points
     */
    function updateAssetAllocation(
        string memory symbol,
        uint256 newAllocation
    ) external onlyRole(MANAGER_ROLE) {
        bytes32 symbolHash = keccak256(abi.encodePacked(symbol));
        require(assets[symbolHash].isActive, "Asset not active");
        require(newAllocation <= 10000, "Allocation cannot exceed 100%");
        
        assets[symbolHash].allocationBasisPoints = newAllocation;
        emit AllocationUpdated(symbolHash, newAllocation);
    }

    /**
     * @notice Get asset address by symbol
     * @param symbol Asset symbol
     * @return Token address
     */
    function getAssetAddress(string memory symbol) external view returns (address) {
        bytes32 symbolHash = keccak256(abi.encodePacked(symbol));
        return assets[symbolHash].tokenAddress;
    }

    /**
     * @notice Get total allocation for all active assets
     * @return Total allocation in basis points
     */
    function getTotalAllocation() external view returns (uint256) {
        uint256 total = 0;
        for (uint256 i = 0; i < activeAssetSymbols.length; ++i) {
            if (assets[activeAssetSymbols[i]].isActive) {
                total += assets[activeAssetSymbols[i]].allocationBasisPoints;
            }
        }
        return total;
    }

    /**
     * @notice Get all active assets
     * @return Array of asset symbols and their info
     */
    function getActiveAssets() external view returns (Asset[] memory) {
        uint256 count = 0;
        for (uint256 i = 0; i < activeAssetSymbols.length; ++i) {
            if (assets[activeAssetSymbols[i]].isActive) count++;
        }
        
        Asset[] memory activeAssets = new Asset[](count);
        uint256 index = 0;
        for (uint256 i = 0; i < activeAssetSymbols.length; ++i) {
            if (assets[activeAssetSymbols[i]].isActive) {
                activeAssets[index] = assets[activeAssetSymbols[i]];
                index++;
            }
        }
        return activeAssets;
    }
    
    // --- Investment Functions ---
    
    /**
     * @notice Invest in the pool by depositing USD value stablecoin
     * @param usdAmount Amount in USD to invest (scaled by 1e8)
     * @return sharesMinted Number of shares minted to investor
     */
    function invest(uint256 usdAmount) external nonReentrant whenNotPaused returns (uint256 sharesMinted) {
        require(usdAmount >= minimumInvestment, "Below minimum investment");
        require(stablecoin != address(0), "Stablecoin not set");
        
        uint8 stableDecimals = 18;
        try ERC20(stablecoin).decimals() returns (uint8 sd) { stableDecimals = sd; } catch {}
        uint256 stablePrice = IPriceOracle(priceOracle).getPrice(stablecoin);
        require(stablePrice > 0, "Stablecoin oracle malfunction");
        uint256 stableAmount = (usdAmount * (10 ** stableDecimals)) / stablePrice;

        // Calculate shares to mint based on current pool value excluding this deposit.
        uint256 portfolioValue = calculateTotalAssetValue() + getStablecoinValue();
        if (totalSupply() == 0) {
            // First investment: 1:1 ratio
            sharesMinted = usdAmount;
        } else {
            require(portfolioValue > 0, "Vault has zero NAV");
            sharesMinted = Math.mulDiv(usdAmount, totalSupply(), portfolioValue);
        }

        IERC20(stablecoin).safeTransferFrom(msg.sender, address(this), stableAmount);

        // Mint share tokens
        _mint(msg.sender, sharesMinted);

        // Update book-value ledger
        totalValueLocked += usdAmount;
        
        // Record investment
        investments.push(Investment({
            investor: msg.sender,
            sharesMinted: sharesMinted,
            usdValue: usdAmount,
            timestamp: block.timestamp
        }));
        
        userInvestments[msg.sender].push(investments.length - 1);

        // record deposit time for potential lockup enforcement
        lastDepositTime[msg.sender] = block.timestamp;
        
        uint256 sharePrice = getSharePrice();
        emit InvestmentEvent(msg.sender, usdAmount, sharesMinted, sharePrice);
        
        return sharesMinted;
    }

    /**
     * @notice Withdraw from the pool by burning shares
     * @param shares Number of shares to redeem
     * @return netAmount USD amount returned after fees
     */
    function withdraw(uint256 shares) external nonReentrant returns (uint256 netAmount) {
        require(balanceOf(msg.sender) >= shares, "Insufficient shares");
        require(stablecoin != address(0), "Stablecoin not set");

        // Enforce withdrawal lockup if configured
        if (withdrawalLockupPeriod > 0) {
            uint256 last = lastDepositTime[msg.sender];
            require(last > 0, "No deposit record for user");
            require(block.timestamp >= last + withdrawalLockupPeriod, "Withdrawal locked");
        }
        
        // Calculate USD value of shares based on current NAV including cash
        uint256 portfolioValue = calculateTotalAssetValue() + getStablecoinValue();
        uint256 usdValue = Math.mulDiv(shares, portfolioValue, totalSupply());
        
        // Calculate performance fee and protocol fee
        uint256 fee = (usdValue * performanceFee) / 10000;
        uint256 protocolFee = (usdValue * PROTOCOL_WITHDRAW_FEE_BPS) / 10000;
        netAmount = usdValue - fee - protocolFee;
        
        // Calculate the book-value claim being burned, preserving the historical
        // `totalValueLocked` ledger as deposits minus redemptions.
        uint256 bookValueRedeemed = (shares * totalValueLocked) / totalSupply();

        // Burn shares
        _burn(msg.sender, shares);
        
        // Update book-value ledger
        totalValueLocked -= bookValueRedeemed;
        
        // Transfer fees to collectors
        uint8 stableDecimals = 18;
        try ERC20(stablecoin).decimals() returns (uint8 sd) { stableDecimals = sd; } catch {}
        uint256 stablePrice = IPriceOracle(priceOracle).getPrice(stablecoin);
        require(stablePrice > 0, "Stablecoin oracle malfunction");

        uint256 stableNetAmount = (netAmount * (10 ** stableDecimals)) / stablePrice;
        uint256 stableFeeAmount = (fee * (10 ** stableDecimals)) / stablePrice;
        uint256 stableProtocolFeeAmount = (protocolFee * (10 ** stableDecimals)) / stablePrice;

        uint256 stableBalance = IERC20(stablecoin).balanceOf(address(this));
        require(stableBalance >= stableNetAmount + stableFeeAmount + stableProtocolFeeAmount, "Insufficient stablecoin buffer");

        IERC20(stablecoin).safeTransfer(msg.sender, stableNetAmount);
        
        if (stableFeeAmount > 0 && feeCollector != address(0)) {
            IERC20(stablecoin).safeTransfer(feeCollector, stableFeeAmount);
        }
        if (stableProtocolFeeAmount > 0 && platformFeeCollector != address(0)) {
            IERC20(stablecoin).safeTransfer(platformFeeCollector, stableProtocolFeeAmount);
        }
        
        emit Withdrawal(msg.sender, shares, usdValue, fee);
        
        return netAmount;
    }

    // --- Admin setters for new config ---

    /// @notice First-time stablecoin only. Changing it later goes through proposeConfig and its delay.
    function initializeStablecoin(address _stablecoin) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(stablecoin == address(0), "Stablecoin already set");
        require(_stablecoin != address(0), "Invalid stablecoin");
        stablecoin = _stablecoin;
        emit StablecoinUpdated(_stablecoin);
    }

    function setMaxSlippageBps(uint256 bps) external onlyRole(MANAGER_ROLE) {
        require(bps <= MAX_SLIPPAGE_BPS_CAP, "Max slippage too high");
        maxSlippageBps = bps;
    }

    function setWithdrawalLockupPeriod(uint256 secondsLock) external onlyRole(MANAGER_ROLE) {
        require(secondsLock <= MAX_LOCKUP, "Lockup too long");
        withdrawalLockupPeriod = secondsLock;
        emit MinimumInvestmentUpdated(minimumInvestment); // reuse event for visibility (no dedicated event)
    }

    /**
     * @notice Get symbol hash by token address
     */
    function _getSymbolHash(address token) internal view returns (bytes32) {
        for (uint256 i = 0; i < activeAssetSymbols.length; ++i) {
            if (assets[activeAssetSymbols[i]].tokenAddress == token) {
                return activeAssetSymbols[i];
            }
        }
        revert("Asset not found");
    }

    /**
     * @notice Perform a batch rebalance by executing multiple swaps
     * @param tokenAddresses Array of token addresses to buy/sell
     * @param amounts Array of input amounts (for buys: stablecoin units; for sells: token units)
     * @param isBuy Array of flags indicating buy (true) or sell (false)
     */
    function batchRebalance(
        address[] calldata tokenAddresses,
        uint256[] calldata amounts,
        bool[] calldata isBuy
    ) external onlyRole(REBALANCER_ROLE) nonReentrant {
        require(tokenAddresses.length == amounts.length && amounts.length == isBuy.length, "Array length mismatch");
        require(stablecoin != address(0), "Stablecoin not set");

        for (uint256 i = 0; i < tokenAddresses.length; ++i) {
            address token = tokenAddresses[i];
            uint256 amt = amounts[i];
            bool buy = isBuy[i];
            _requireActiveAsset(token);

            if (buy) {
                // Buy token using stablecoin
                IERC20(stablecoin).safeIncreaseAllowance(uniswapRouter, amt);
                address[] memory path = new address[](2);
                path[0] = stablecoin;
                path[1] = token;

                // Determine oracle-based minOut
                uint256 pricePerUnit = IPriceOracle(priceOracle).getPrice(token);
                require(pricePerUnit > 0, "Oracle malfunction");

                uint8 assetDecimals = 18;
                try IERC20Metadata(token).decimals() returns (uint8 ad) { assetDecimals = ad; } catch {}
                uint8 stableDecimals = 18;
                try IERC20Metadata(stablecoin).decimals() returns (uint8 sd) { stableDecimals = sd; } catch {}

                uint256 stablePrice = IPriceOracle(priceOracle).getPrice(stablecoin);
                require(stablePrice > 0, "Stablecoin oracle malfunction");
                _spendTurnover((amt * stablePrice) / (10 ** stableDecimals));

                uint256 expectedTarget = (amt * stablePrice * (10 ** assetDecimals)) / (pricePerUnit * (10 ** stableDecimals));
                uint256 minOut = (expectedTarget * (10000 - maxSlippageBps)) / 10000;

                IUniswapRouter(uniswapRouter).swapExactTokensForTokens(amt, minOut, path, address(this), block.timestamp + 300);
                
                bytes32 symbolHash = _getSymbolHash(token);
                assets[symbolHash].balance = IERC20(token).balanceOf(address(this));
            } else {
                // Sell token to stablecoin
                IERC20(token).safeIncreaseAllowance(uniswapRouter, amt);
                address[] memory path = new address[](2);
                path[0] = token;
                path[1] = stablecoin;

                uint8 assetDecimals = 18;
                try IERC20Metadata(token).decimals() returns (uint8 ad) { assetDecimals = ad; } catch {}
                uint8 stableDecimals = 18;
                try IERC20Metadata(stablecoin).decimals() returns (uint8 sd) { stableDecimals = sd; } catch {}

                // Use oracle prices to compute expected stablecoin amount for the token being sold
                uint256 assetPricePerUnit = IPriceOracle(priceOracle).getPrice(token);
                require(assetPricePerUnit > 0, "Oracle malfunction");
                uint256 stablePrice = IPriceOracle(priceOracle).getPrice(stablecoin);
                require(stablePrice > 0, "Stablecoin oracle malfunction");

                // expected stablecoin amount = amt * assetPricePerUnit / stablePrice
                // normalize decimals so result is in stablecoin token units
                // formula: expectedStable = (amt * assetPricePerUnit * (10 ** stableDecimals)) / (stablePrice * (10 ** assetDecimals))
                uint256 expectedStable = (amt * assetPricePerUnit * (10 ** stableDecimals)) / (stablePrice * (10 ** assetDecimals));
                _spendTurnover((amt * assetPricePerUnit) / (10 ** assetDecimals));

                // Account for the AMM's pool fee (30 bps) so honest executions
                // that pay the pool fee do not falsely revert. Reserve the remaining
                // slippage band for protection.
                uint256 poolFeeBps = 30;
                uint256 effectiveSlippage = maxSlippageBps;
                if (effectiveSlippage + poolFeeBps >= 10000) {
                    // avoid underflow; cap to zero floor
                    effectiveSlippage = 0;
                } else {
                    effectiveSlippage = effectiveSlippage + poolFeeBps;
                }

                uint256 minOut = (expectedStable * (10000 - effectiveSlippage)) / 10000;

                IUniswapRouter(uniswapRouter).swapExactTokensForTokens(amt, minOut, path, address(this), block.timestamp + 300);
                
                bytes32 symbolHash = _getSymbolHash(token);
                assets[symbolHash].balance = IERC20(token).balanceOf(address(this));
            }
        }

        emit Rebalanced(block.timestamp, calculateTotalAssetValue());
    }

    // --- Asset Acquisition via DEX Swaps ---

    /**
     * @notice Acquire asset from stablecoin via DEX swap
     * @param stablecoinAddress Source stablecoin (e.g., cUSD)
     * @param targetAssetSymbol Target asset symbol (e.g., "BTC")
     * @param stablecoinAmount Amount of stablecoin to swap
     * @param minAmountOut Minimum amount of target asset (slippage protection)
     */
    function acquireAssetViaSwap(
        address stablecoinAddress,
        string memory targetAssetSymbol,
        uint256 stablecoinAmount,
        uint256 minAmountOut
    ) external onlyRole(MANAGER_ROLE) nonReentrant returns (uint256 amountReceived) {
        require(stablecoinAddress != address(0) && stablecoinAddress == stablecoin, "Invalid stablecoin");
        require(stablecoinAmount > 0, "Amount must be > 0");
        
        bytes32 symbolHash = keccak256(abi.encodePacked(targetAssetSymbol));
        require(assets[symbolHash].isActive, "Asset not active");
        
        address targetAssetAddress = assets[symbolHash].tokenAddress;

        // Build swap path
        address[] memory path = new address[](2);
        path[0] = stablecoinAddress;
        path[1] = targetAssetAddress;

        // 1) Verify on-chain DEX estimate and compare with oracle to prevent sandwich/price-manipulation
        uint256 estimatedOut = 0;
        try IUniswapRouter(uniswapRouter).getAmountsOut(stablecoinAmount, path) returns (uint[] memory amounts) {
            estimatedOut = amounts[amounts.length - 1];
        } catch {
            revert DEXEstimateFailed();
        }

        require(estimatedOut > 0, "DEX estimate zero");

        // Allowed minimum based on configured max slippage
        uint256 allowedMin = (estimatedOut * (10000 - maxSlippageBps)) / 10000;

        // 2) Check oracle sanity
        uint256 oraclePrice = IPriceOracle(priceOracle).getPrice(targetAssetAddress);
        require(oraclePrice > 0, "Oracle malfunction");

        // Normalize decimals and compute implied price per unit from DEX estimate (USD scaled by 1e8)
        uint8 assetDecimals = 18;
        try IERC20Metadata(targetAssetAddress).decimals() returns (uint8 ad) { assetDecimals = ad; } catch {}
        uint8 stableDecimals = 18;
        try IERC20Metadata(stablecoinAddress).decimals() returns (uint8 sd) { stableDecimals = sd; } catch {}

        uint256 stablePrice = IPriceOracle(priceOracle).getPrice(stablecoinAddress);
        require(stablePrice > 0, "Stablecoin oracle malfunction");

        // impliedPricePerUnit = (stablecoinAmount * stablePrice / 10**stableDecimals) / (estimatedOut / 10**assetDecimals)
        // rearranged to maintain integer arithmetic and keep scale of 1e8 from stablePrice
        uint256 impliedPricePerUnit = (stablecoinAmount * stablePrice * (10 ** assetDecimals)) / (estimatedOut * (10 ** stableDecimals));

        uint256 priceDiffBps;
        if (impliedPricePerUnit > oraclePrice) {
            priceDiffBps = ((impliedPricePerUnit - oraclePrice) * 10000) / oraclePrice;
        } else {
            priceDiffBps = ((oraclePrice - impliedPricePerUnit) * 10000) / oraclePrice;
        }

        require(priceDiffBps <= maxSlippageBps, "Price deviates from oracle");
        _spendTurnover((stablecoinAmount * stablePrice) / (10 ** stableDecimals));

        // Ensure manager-provided minAmountOut is not lower than allowed minimum
        require(minAmountOut >= allowedMin, "minAmountOut too low");

        // Approve router to spend stablecoin
        IERC20(stablecoinAddress).safeIncreaseAllowance(uniswapRouter, stablecoinAmount);

        // Execute swap
        uint[] memory swapAmounts = IUniswapRouter(uniswapRouter).swapExactTokensForTokens(
            stablecoinAmount,
            minAmountOut,
            path,
            address(this),
            block.timestamp + 300
        );
        amountReceived = swapAmounts[swapAmounts.length - 1];
        
        // Update asset balance
        assets[symbolHash].balance += amountReceived;
        
        // Get price per unit for event logging (USD scaled by 1e8)
        uint256 pricePerUnit = (stablecoinAmount * stablePrice * (10 ** assetDecimals)) / (amountReceived * (10 ** stableDecimals));
        
        emit AssetAcquired(symbolHash, stablecoinAddress, amountReceived, pricePerUnit);
        
        return amountReceived;
    }

    /**
     * @notice Get estimated output for a swap
     * @param stablecoinAddress Source stablecoin
     * @param targetAssetSymbol Target asset
     * @param stablecoinAmount Input amount
     * @return estimatedOutput Estimated output amount
     */
    function getSwapEstimate(
        address stablecoinAddress,
        string memory targetAssetSymbol,
        uint256 stablecoinAmount
    ) external view returns (uint256 estimatedOutput) {
        bytes32 symbolHash = keccak256(abi.encodePacked(targetAssetSymbol));
        require(assets[symbolHash].isActive, "Asset not active");
        
        address[] memory path = new address[](2);
        path[0] = stablecoinAddress;
        path[1] = assets[symbolHash].tokenAddress;
        
        try IUniswapRouter(uniswapRouter).getAmountsOut(stablecoinAmount, path) returns (uint[] memory amounts) {
            return amounts[amounts.length - 1];
        } catch {
            return 0;
        }
    }

    // --- Rebalancing & Management ---

    /**
     * @notice Rebalance portfolio to match target allocations
     * @dev Manager must execute swaps to match allocations
     */
    function rebalance() external onlyRole(REBALANCER_ROLE) nonReentrant {
        uint256 totalAssets = calculateTotalAssetValue();
        require(totalAssets > 0, "No assets to rebalance");
        
        // For each active asset, compare current allocation to target
        for (uint256 i = 0; i < activeAssetSymbols.length; ++i) {
            bytes32 symbolHash = activeAssetSymbols[i];
            if (!assets[symbolHash].isActive) continue;
            
            Asset storage asset = assets[symbolHash];
            uint256 assetValue = getAssetValue(symbolHash);
            uint256 currentAllocationBps = (assetValue * 10000) / totalAssets;
            uint256 targetAllocationBps = asset.allocationBasisPoints;
            
            // If allocation differs significantly from target (> 1%), log for review
            if (currentAllocationBps != targetAllocationBps) {
                emit RebalancingTriggered(block.timestamp, totalAssets);
            }
        }
        
        emit Rebalanced(block.timestamp, totalAssets);
    }

    /**
     * @notice Calculate total value of all assets
     * @return Total value in USD (scaled by 1e8)
     */
    function calculateTotalAssetValue() public view returns (uint256) {
        uint256 total = 0;
        for (uint256 i = 0; i < activeAssetSymbols.length; ++i) {
            total += getAssetValue(activeAssetSymbols[i]);
        }
        return total;
    }

    /**
     * @notice Get USD value of specific asset
     * @param symbolHash Hash of asset symbol
     * @return Value in USD (scaled by 1e8)
     */
    function getAssetValue(bytes32 symbolHash) public view returns (uint256) {
        Asset memory asset = assets[symbolHash];
        if (!asset.isActive || asset.balance == 0) return 0;
        
        // Get price from oracle (in USD, scaled by 1e8)
        uint256 pricePerUnit = IPriceOracle(priceOracle).getPrice(asset.tokenAddress);
        require(pricePerUnit > 0, "Oracle malfunction");
        
        // Convert balance to USD value accounting for decimals
        uint256 normalizedBalance = (asset.balance * 1e8) / (10 ** asset.decimals);
        return (normalizedBalance * pricePerUnit) / 1e8;
    }

    /**
     * @notice Get the current USD value of the vault's stablecoin buffer
     * @return USD value in 1e8 units
     */
    function getStablecoinValue() public view returns (uint256) {
        if (stablecoin == address(0)) return 0;
        uint256 stableBalance = IERC20(stablecoin).balanceOf(address(this));
        if (stableBalance == 0) return 0;

        uint8 stableDecimals = 18;
        try IERC20Metadata(stablecoin).decimals() returns (uint8 sd) {
            stableDecimals = sd;
        } catch {}

        uint256 stablePrice = IPriceOracle(priceOracle).getPrice(stablecoin);
        require(stablePrice > 0, "Stablecoin oracle malfunction");

        uint256 normalizedBalance = (stableBalance * 1e8) / (10 ** stableDecimals);
        return (normalizedBalance * stablePrice) / 1e8;
    }

    /**
     * @notice Get portfolio composition
     * @return Array of asset symbols with their current allocation percentages
     */
    function getPortfolioComposition() external view returns (string[] memory, uint256[] memory) {
        uint256 totalAssets = calculateTotalAssetValue();
        require(totalAssets > 0, "No assets in portfolio");
        
        uint256 activeCount = 0;
        for (uint256 i = 0; i < activeAssetSymbols.length; ++i) {
            if (assets[activeAssetSymbols[i]].isActive) activeCount++;
        }
        
        string[] memory symbols = new string[](activeCount);
        uint256[] memory allocations = new uint256[](activeCount);
        
        uint256 index = 0;
        for (uint256 i = 0; i < activeAssetSymbols.length; ++i) {
            bytes32 symbolHash = activeAssetSymbols[i];
            if (assets[symbolHash].isActive) {
                symbols[index] = assets[symbolHash].symbol;
                uint256 assetValue = getAssetValue(symbolHash);
                allocations[index] = (assetValue * 10000) / totalAssets;
                index++;
            }
        }
        
        return (symbols, allocations);
    }
    
    // --- View Functions ---

    /**
     * @notice Get current share price in USD
     * @return Current price per share (scaled by 1e8)
     */
    function getSharePrice() public view returns (uint256) {
        if (totalSupply() == 0) return 1e8; // Initial price: $1
        uint256 totalAssets = calculateTotalAssetValue() + getStablecoinValue();
        if (totalAssets == 0) return 0;
        return (totalAssets * 1e8) / totalSupply();
    }

    /**
     * @notice Get user's total value in the pool
     * @param user Address of the user
     * @return Total USD value of user's shares
     */
    function getUserValue(address user) external view returns (uint256) {
        uint256 userShares = balanceOf(user);
        if (totalSupply() == 0) return 0;
        uint256 totalAssets = calculateTotalAssetValue() + getStablecoinValue();
        return (userShares * totalAssets) / totalSupply();
    }

    /**
     * @notice Get current TVL (Total Value Locked)
     * @return TVL in USD (scaled by 1e8)
     */
    function getTVL() external view returns (uint256) {
        return calculateTotalAssetValue() + getStablecoinValue();
    }

    /**
     * @notice Get asset balance
     * @param symbol Asset symbol
     * @return Balance of asset in vault
     */
    function getAssetBalance(string memory symbol) external view returns (uint256) {
        bytes32 symbolHash = keccak256(abi.encodePacked(symbol));
        return assets[symbolHash].balance;
    }

    /**
     * @notice Get total number of investments made
     */
    function getInvestmentCount() external view returns (uint256) {
        return investments.length;
    }

    /**
     * @notice Get user's investment history
     * @param user Address of the user
     * @return Investment indices for the user
     */
    function getUserInvestments(address user) external view returns (uint256[] memory) {
        return userInvestments[user];
    }

    // --- Admin Configuration ---
    
    /**
     * @notice Update performance fee
     * @param newFee New fee in basis points
     */
    function setPerformanceFee(uint256 newFee) external onlyRole(MANAGER_ROLE) {
        require(newFee <= 1000, "Fee cannot exceed 10%");
        performanceFee = newFee;
        emit PerformanceFeeUpdated(newFee);
    }

    /**
     * @notice Update minimum investment amount
     * @param newMinimum New minimum in USD (scaled by 1e8)
     */
    function setMinimumInvestment(uint256 newMinimum) external onlyRole(MANAGER_ROLE) {
        minimumInvestment = newMinimum;
        emit MinimumInvestmentUpdated(newMinimum);
    }

    /**
     * @notice Propose a new oracle, router or stablecoin. It takes effect no sooner than CONFIG_DELAY from
     *         now, in public, so depositors can exit in kind before it applies.
     */
    function proposeConfig(ConfigKind kind, address value) external onlyRole(DEFAULT_ADMIN_ROLE) {
        require(value != address(0), "Invalid address");
        uint256 when_ = block.timestamp + CONFIG_DELAY;
        pendingConfig[kind] = PendingConfig(value, when_);
        emit ConfigProposed(kind, value, when_);
    }

    function executeConfig(ConfigKind kind) external onlyRole(DEFAULT_ADMIN_ROLE) {
        PendingConfig memory p = pendingConfig[kind];
        require(p.value != address(0), "Nothing proposed");
        require(block.timestamp >= p.executableAfter, "Delay not over");
        delete pendingConfig[kind];
        if (kind == ConfigKind.ORACLE) {
            priceOracle = p.value;
            emit OracleUpdated(p.value);
        } else if (kind == ConfigKind.ROUTER) {
            uniswapRouter = p.value;
            emit RouterUpdated(p.value);
        } else {
            stablecoin = p.value;
            emit StablecoinUpdated(p.value);
        }
    }

    function cancelConfig(ConfigKind kind) external onlyRole(DEFAULT_ADMIN_ROLE) {
        delete pendingConfig[kind];
        emit ConfigCancelled(kind);
    }

    /**
     * @notice Pause new investments. Exits are never paused: withdraw and exitInKind stay open.
     */
    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    /**
     * @notice Unpause investments and withdrawals
     */
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    // =========================================================================
    // NON-CUSTODIAL EXIT
    // =========================================================================

    /**
     * @notice Leave with your share of everything the vault actually holds: the stablecoin and each
     *         registered asset, in kind. It uses no oracle and no router, it ignores pause, and one
     *         broken token cannot block it, so it works whatever the admin or manager do.
     * @dev    No performance or protocol fee is taken on this path.
     */
    function exitInKind(uint256 shares) external nonReentrant {
        require(shares > 0, "Zero shares");
        require(balanceOf(msg.sender) >= shares, "Insufficient shares");
        if (withdrawalLockupPeriod > 0) {
            // Shares received by transfer have no deposit record and no lockup.
            require(block.timestamp >= lastDepositTime[msg.sender] + withdrawalLockupPeriod, "Withdrawal locked");
        }

        uint256 supply = totalSupply();
        uint256 bookValueRedeemed = (shares * totalValueLocked) / supply;
        _burn(msg.sender, shares);
        totalValueLocked -= bookValueRedeemed;

        _payShare(stablecoin, shares, supply);
        for (uint256 i = 0; i < activeAssetSymbols.length; ++i) {
            bytes32 h = activeAssetSymbols[i];
            address token = assets[h].tokenAddress;
            if (token == stablecoin) continue; // already paid above
            _payShare(token, shares, supply);
            try IERC20(token).balanceOf(address(this)) returns (uint256 left) {
                assets[h].balance = left;
            } catch {}
        }

        emit ExitInKind(msg.sender, shares);
    }

    /// @dev A token that reverts or returns nothing is skipped, so it cannot lock everyone else in.
    function _payShare(address token, uint256 shares, uint256 supply) internal {
        if (token == address(0)) return;
        try IERC20(token).balanceOf(address(this)) returns (uint256 bal) {
            uint256 amount = Math.mulDiv(bal, shares, supply);
            if (amount > 0) {
                try IERC20(token).transfer(msg.sender, amount) returns (bool) {} catch {}
            }
        } catch {}
    }

    // =========================================================================
    // SWAP BOUNDS
    // =========================================================================

    /// @dev Swaps may only touch registered, active assets.
    function _requireActiveAsset(address token) internal view {
        for (uint256 i = 0; i < activeAssetSymbols.length; ++i) {
            Asset storage a = assets[activeAssetSymbols[i]];
            if (a.tokenAddress == token && a.isActive) return;
        }
        revert("Asset not active");
    }

    /// @dev At most MAX_DAILY_TURNOVER_BPS of NAV can be swapped in a rolling day, so a manager cannot grind
    ///      value away by swapping the same funds back and forth at the allowed slippage.
    function _spendTurnover(uint256 usd) internal {
        if (block.timestamp >= turnoverWindowStart + 1 days) {
            turnoverWindowStart = block.timestamp;
            turnoverUsed = 0;
        }
        turnoverUsed += usd;
        uint256 nav = calculateTotalAssetValue() + getStablecoinValue();
        require(turnoverUsed <= (nav * MAX_DAILY_TURNOVER_BPS) / 10000, "Daily swap limit");
    }
}
