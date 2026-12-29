import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.create();

async function increaseTime(seconds: number) {
  await ethers.provider.send("evm_increaseTime", [seconds]);
  await ethers.provider.send("evm_mine", []);
}

async function deployPhase2AStack() {
  const [deployer, curator, guardian, vaultOwner1, vaultOwner2, depositor1, depositor2, attacker, treasury] =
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

  // Deploy two legitimate MaonoVault clones
  await (await factory.connect(vaultOwner1).deployVault(await cusd.getAddress(), "Vault A", "mvA", 3)).wait();
  await (await factory.connect(vaultOwner2).deployVault(await cusd.getAddress(), "Vault B", "mvB", 3)).wait();
  const vaultAAddr = (await factory.getUserVaults(vaultOwner1.address))[0];
  const vaultBAddr = (await factory.getUserVaults(vaultOwner2.address))[0];
  const vaultA = await ethers.getContractAt("MaonoVault", vaultAAddr);
  const vaultB = await ethers.getContractAt("MaonoVault", vaultBAddr);

  return {
    deployer,
    curator,
    guardian,
    vaultOwner1,
    vaultOwner2,
    depositor1,
    depositor2,
    attacker,
    treasury,
    chainId,
    cusd,
    mtaa,
    factory,
    registry,
    manager,
    vaultA,
    vaultB,
  };
}

