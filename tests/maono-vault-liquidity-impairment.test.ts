import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.create();

async function deployPhase2BStack() {
  const [deployer, curator, guardian, owner1, owner2, depositor1, depositor2, attacker, treasury] =
    await ethers.getSigners();
  const net = await ethers.provider.getNetwork();
  const chainId = net.chainId;

  const Mtaa = await ethers.getContractFactory("MTAAToken");
  const mtaa = await Mtaa.deploy(deployer.address, deployer.address, deployer.address, deployer.address);
  await mtaa.waitForDeployment();

  const Asset = await ethers.getContractFactory("NonStandardDecimalsTestToken");
  const cusd = await Asset.deploy(deployer.address, 18);
  await cusd.waitForDeployment();
  await cusd.transfer(depositor1.address, ethers.parseUnits("10000", 18));
  await cusd.transfer(depositor2.address, ethers.parseUnits("10000", 18));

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

  const Registry = await ethers.getContractFactory("MaonoStrategyRegistry");
  const registry = await Registry.deploy(deployer.address, curator.address, guardian.address);
  await registry.waitForDeployment();

  const Manager = await ethers.getContractFactory("StrategyAllocationManager");
  const manager = await Manager.deploy(deployer.address, await registry.getAddress());
  await manager.waitForDeployment();
  await registry.connect(deployer).setAllocationManager(await manager.getAddress(), true);
  await manager.connect(deployer).setVaultFactory(await factory.getAddress());
  await manager.connect(deployer).grantRole(await manager.GUARDIAN_ROLE(), guardian.address);

  await (await factory.connect(owner1).deployVault(await cusd.getAddress(), "P2B Vault 1", "p2b1", 3)).wait();
  await (await factory.connect(owner2).deployVault(await cusd.getAddress(), "P2B Vault 2", "p2b2", 3)).wait();
  const vault1 = await ethers.getContractAt("MaonoVault", (await factory.getUserVaults(owner1.address))[0]);
  const vault2 = await ethers.getContractAt("MaonoVault", (await factory.getUserVaults(owner2.address))[0]);

  await manager.connect(deployer).initializeVault(await vault1.getAddress(), await cusd.getAddress(), 1000, owner1.address);
  await manager.connect(deployer).initializeVault(await vault2.getAddress(), await cusd.getAddress(), 1000, owner2.address);
  await factory.connect(deployer).setVaultStrategyManager(await vault1.getAddress(), await manager.getAddress());
  await factory.connect(deployer).setVaultStrategyManager(await vault2.getAddress(), await manager.getAddress());

  return {
    deployer,
    curator,
    guardian,
    owner1,
    owner2,
    depositor1,
    depositor2,
    attacker,
    chainId,
    cusd,
    factory,
    registry,
    manager,
    vault1,
    vault2,
  };
}

