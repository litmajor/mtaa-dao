import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.create();

async function increaseTime(seconds: number) {
  await ethers.provider.send("evm_increaseTime", [seconds]);
  await ethers.provider.send("evm_mine", []);
}

async function deployMaonoStack() {
  const [deployer, user1, attacker, treasury] = await ethers.getSigners();

  const Mtaa = await ethers.getContractFactory("MTAAToken");
  const mtaa = await Mtaa.deploy(deployer.address, deployer.address, deployer.address, deployer.address);
  await mtaa.waitForDeployment();

  const Asset = await ethers.getContractFactory("NonStandardDecimalsTestToken");
  const cusd = await Asset.deploy(deployer.address, 18);
  await cusd.waitForDeployment();
  const unsupported = await Asset.deploy(deployer.address, 18);
  await unsupported.waitForDeployment();

  await cusd.transfer(user1.address, ethers.parseUnits("10000", 18));
  await mtaa.transfer(user1.address, ethers.parseUnits("1000", 18));

  const Oracle = await ethers.getContractFactory("TestPriceOracle");
  const oracle = await Oracle.deploy();
  await oracle.waitForDeployment();

  const Gateway = await ethers.getContractFactory("TestSpawnGateway");
  const gateway = await Gateway.deploy();
  await gateway.waitForDeployment();

  const Maono = await ethers.getContractFactory("MaonoVault");
  const impl = await Maono.deploy();
  await impl.waitForDeployment();

  const Factory = await ethers.getContractFactory("MaonoVaultFactory");
  const factory = await Factory.deploy(
    await impl.getAddress(),
    treasury.address,
    await mtaa.getAddress(),
    await oracle.getAddress(),
    [await cusd.getAddress()],
  );
  await factory.waitForDeployment();
  await (await factory.setSpawnGateway(await gateway.getAddress())).wait();

  return { deployer, user1, attacker, treasury, mtaa, cusd, unsupported, oracle, gateway, impl, factory };
}