describe("MaonoVault Phase 2A — StrategyAllocationManager Integration", function () {
  it("enforces legitimate-vault & platform authorization and bounded approvals", async function () {
    const { deployer, vaultOwner1, depositor1, attacker, cusd, factory, manager, vaultA } =
      await deployPhase2AStack();

    // Rogue (non-factory) vault holder cannot be initialized on manager when vaultFactory is set
    const VaultHolder = await ethers.getContractFactory("MockVaultHolder");
    const rogue = await VaultHolder.deploy(await cusd.getAddress(), attacker.address);
    await rogue.waitForDeployment();
    await expect(
      manager.connect(deployer).initializeVault(await rogue.getAddress(), await cusd.getAddress(), 1000, attacker.address),
    ).to.be.revertedWithCustomError(manager, "VaultNotRegisteredInFactory");

    // Unauthorized caller cannot setStrategyAllocationManager on vaultA
    await manager.connect(deployer).initializeVault(await vaultA.getAddress(), await cusd.getAddress(), 1000, vaultOwner1.address);
    await expect(
      vaultA.connect(vaultOwner1).setStrategyAllocationManager(await manager.getAddress()),
    ).to.be.revertedWithCustomError(vaultA, "NotPlatformAdmin");

    // Platform (factory owner) connects manager
    await factory.connect(deployer).setVaultStrategyManager(await vaultA.getAddress(), await manager.getAddress());
    expect(await vaultA.strategyAllocationManager()).to.equal(await manager.getAddress());

    // Idle-only vault works identically
    const dep = ethers.parseUnits("500", 18);
    await cusd.connect(depositor1).approve(await vaultA.getAddress(), dep);
    await vaultA.connect(depositor1).deposit(dep, depositor1.address);
    expect(await vaultA.totalAssets()).to.equal(dep);
    expect(await vaultA.maxWithdraw(depositor1.address)).to.equal(dep);

    // Owner grants bounded approval and can revoke it
    await vaultA.connect(vaultOwner1).approveStrategyManager(ethers.parseUnits("200", 18));
    expect(await cusd.allowance(await vaultA.getAddress(), await manager.getAddress())).to.equal(
      ethers.parseUnits("200", 18),
    );
    await vaultA.connect(vaultOwner1).revokeStrategyManagerApproval();
    expect(await cusd.allowance(await vaultA.getAddress(), await manager.getAddress())).to.equal(0n);
  });

  it("accounts for multi-strategy NAV without double counting and reflects profit/loss in ERC-4626 share pricing", async function () {
    const { deployer, curator, vaultOwner1, depositor1, depositor2, chainId, cusd, factory, registry, manager, vaultA } =
      await deployPhase2AStack();

    const sid1 = ethers.keccak256(ethers.toUtf8Bytes("P2A_S1"));
    const sid2 = ethers.keccak256(ethers.toUtf8Bytes("P2A_S2"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));
    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const a1 = await Adapter.deploy(await cusd.getAddress(), chainId, sid1, pid, "1.0.0");
    const a2 = await Adapter.deploy(await cusd.getAddress(), chainId, sid2, pid, "1.0.0");
    await a1.waitForDeployment();
    await a2.waitForDeployment();

    await registry.connect(curator).registerStrategy(sid1, await a1.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await registry.connect(curator).registerStrategy(sid2, await a2.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);

    await manager.connect(deployer).initializeVault(await vaultA.getAddress(), await cusd.getAddress(), 1000, vaultOwner1.address);
    await factory.connect(deployer).setVaultStrategyManager(await vaultA.getAddress(), await manager.getAddress());
    await manager.connect(vaultOwner1).setTargetAllocations(await vaultA.getAddress(), [sid1, sid2], [4500, 4500]);

    // Depositor1 deposits 1000 cUSD
    const dep1 = ethers.parseUnits("1000", 18);
    await cusd.connect(depositor1).approve(await vaultA.getAddress(), dep1);
    await vaultA.connect(depositor1).deposit(dep1, depositor1.address);

    // Allocate 400 to sid1 and 400 to sid2 (200 stays idle)
    await vaultA.connect(vaultOwner1).approveStrategyManager(ethers.parseUnits("800", 18));
    await manager.connect(vaultOwner1).allocateToStrategy(await vaultA.getAddress(), sid1, ethers.parseUnits("400", 18));
    await manager.connect(vaultOwner1).allocateToStrategy(await vaultA.getAddress(), sid2, ethers.parseUnits("400", 18));

    // totalAssets = 200 idle + 400 + 400 = 1000 (no double counting); maxWithdraw includes liquid strategies (1000)
    expect(await vaultA.totalAssets()).to.equal(ethers.parseUnits("1000", 18));
    expect(await vaultA.maxWithdraw(depositor1.address)).to.equal(ethers.parseUnits("1000", 18));

    // Simulate +200 profit in sid1 (400 -> 600) and -50 loss in sid2 (400 -> 350) -> net NAV = 200 + 600 + 350 = 1150
    await cusd.transfer(await a1.getAddress(), ethers.parseUnits("200", 18));
    await a1.setValuation(ethers.parseUnits("600", 18), ethers.parseUnits("600", 18), true);
    await a2.setValuation(ethers.parseUnits("350", 18), ethers.parseUnits("350", 18), true);

    expect(await vaultA.totalAssets()).to.equal(ethers.parseUnits("1150", 18));
    const breakdown = await vaultA.getVaultNavBreakdown();
    expect(breakdown.idleAssets).to.equal(ethers.parseUnits("200", 18));
    expect(breakdown.verifiedStrategyNav).to.equal(ethers.parseUnits("950", 18));
    expect(breakdown.isImpaired).to.equal(false);

    // Depositor2 deposits 1150 cUSD and receives ~same shares as Depositor1 (reflecting 1.15 share price)
    const dep2 = ethers.parseUnits("1150", 18);
    await cusd.connect(depositor2).approve(await vaultA.getAddress(), dep2);
    await vaultA.connect(depositor2).deposit(dep2, depositor2.address);
    const shares1 = await vaultA.balanceOf(depositor1.address);
    const shares2 = await vaultA.balanceOf(depositor2.address);
    expect(shares1).to.be.closeTo(shares2, 1000n);

    // Partial and full withdrawal from sid1 returns liquidity to idleAssets -> expands maxWithdraw
    await manager.connect(vaultOwner1).withdrawFromStrategy(await vaultA.getAddress(), sid1, ethers.parseUnits("300", 18));
    await manager.connect(vaultOwner1).withdrawFromStrategy(await vaultA.getAddress(), sid1, ethers.parseUnits("300", 18));
    expect(await vaultA.maxWithdraw(depositor1.address)).to.be.closeTo(ethers.parseUnits("1150", 18), 1000n);
  });

  it("suspends deposit/mint/withdraw/redeem on stale, reverting, or emergency-disabled strategies, recovers cleanly, and isolates other vaults", async function () {
    const {
      deployer,
      curator,
      guardian,
      vaultOwner1,
      vaultOwner2,
      depositor1,
      depositor2,
      chainId,
      cusd,
      factory,
      registry,
      manager,
      vaultA,
      vaultB,
    } = await deployPhase2AStack();

    const sidA = ethers.keccak256(ethers.toUtf8Bytes("IMP_A"));
    const sidB = ethers.keccak256(ethers.toUtf8Bytes("HEALTHY_B"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));
    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const adapterA = await Adapter.deploy(await cusd.getAddress(), chainId, sidA, pid, "1.0.0");
    const adapterB = await Adapter.deploy(await cusd.getAddress(), chainId, sidB, pid, "1.0.0");
    await adapterA.waitForDeployment();
    await adapterB.waitForDeployment();

    await registry.connect(curator).registerStrategy(sidA, await adapterA.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 8000);
    await registry.connect(curator).registerStrategy(sidB, await adapterB.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 8000);

    await manager.connect(deployer).initializeVault(await vaultA.getAddress(), await cusd.getAddress(), 1000, vaultOwner1.address);
    await manager.connect(deployer).initializeVault(await vaultB.getAddress(), await cusd.getAddress(), 1000, vaultOwner2.address);
    await factory.connect(deployer).setVaultStrategyManager(await vaultA.getAddress(), await manager.getAddress());
    await factory.connect(deployer).setVaultStrategyManager(await vaultB.getAddress(), await manager.getAddress());

    await manager.connect(vaultOwner1).setTargetAllocations(await vaultA.getAddress(), [sidA], [8000]);
    await manager.connect(vaultOwner2).setTargetAllocations(await vaultB.getAddress(), [sidB], [8000]);

    // Fund both vaults
    const amt = ethers.parseUnits("1000", 18);
    await cusd.connect(depositor1).approve(await vaultA.getAddress(), amt);
    await vaultA.connect(depositor1).deposit(amt, depositor1.address);
    await cusd.connect(depositor2).approve(await vaultB.getAddress(), amt);
    await vaultB.connect(depositor2).deposit(amt, depositor2.address);

    await vaultA.connect(vaultOwner1).approveStrategyManager(ethers.parseUnits("500", 18));
    await manager.connect(vaultOwner1).allocateToStrategy(await vaultA.getAddress(), sidA, ethers.parseUnits("500", 18));
    await vaultB.connect(vaultOwner2).approveStrategyManager(ethers.parseUnits("500", 18));
    await manager.connect(vaultOwner2).allocateToStrategy(await vaultB.getAddress(), sidB, ethers.parseUnits("500", 18));

    // 1. Stale valuation on adapterA -> vaultA suspends all ERC-4626 operations; vaultB stays healthy
    await adapterA.setValuation(ethers.parseUnits("500", 18), ethers.parseUnits("500", 18), false);
    expect((await vaultA.getStrategyImpairmentStatus()).impaired).to.equal(true);
    expect(await vaultA.maxDeposit(depositor1.address)).to.equal(0n);
    expect(await vaultA.maxMint(depositor1.address)).to.equal(0n);
    expect(await vaultA.maxWithdraw(depositor1.address)).to.equal(0n);
    expect(await vaultA.maxRedeem(depositor1.address)).to.equal(0n);

    await expect(vaultA.connect(depositor1).deposit(1n, depositor1.address)).to.be.revertedWithCustomError(
      vaultA,
      "StrategyValuationImpaired",
    );
    await expect(vaultA.connect(depositor1).withdraw(1n, depositor1.address, depositor1.address)).to.be.revertedWithCustomError(
      vaultA,
      "StrategyValuationImpaired",
    );

    // VaultB is completely unaffected (500 idle + 500 liquid = 1000 maxWithdraw)
    expect((await vaultB.getStrategyImpairmentStatus()).impaired).to.equal(false);
    expect(await vaultB.maxWithdraw(depositor2.address)).to.equal(ethers.parseUnits("1000", 18));
    await vaultB.connect(depositor2).withdraw(ethers.parseUnits("100", 18), depositor2.address, depositor2.address);

    // 2. Reverting valuation & failed external withdrawal -> still suspended, emergency recovery restores vaultA
    await adapterA.setRevertFlags(true, true);
    await expect(
      manager.connect(vaultOwner1).withdrawFromStrategy(await vaultA.getAddress(), sidA, ethers.parseUnits("100", 18)),
    ).to.be.revertedWithCustomError(adapterA, "ExternalProtocolFailure");

    await registry.connect(guardian).emergencyDisableStrategy(sidA);
    await manager.connect(guardian).emergencyRecoverFromStrategy(await vaultA.getAddress(), sidA);

    // After emergency recovery, deployedPrincipal == 0 so impairment is cleared and depositor1 can withdraw full 1000
    expect((await vaultA.getStrategyImpairmentStatus()).impaired).to.equal(false);
    expect(await vaultA.maxWithdraw(depositor1.address)).to.equal(ethers.parseUnits("1000", 18));
    await vaultA.connect(depositor1).withdraw(ethers.parseUnits("1000", 18), depositor1.address, depositor1.address);
    expect(await vaultA.totalAssets()).to.equal(0n);
  });

  it("preserves pause and EXIT_GRACE_PERIOD semantics when connected to StrategyAllocationManager", async function () {
    const { deployer, vaultOwner1, depositor1, chainId, cusd, factory, registry, manager, vaultA } =
      await deployPhase2AStack();

    const sid = ethers.keccak256(ethers.toUtf8Bytes("GRACE_S"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));
    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const adapter = await Adapter.deploy(await cusd.getAddress(), chainId, sid, pid, "1.0.0");
    await adapter.waitForDeployment();
    await registry.connect(deployer).grantRole(await registry.CURATOR_ROLE(), deployer.address);
    await registry.connect(deployer).registerStrategy(sid, await adapter.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await manager.connect(deployer).initializeVault(await vaultA.getAddress(), await cusd.getAddress(), 1000, vaultOwner1.address);
    await factory.connect(deployer).setVaultStrategyManager(await vaultA.getAddress(), await manager.getAddress());
    await manager.connect(vaultOwner1).setTargetAllocations(await vaultA.getAddress(), [sid], [5000]);

    const amt = ethers.parseUnits("1000", 18);
    await cusd.connect(depositor1).approve(await vaultA.getAddress(), amt);
    await vaultA.connect(depositor1).deposit(amt, depositor1.address);
    await vaultA.connect(vaultOwner1).approveStrategyManager(ethers.parseUnits("400", 18));
    await manager.connect(vaultOwner1).allocateToStrategy(await vaultA.getAddress(), sid, ethers.parseUnits("400", 18));

    // Pause blocks withdrawals during EXIT_GRACE_PERIOD; set adapter illiquid to verify idle-only exit
    await adapter.setValuation(ethers.parseUnits("400", 18), 0n, true);
    await vaultA.connect(vaultOwner1).pause();
    expect(await vaultA.maxWithdraw(depositor1.address)).to.equal(0n);

    // After EXIT_GRACE_PERIOD (90 days), depositor1 can withdraw up to idleAssets (600)
    await increaseTime(90 * 86400 + 1);
    expect(await vaultA.maxWithdraw(depositor1.address)).to.equal(ethers.parseUnits("600", 18));
    await vaultA.connect(depositor1).withdraw(ethers.parseUnits("600", 18), depositor1.address, depositor1.address);
    expect(await vaultA.maxWithdraw(depositor1.address)).to.equal(0n);
  });
});