describe("MaonoVault Phase 2B — Liquidity Orchestration & Impairment Recovery", function () {
  it("sources shortfall liquidity across multiple strategies respecting withdrawableLiquidity without burning excess shares", async function () {
    const { curator, owner1, depositor1, chainId, cusd, registry, manager, vault1 } = await deployPhase2BStack();

    const sid1 = ethers.keccak256(ethers.toUtf8Bytes("LIQ_1"));
    const sid2 = ethers.keccak256(ethers.toUtf8Bytes("LIQ_2"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));
    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const a1 = await Adapter.deploy(await cusd.getAddress(), chainId, sid1, pid, "1.0.0");
    const a2 = await Adapter.deploy(await cusd.getAddress(), chainId, sid2, pid, "1.0.0");
    await a1.waitForDeployment();
    await a2.waitForDeployment();

    await registry.connect(curator).registerStrategy(sid1, await a1.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await registry.connect(curator).registerStrategy(sid2, await a2.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await manager.connect(owner1).setTargetAllocations(await vault1.getAddress(), [sid1, sid2], [4500, 4500]);

    await cusd.connect(depositor1).approve(await vault1.getAddress(), ethers.parseUnits("1000", 18));
    await vault1.connect(depositor1).deposit(ethers.parseUnits("1000", 18), depositor1.address);

    await vault1.connect(owner1).approveStrategyManager(ethers.parseUnits("800", 18));
    await manager.connect(owner1).allocateToStrategy(await vault1.getAddress(), sid1, ethers.parseUnits("400", 18));
    await manager.connect(owner1).allocateToStrategy(await vault1.getAddress(), sid2, ethers.parseUnits("400", 18));

    // Set a1 partially liquid (posVal=400, withdrawableLiquidity=150); a2 fully liquid (400)
    // Total immediatelyWithdrawable = 200 idle + 150 + 400 = 750
    await a1.setValuation(ethers.parseUnits("400", 18), ethers.parseUnits("150", 18), true);
    expect(await vault1.maxWithdraw(depositor1.address)).to.equal(ethers.parseUnits("750", 18));

    // Requesting 800 (> 750) reverts without burning shares
    const sharesBefore = await vault1.balanceOf(depositor1.address);
    await expect(
      vault1.connect(depositor1).withdraw(ethers.parseUnits("800", 18), depositor1.address, depositor1.address),
    ).to.be.revertedWithCustomError(vault1, "InsufficientLiquidityForWithdrawal");
    expect(await vault1.balanceOf(depositor1.address)).to.equal(sharesBefore);

    // Requesting 500 (> 200 idle) pulls 150 from a1 + 150 from a2 and transfers exact 500 to depositor1
    const balBefore = await cusd.balanceOf(depositor1.address);
    await vault1.connect(depositor1).withdraw(ethers.parseUnits("500", 18), depositor1.address, depositor1.address);
    expect((await cusd.balanceOf(depositor1.address)) - balBefore).to.equal(ethers.parseUnits("500", 18));

    // Remaining maxWithdraw = 0 idle + 0 (a1) + 250 (a2) = 250
    expect(await vault1.maxWithdraw(depositor1.address)).to.equal(ethers.parseUnits("250", 18));
    expect(await vault1.totalAssets()).to.equal(ethers.parseUnits("500", 18));
  });

  it("requires explicit verification to clear impairment and keeps healthy strategies recoverable", async function () {
    const { curator, guardian, owner1, depositor1, chainId, cusd, registry, manager, vault1 } =
      await deployPhase2BStack();

    const sidA = ethers.keccak256(ethers.toUtf8Bytes("EXP_A"));
    const sidB = ethers.keccak256(ethers.toUtf8Bytes("EXP_B"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));
    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const aA = await Adapter.deploy(await cusd.getAddress(), chainId, sidA, pid, "1.0.0");
    const aB = await Adapter.deploy(await cusd.getAddress(), chainId, sidB, pid, "1.0.0");
    await aA.waitForDeployment();
    await aB.waitForDeployment();

    await registry.connect(curator).registerStrategy(sidA, await aA.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await registry.connect(curator).registerStrategy(sidB, await aB.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await manager.connect(owner1).setTargetAllocations(await vault1.getAddress(), [sidA, sidB], [4500, 4500]);

    await cusd.connect(depositor1).approve(await vault1.getAddress(), ethers.parseUnits("1000", 18));
    await vault1.connect(depositor1).deposit(ethers.parseUnits("1000", 18), depositor1.address);
    await vault1.connect(owner1).approveStrategyManager(ethers.parseUnits("800", 18));
    await manager.connect(owner1).allocateToStrategy(await vault1.getAddress(), sidA, ethers.parseUnits("400", 18));
    await manager.connect(owner1).allocateToStrategy(await vault1.getAddress(), sidB, ethers.parseUnits("400", 18));

    // Guardian explicitly flags sidA impaired
    await manager.connect(guardian).flagStrategyImpairment(
      await vault1.getAddress(),
      sidA,
      ethers.encodeBytes32String("MANUAL_DISCREPANCY"),
    );

    // Even though aA reports fresh valuation, impairment stays active until explicitly verified & cleared
    expect((await vault1.getStrategyImpairmentStatus()).impaired).to.equal(true);
    expect(await vault1.maxDeposit(depositor1.address)).to.equal(0n);
    expect(await vault1.maxRedeem(depositor1.address)).to.equal(0n);

    // Unrelated healthy strategy sidB can still be withdrawn by allocator/guardian to protect capital
    await manager.connect(owner1).withdrawFromStrategy(await vault1.getAddress(), sidB, ethers.parseUnits("400", 18));
    expect((await manager.getStrategyAllocation(await vault1.getAddress(), sidB)).deployedPrincipal).to.equal(0n);

    // If aA valuation is stale, verifyAndClearStrategyImpairment reverts
    await aA.setValuation(ethers.parseUnits("400", 18), ethers.parseUnits("400", 18), false);
    await expect(
      manager.connect(guardian).verifyAndClearStrategyImpairment(await vault1.getAddress(), sidA),
    ).to.be.revertedWithCustomError(manager, "StrategyStillImpaired");

    // Once valuation is fresh again, explicit verification clears impairment (and is idempotent)
    await aA.setValuation(ethers.parseUnits("400", 18), ethers.parseUnits("400", 18), true);
    await manager.connect(guardian).verifyAndClearStrategyImpairment(await vault1.getAddress(), sidA);
    await manager.connect(guardian).verifyAndClearStrategyImpairment(await vault1.getAddress(), sidA);
    expect((await vault1.getStrategyImpairmentStatus()).impaired).to.equal(false);

    // Full redeem now succeeds via liquidity sourcing from sidA
    const shares = await vault1.balanceOf(depositor1.address);
    await vault1.connect(depositor1).redeem(shares, depositor1.address, depositor1.address);
    expect(await vault1.totalAssets()).to.equal(0n);
  });

  it("handles failing strategy during liquidity sourcing, partial/idempotent emergency recovery, and cross-vault isolation", async function () {
    const { curator, guardian, owner1, owner2, depositor1, depositor2, attacker, chainId, cusd, registry, manager, vault1, vault2 } =
      await deployPhase2BStack();

    const sidFail = ethers.keccak256(ethers.toUtf8Bytes("FAIL_SRC"));
    const sidOk = ethers.keccak256(ethers.toUtf8Bytes("OK_SRC"));
    const sidOk2 = ethers.keccak256(ethers.toUtf8Bytes("OK_SRC_2"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));
    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const aFail = await Adapter.deploy(await cusd.getAddress(), chainId, sidFail, pid, "1.0.0");
    const aOk = await Adapter.deploy(await cusd.getAddress(), chainId, sidOk, pid, "1.0.0");
    const aOk2 = await Adapter.deploy(await cusd.getAddress(), chainId, sidOk2, pid, "1.0.0");
    await aFail.waitForDeployment();
    await aOk.waitForDeployment();
    await aOk2.waitForDeployment();

    await registry.connect(curator).registerStrategy(sidFail, await aFail.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await registry.connect(curator).registerStrategy(sidOk, await aOk.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await registry.connect(curator).registerStrategy(sidOk2, await aOk2.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);

    await manager.connect(owner1).setTargetAllocations(await vault1.getAddress(), [sidFail, sidOk], [4500, 4500]);
    await manager.connect(owner2).setTargetAllocations(await vault2.getAddress(), [sidOk2], [4500]);

    await cusd.connect(depositor1).approve(await vault1.getAddress(), ethers.parseUnits("1000", 18));
    await vault1.connect(depositor1).deposit(ethers.parseUnits("1000", 18), depositor1.address);
    await cusd.connect(depositor2).approve(await vault2.getAddress(), ethers.parseUnits("1000", 18));
    await vault2.connect(depositor2).deposit(ethers.parseUnits("1000", 18), depositor2.address);

    await vault1.connect(owner1).approveStrategyManager(ethers.parseUnits("800", 18));
    await manager.connect(owner1).allocateToStrategy(await vault1.getAddress(), sidFail, ethers.parseUnits("400", 18));
    await manager.connect(owner1).allocateToStrategy(await vault1.getAddress(), sidOk, ethers.parseUnits("400", 18));

    await vault2.connect(owner2).approveStrategyManager(ethers.parseUnits("400", 18));
    await manager.connect(owner2).allocateToStrategy(await vault2.getAddress(), sidOk2, ethers.parseUnits("400", 18));

    // Random caller cannot invoke sourceLiquidityForVault on behalf of vault2
    await expect(
      manager.connect(attacker).sourceLiquidityForVault(ethers.parseUnits("100", 18)),
    ).to.be.revertedWithCustomError(manager, "VaultNotInitialized");

    // aFail reverts on withdraw -> vault1.withdraw reverts (preserving share price safety when impairment hits mid-tx),
    // while guardian flags sidFail impaired and allocator can still pull sidOk and recover sidFail; vault2 stays unaffected
    await aFail.setRevertFlags(false, true);
    await expect(
      vault1.connect(depositor1).withdraw(ethers.parseUnits("300", 18), depositor1.address, depositor1.address),
    ).to.be.revert(ethers);

    await manager.connect(guardian).flagStrategyImpairment(await vault1.getAddress(), sidFail, ethers.encodeBytes32String("WITHDRAW_REVERT"));
    await manager.connect(owner1).withdrawFromStrategy(await vault1.getAddress(), sidOk, ethers.parseUnits("100", 18));
    expect((await manager.getStrategyAllocation(await vault1.getAddress(), sidOk)).deployedPrincipal).to.equal(
      ethers.parseUnits("300", 18),
    );
    expect(await manager.strategyImpaired(await vault1.getAddress(), sidFail)).to.equal(true);
    expect((await vault2.getStrategyImpairmentStatus()).impaired).to.equal(false);

    // Partial emergency recovery on sidFail (only 250 of 400 liquid -> 150 realized loss) + idempotent repeat call
    await aFail.setValuation(ethers.parseUnits("400", 18), ethers.parseUnits("250", 18), true);
    await manager.connect(guardian).emergencyRecoverFromStrategy(await vault1.getAddress(), sidFail);
    await manager.connect(guardian).emergencyRecoverFromStrategy(await vault1.getAddress(), sidFail);

    const snap1 = await manager.getVaultAccounting(await vault1.getAddress());
    expect(snap1.realizedLoss).to.equal(ethers.parseUnits("150", 18));
    expect((await vault1.getStrategyImpairmentStatus()).impaired).to.equal(false);
  });
});