describe("MaonoVault & MaonoVaultFactory (Step 5 ERC-4626)", function () {
  it("blocks direct impl init, unsupported assets, and deploys legitimate ERC-4626 clones", async function () {
    const { impl, factory, user1, cusd, unsupported, treasury, mtaa, oracle } = await deployMaonoStack();

    await expect(
      impl.initialize(
        await cusd.getAddress(),
        "Bad",
        "BAD",
        user1.address,
        3,
        treasury.address,
        await mtaa.getAddress(),
        await oracle.getAddress(),
      ),
    ).to.be.revert(ethers);

    await expect(
      factory.connect(user1).deployVault(await unsupported.getAddress(), "No", "NO", 3),
    ).to.be.revertedWithCustomError(factory, "UnsupportedAsset");

    await (
      await factory.connect(user1).deployVault(await cusd.getAddress(), "Alpha Yield", "mvUSD", 3)
    ).wait();

    const userVaults = await factory.getUserVaults(user1.address);
    expect(userVaults.length).to.equal(1);
    expect(await factory.isLegitimateVault(userVaults[0])).to.equal(true);

    const vault = await ethers.getContractAt("MaonoVault", userVaults[0]);
    expect(await vault.owner()).to.equal(user1.address);
    expect(await vault.platformAdmin()).to.equal(await factory.getAddress());
    expect(await vault.asset()).to.equal(await cusd.getAddress());
  });

  it("handles ERC-4626 deposit, share minting, previewDeposit/previewRedeem, and redemption", async function () {
    const { factory, user1, cusd } = await deployMaonoStack();
    await (
      await factory.connect(user1).deployVault(await cusd.getAddress(), "Yield Vault", "mvUSD", 3)
    ).wait();
    const vault = await ethers.getContractAt(
      "MaonoVault",
      (await factory.getUserVaults(user1.address))[0],
    );

    const depositAmt = ethers.parseUnits("200", 18);
    const expectedShares = await vault.previewDeposit(depositAmt);
    expect(expectedShares).to.be.gt(0n);

    await cusd.connect(user1).approve(await vault.getAddress(), depositAmt);
    await vault.connect(user1).deposit(depositAmt, user1.address);

    const actualShares = await vault.balanceOf(user1.address);
    expect(actualShares).to.equal(expectedShares);
    expect(await vault.totalAssets()).to.equal(depositAmt);

    // Redeem half the shares
    const halfShares = actualShares / 2n;
    const expectedAssets = await vault.previewRedeem(halfShares);
    await vault.connect(user1).redeem(halfShares, user1.address, user1.address);
    expect(await vault.balanceOf(user1.address)).to.equal(actualShares - halfShares);
    expect(await vault.totalAssets()).to.equal(depositAmt - expectedAssets);
  });

  it("enforces pause, EXIT_GRACE_PERIOD, unauthorized access, and upkeep collection", async function () {
    const { factory, user1, attacker, cusd, mtaa } = await deployMaonoStack();
    await (
      await factory.connect(user1).deployVault(await cusd.getAddress(), "Guard Vault", "mvUSD", 3)
    ).wait();
    const vault = await ethers.getContractAt(
      "MaonoVault",
      (await factory.getUserVaults(user1.address))[0],
    );

    const dep = ethers.parseUnits("100", 18);
    await cusd.connect(user1).approve(await vault.getAddress(), dep);
    await vault.connect(user1).deposit(dep, user1.address);

    // Unauthorized caller cannot pause or collect upkeep
    await expect(vault.connect(attacker).pause()).to.be.revert(ethers);
    await expect(vault.connect(attacker).collectMonthlyUpkeep()).to.be.revert(ethers);

    // Owner pauses -> maxDeposit == 0 and maxRedeem == 0 during EXIT_GRACE_PERIOD (90 days)
    await vault.connect(user1).pause();
    expect(await vault.maxDeposit(user1.address)).to.equal(0n);
    expect(await vault.maxRedeem(user1.address)).to.equal(0n);
    expect(await vault.exitsOpen()).to.equal(false);

    const shares = await vault.balanceOf(user1.address);
    await expect(
      vault.connect(user1).redeem(shares, user1.address, user1.address),
    ).to.be.revert(ethers);

    // After EXIT_GRACE_PERIOD (90 days), exitsOpen() becomes true so funds cannot be trapped
    await increaseTime(90 * 86400 + 1);
    expect(await vault.exitsOpen()).to.equal(true);
    expect(await vault.maxRedeem(user1.address)).to.equal(shares);
    await vault.connect(user1).redeem(shares, user1.address, user1.address);
    expect(await vault.balanceOf(user1.address)).to.equal(0n);

    // Unpause and collect monthly upkeep (90 days elapsed >= 30 days)
    await vault.connect(user1).unpause();
    const upkeepCost = await vault.getMonthlyUpkeepCost();
    await mtaa.connect(user1).approve(await vault.getAddress(), upkeepCost);
    await vault.connect(user1).collectMonthlyUpkeep();
    const metrics = await vault.getVaultMetrics();
    expect(metrics.totalUpkeepPaid).to.equal(upkeepCost);
  });

  it("rejects fee-on-transfer tokens (AssetTransferMismatch) and zero-share deposits (ZeroShares)", async function () {
    const { factory, deployer, user1, cusd } = await deployMaonoStack();

    const FeeToken = await ethers.getContractFactory("FeeOnTransferTestToken");
    const feeToken = await FeeToken.deploy(deployer.address);
    await feeToken.waitForDeployment();
    await feeToken.transfer(user1.address, ethers.parseUnits("1000", 18));
    await factory.addSupportedAsset(await feeToken.getAddress(), "FEE");

    await (
      await factory.connect(user1).deployVault(await feeToken.getAddress(), "Fee Vault", "fvUSD", 3)
    ).wait();
    const userVaults = await factory.getUserVaults(user1.address);
    const feeVault = await ethers.getContractAt("MaonoVault", userVaults[0]);

    const amt = ethers.parseUnits("100", 18);
    await feeToken.connect(user1).approve(await feeVault.getAddress(), amt);
    await expect(
      feeVault.connect(user1).deposit(amt, user1.address),
    ).to.be.revertedWithCustomError(feeVault, "AssetTransferMismatch");

    // Standard token zero-asset deposit -> ZeroShares
    await (
      await factory.connect(user1).deployVault(await cusd.getAddress(), "Zero Vault", "zvUSD", 3)
    ).wait();
    const cusdVault = await ethers.getContractAt("MaonoVault", (await factory.getUserVaults(user1.address))[1]);
    await expect(
      cusdVault.connect(user1).deposit(0n, user1.address),
    ).to.be.revertedWithCustomError(cusdVault, "ZeroShares");
  });

  it("enforces 30-day MTAA stake discount, burn/treasury upkeep split, and hibernation/reactivation", async function () {
    const { factory, user1, treasury, mtaa, cusd } = await deployMaonoStack();
    // VaultType 3 (DAO_TREASURY): 30% burn / 70% treasury
    await (
      await factory.connect(user1).deployVault(await cusd.getAddress(), "Upkeep Vault", "uvUSD", 3)
    ).wait();
    const vault = await ethers.getContractAt("MaonoVault", (await factory.getUserVaults(user1.address))[0]);

    // Stake 100 MTAA -> discount is 0% before 30 days
    const stakeAmt = ethers.parseUnits("100", 18);
    await mtaa.connect(user1).approve(await vault.getAddress(), stakeAmt);
    await vault.connect(user1).stakeMtaaForDiscount(stakeAmt);
    expect(await vault.eligibleStakedMtaa()).to.equal(0n);
    expect(await vault.getUpkeepDiscountPct()).to.equal(0n);

    // Advance 30 days -> sqrt(100) * 2.5 = 25% discount
    await increaseTime(30 * 86400 + 1);
    expect(await vault.eligibleStakedMtaa()).to.equal(stakeAmt);
    expect(await vault.getUpkeepDiscountPct()).to.equal(25n);

    const baseCost = await vault.UPKEEP_COSTS_MONTHLY(3);
    const discountedCost = (baseCost * 75n) / 100n;

    // Collect upkeep and verify 30% burn / 70% treasury split
    const treasuryBefore = await mtaa.balanceOf(treasury.address);
    await mtaa.connect(user1).approve(await vault.getAddress(), discountedCost);
    await vault.connect(user1).collectMonthlyUpkeep();
    const treasuryAfter = await mtaa.balanceOf(treasury.address);
    const expectedBurn = (discountedCost * 3000n) / 10000n;
    const expectedTreasury = discountedCost - expectedBurn;
    expect(treasuryAfter - treasuryBefore).to.equal(expectedTreasury);

    const metrics = await vault.getVaultMetrics();
    expect(metrics.totalBurned).to.equal(expectedBurn);
    expect(metrics.totalToTreasury).to.equal(expectedTreasury);

    // Unstake half (50 MTAA): stake remains eligible without resetting clock
    await vault.connect(user1).unstakeMtaa(ethers.parseUnits("50", 18));
    expect(await vault.eligibleStakedMtaa()).to.equal(ethers.parseUnits("50", 18));

    // Advance 30 days and drain user1 MTAA balance -> triggers HIBERNATING (status 1)
    const remainingUserMtaa = await mtaa.balanceOf(user1.address);
    if (remainingUserMtaa > 0n) {
      await mtaa.connect(user1).transfer(treasury.address, remainingUserMtaa);
    }
    await increaseTime(30 * 86400 + 1);
    await vault.connect(user1).collectMonthlyUpkeep();
    expect(await vault.getVaultStatus()).to.equal(1n);

    // Fund user1 and reactivate from hibernation (1.5x monthly base upkeep per hibernated month)
    const reactivateCost = (baseCost * 150n) / 100n;
    await mtaa.connect(treasury).transfer(user1.address, reactivateCost);
    await mtaa.connect(user1).approve(await vault.getAddress(), reactivateCost);
    await vault.connect(user1).reactivateFromHibernation();
    expect(await vault.getVaultStatus()).to.equal(0n);
  });

  it("enforces factory asset removal, per-user vault limit, and platform-only setters", async function () {
    const { factory, user1, attacker, cusd } = await deployMaonoStack();

    // Non-owner cannot call factory admin functions
    await expect(factory.connect(attacker).removeSupportedAsset(await cusd.getAddress())).to.be.revert(ethers);

    // Deploy MAX_VAULTS_PER_USER (20) vaults, 21st reverts
    const maxVaults = Number(await factory.MAX_VAULTS_PER_USER());
    for (let i = 0; i < maxVaults; i++) {
      await (await factory.connect(user1).deployVault(await cusd.getAddress(), `V${i}`, `V${i}`, 3)).wait();
    }
    await expect(
      factory.connect(user1).deployVault(await cusd.getAddress(), "Overflow", "OVF", 3),
    ).to.be.revertedWithCustomError(factory, "MaxVaultsPerUserExceeded");

    const vaultAddr = (await factory.getUserVaults(user1.address))[0];
    await expect(
      factory.connect(attacker).setVaultUpkeepCost(vaultAddr, 0, ethers.parseUnits("10", 18)),
    ).to.be.revert(ethers);

    // Unauthorized direct platform setters on vault revert
    const vault = await ethers.getContractAt("MaonoVault", vaultAddr);
    await expect(vault.connect(attacker).setPriceOracle(attacker.address)).to.be.revert(ethers);
    await expect(vault.connect(attacker).setDaoTreasury(attacker.address)).to.be.revert(ethers);
    await expect(vault.connect(attacker).setUpkeepCostAt(0, 1n)).to.be.revert(ethers);

    // Removing supported asset blocks new deployments
    await factory.removeSupportedAsset(await cusd.getAddress());
    await expect(
      factory.connect(attacker).deployVault(await cusd.getAddress(), "Blocked", "BLK", 3),
    ).to.be.revertedWithCustomError(factory, "UnsupportedAsset");
  });
});
