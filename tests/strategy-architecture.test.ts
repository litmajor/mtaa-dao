import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.create();

async function deployStrategyStack() {
  const [admin, curator, guardian, allocator, attacker, otherOwner] = await ethers.getSigners();
  const net = await ethers.provider.getNetwork();
  const chainId = net.chainId;

  const Asset = await ethers.getContractFactory("NonStandardDecimalsTestToken");
  const cusd = await Asset.deploy(admin.address, 18);
  await cusd.waitForDeployment();
  const otherAsset = await Asset.deploy(admin.address, 18);
  await otherAsset.waitForDeployment();

  const Registry = await ethers.getContractFactory("MaonoStrategyRegistry");
  const registry = await Registry.deploy(admin.address, curator.address, guardian.address);
  await registry.waitForDeployment();

  const Manager = await ethers.getContractFactory("StrategyAllocationManager");
  const manager = await Manager.deploy(admin.address, await registry.getAddress());
  await manager.waitForDeployment();

  await registry.connect(admin).setAllocationManager(await manager.getAddress(), true);
  await manager.connect(admin).grantRole(await manager.GUARDIAN_ROLE(), guardian.address);

  const VaultHolder = await ethers.getContractFactory("MockVaultHolder");
  const vault1 = await VaultHolder.deploy(await cusd.getAddress(), allocator.address);
  await vault1.waitForDeployment();
  const vault2 = await VaultHolder.deploy(await cusd.getAddress(), otherOwner.address);
  await vault2.waitForDeployment();

  // Fund vaults
  await cusd.transfer(await vault1.getAddress(), ethers.parseUnits("10000", 18));
  await cusd.transfer(await vault2.getAddress(), ethers.parseUnits("5000", 18));

  // Initialize vaults with 10% (1000 bps) min idle reserve
  await manager.connect(admin).initializeVault(await vault1.getAddress(), await cusd.getAddress(), 1000, allocator.address);
  await manager.connect(admin).initializeVault(await vault2.getAddress(), await cusd.getAddress(), 2000, otherOwner.address);

  return {
    admin,
    curator,
    guardian,
    allocator,
    attacker,
    otherOwner,
    chainId,
    cusd,
    otherAsset,
    registry,
    manager,
    vault1,
    vault2,
  };
}

describe("MaonoVault Strategy Adapter Architecture (Phase 1)", function () {
  it("enforces curator/guardian authorization, asset/chain validation, and duplicate prevention", async function () {
    const { curator, guardian, attacker, chainId, cusd, otherAsset, registry } = await deployStrategyStack();
    const sid1 = ethers.keccak256(ethers.toUtf8Bytes("CELO_LEND_A"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("PROTO_A"));

    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const adapter1 = await Adapter.deploy(await cusd.getAddress(), chainId, sid1, pid, "1.0.0");
    await adapter1.waitForDeployment();

    // Unauthorized registration reverts
    await expect(
      registry.connect(attacker).registerStrategy(sid1, await adapter1.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000),
    ).to.be.revert(ethers);

    // Wrong chain reverts
    await expect(
      registry.connect(curator).registerStrategy(sid1, await adapter1.getAddress(), await cusd.getAddress(), chainId + 1n, pid, "1.0.0", 0, 5000),
    ).to.be.revertedWithCustomError(registry, "ChainMismatch");

    // Wrong asset reverts
    await expect(
      registry.connect(curator).registerStrategy(sid1, await adapter1.getAddress(), await otherAsset.getAddress(), chainId, pid, "1.0.0", 0, 5000),
    ).to.be.revertedWithCustomError(registry, "AssetMismatch");

    // Valid registration
    await registry.connect(curator).registerStrategy(sid1, await adapter1.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    expect(await registry.isStrategyApproved(sid1, await cusd.getAddress(), chainId)).to.equal(true);

    // Duplicate strategyId or adapter reverts
    await expect(
      registry.connect(curator).registerStrategy(sid1, await adapter1.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000),
    ).to.be.revertedWithCustomError(registry, "StrategyAlreadyRegistered");

    const sid2 = ethers.keccak256(ethers.toUtf8Bytes("CELO_LEND_B"));
    await expect(
      registry.connect(curator).registerStrategy(sid2, await adapter1.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000),
    ).to.be.revertedWithCustomError(registry, "AdapterAlreadyRegistered");

    // Guardian can emergency disable
    await registry.connect(guardian).emergencyDisableStrategy(sid1);
    expect(await registry.isStrategyApproved(sid1, await cusd.getAddress(), chainId)).to.equal(false);
  });

  it("validates allocation weights, max caps, idle reserve, and unauthorized callers", async function () {
    const { curator, allocator, attacker, chainId, cusd, registry, manager, vault1 } = await deployStrategyStack();
    const sid1 = ethers.keccak256(ethers.toUtf8Bytes("STRAT_1"));
    const sid2 = ethers.keccak256(ethers.toUtf8Bytes("STRAT_2"));
    const sidUnregistered = ethers.keccak256(ethers.toUtf8Bytes("UNREGISTERED"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));

    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const a1 = await Adapter.deploy(await cusd.getAddress(), chainId, sid1, pid, "1.0.0");
    const a2 = await Adapter.deploy(await cusd.getAddress(), chainId, sid2, pid, "1.0.0");
    await a1.waitForDeployment();
    await a2.waitForDeployment();

    await registry.connect(curator).registerStrategy(sid1, await a1.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await registry.connect(curator).registerStrategy(sid2, await a2.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 1, 6000);

    // Unauthorized caller cannot set target allocations
    await expect(
      manager.connect(attacker).setTargetAllocations(await vault1.getAddress(), [sid1], [4000]),
    ).to.be.revertedWithCustomError(manager, "UnauthorizedVaultOperator");

    // Unapproved strategy rejected
    await expect(
      manager.connect(allocator).setTargetAllocations(await vault1.getAddress(), [sidUnregistered], [4000]),
    ).to.be.revertedWithCustomError(manager, "StrategyNotApproved");

    // Exceeds strategy maxAllocationBps (5000)
    await expect(
      manager.connect(allocator).setTargetAllocations(await vault1.getAddress(), [sid1], [5500]),
    ).to.be.revertedWithCustomError(manager, "TargetExceedsStrategyMax");

    // Exceeds reserve bound (5000 + 4500 + 1000 reserve = 10500 > 10000)
    await expect(
      manager.connect(allocator).setTargetAllocations(await vault1.getAddress(), [sid1, sid2], [5000, 4500]),
    ).to.be.revertedWithCustomError(manager, "AllocationExceedsReserveBound");

    // Valid target allocations: 50% + 40% + 10% idle reserve = 100%
    await manager.connect(allocator).setTargetAllocations(await vault1.getAddress(), [sid1, sid2], [5000, 4000]);

    // Approve manager on vault1
    await vault1.connect(allocator).approveManager(await manager.getAddress(), ethers.parseUnits("10000", 18));

    // Trying to allocate 5500 cUSD to sid1 (max 5000 = 50% of 10000) reverts
    await expect(
      manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid1, ethers.parseUnits("5500", 18)),
    ).to.be.revertedWithCustomError(manager, "AllocationCapViolated");

    // Allocate 5000 to sid1 and 4000 to sid2 (leaves exactly 1000 idle = 10%)
    await manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid1, ethers.parseUnits("5000", 18));
    await manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid2, ethers.parseUnits("4000", 18));

    // Zero residual approval left on manager -> adapter
    expect(await cusd.allowance(await manager.getAddress(), await a1.getAddress())).to.equal(0n);
    expect(await cusd.allowance(await manager.getAddress(), await a2.getAddress())).to.equal(0n);

    // Increasing sid2 cap still cannot violate 10% idle reserve (1000 idle)
    await expect(
      manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid2, 1n),
    ).to.be.revertedWithCustomError(manager, "IdleReserveViolated");
  });

  it("isolates multiple vaults, enforces safe adapter replacement & disable, and supports rebalancing", async function () {
    const { curator, allocator, otherOwner, chainId, cusd, registry, manager, vault1, vault2 } = await deployStrategyStack();
    const sid1 = ethers.keccak256(ethers.toUtf8Bytes("ISO_1"));
    const sid2 = ethers.keccak256(ethers.toUtf8Bytes("ISO_2"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));

    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const a1 = await Adapter.deploy(await cusd.getAddress(), chainId, sid1, pid, "1.0.0");
    const a1v2 = await Adapter.deploy(await cusd.getAddress(), chainId, sid1, pid, "2.0.0");
    const a2 = await Adapter.deploy(await cusd.getAddress(), chainId, sid2, pid, "1.0.0");
    await a1.waitForDeployment();
    await a1v2.waitForDeployment();
    await a2.waitForDeployment();

    await registry.connect(curator).registerStrategy(sid1, await a1.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await registry.connect(curator).registerStrategy(sid2, await a2.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 5000);

    await manager.connect(allocator).setTargetAllocations(await vault1.getAddress(), [sid1, sid2], [4000, 4000]);
    await manager.connect(otherOwner).setTargetAllocations(await vault2.getAddress(), [sid2], [3000]);

    await vault1.connect(allocator).approveManager(await manager.getAddress(), ethers.parseUnits("10000", 18));
    await manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid1, ethers.parseUnits("3000", 18));

    // Vault2 state remains untouched
    const v2Alloc = await manager.getStrategyAllocation(await vault2.getAddress(), sid1);
    expect(v2Alloc.deployedPrincipal).to.equal(0n);

    // Cannot replace adapter while capital is deployed
    await expect(
      registry.connect(curator).replaceAdapter(sid1, await a1v2.getAddress(), "2.0.0"),
    ).to.be.revertedWithCustomError(registry, "CapitalStillDeployed");

    // Disable strategy: blocks new allocations, allows rebalance/withdrawal
    await registry.connect(curator).disableStrategy(sid1);
    await expect(
      manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid1, ethers.parseUnits("500", 18)),
    ).to.be.revertedWithCustomError(manager, "StrategyNotApproved");

    // Rebalance 2000 from sid1 -> sid2
    await manager.connect(allocator).rebalance(await vault1.getAddress(), sid1, sid2, ethers.parseUnits("2000", 18));
    expect((await manager.getStrategyAllocation(await vault1.getAddress(), sid1)).deployedPrincipal).to.equal(ethers.parseUnits("1000", 18));
    expect((await manager.getStrategyAllocation(await vault1.getAddress(), sid2)).deployedPrincipal).to.equal(ethers.parseUnits("2000", 18));

    // Withdraw remaining 1000 from sid1 -> now replacement succeeds
    await manager.connect(allocator).withdrawFromStrategy(await vault1.getAddress(), sid1, ethers.parseUnits("1000", 18));
    await registry.connect(curator).replaceAdapter(sid1, await a1v2.getAddress(), "2.0.0");
    expect((await registry.getStrategy(sid1)).adapter).to.equal(await a1v2.getAddress());
  });

  it("handles valuation failures, illiquidity, failed withdrawals, pause, and emergency recovery without silent zeros", async function () {
    const { curator, guardian, allocator, chainId, cusd, registry, manager, vault1 } = await deployStrategyStack();
    const sid = ethers.keccak256(ethers.toUtf8Bytes("FAIL_STRAT"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));

    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const adapter = await Adapter.deploy(await cusd.getAddress(), chainId, sid, pid, "1.0.0");
    await adapter.waitForDeployment();

    await registry.connect(curator).registerStrategy(sid, await adapter.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 8000);
    await manager.connect(allocator).setTargetAllocations(await vault1.getAddress(), [sid], [5000]);
    await vault1.connect(allocator).approveManager(await manager.getAddress(), ethers.parseUnits("10000", 18));
    await manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid, ethers.parseUnits("4000", 18));

    // Simulate partial illiquidity: positionValue = 4000, withdrawableLiquidity = 1500
    await adapter.setValuation(ethers.parseUnits("4000", 18), ethers.parseUnits("1500", 18), true);
    let snap = await manager.getVaultAccounting(await vault1.getAddress());
    expect(snap.totalNav).to.equal(ethers.parseUnits("10000", 18));
    expect(snap.immediatelyWithdrawableAssets).to.equal(ethers.parseUnits("7500", 18)); // 6000 idle + 1500 liquid

    // Stale valuation -> flagged in hasValuationFailure and impairedOrUnverifiedAssets, blocks new allocation
    await adapter.setValuation(ethers.parseUnits("4000", 18), ethers.parseUnits("1500", 18), false);
    snap = await manager.getVaultAccounting(await vault1.getAddress());
    expect(snap.hasValuationFailure).to.equal(true);
    expect(snap.impairedOrUnverifiedAssets).to.equal(ethers.parseUnits("4000", 18));
    expect(snap.immediatelyWithdrawableAssets).to.equal(ethers.parseUnits("6000", 18)); // idle only!

    await expect(
      manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid, ethers.parseUnits("100", 18)),
    ).to.be.revertedWithCustomError(manager, "ValuationFailureBlocksAllocation");

    // Reverting valuation -> also safely handled without reverting getVaultAccounting
    await adapter.setRevertFlags(true, true);
    snap = await manager.getVaultAccounting(await vault1.getAddress());
    expect(snap.hasValuationFailure).to.equal(true);
    expect(snap.impairedOrUnverifiedAssets).to.equal(ethers.parseUnits("4000", 18));

    // Failed normal withdrawal bubbles ExternalProtocolFailure
    await expect(
      manager.connect(allocator).withdrawFromStrategy(await vault1.getAddress(), sid, ethers.parseUnits("1000", 18)),
    ).to.be.revertedWithCustomError(adapter, "ExternalProtocolFailure");

    // Guardian pauses deployments and triggers emergency recovery (recovers 1500 of 4000 -> 2500 realizedLoss)
    await manager.connect(guardian).pauseVaultDeployments(await vault1.getAddress());
    await manager.connect(guardian).emergencyRecoverFromStrategy(await vault1.getAddress(), sid);
    snap = await manager.getVaultAccounting(await vault1.getAddress());
    expect(snap.idleAssets).to.equal(ethers.parseUnits("7500", 18));
    expect(snap.realizedLoss).to.equal(ethers.parseUnits("2500", 18));
    expect((await manager.getStrategyAllocation(await vault1.getAddress(), sid)).deployedPrincipal).to.equal(0n);
  });

  it("blocks adapter reentrancy and preserves accounting invariants across randomized steps", async function () {
    const { curator, allocator, chainId, cusd, registry, manager, vault1, vault2, otherOwner } = await deployStrategyStack();
    const malId = ethers.keccak256(ethers.toUtf8Bytes("MAL_STRAT"));
    const goodId = ethers.keccak256(ethers.toUtf8Bytes("GOOD_STRAT"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));

    const MalAdapter = await ethers.getContractFactory("MaliciousReentrantAdapter");
    const mal = await MalAdapter.deploy(await cusd.getAddress(), chainId, malId);
    await mal.waitForDeployment();

    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const good = await Adapter.deploy(await cusd.getAddress(), chainId, goodId, pid, "1.0.0");
    await good.waitForDeployment();

    await registry.connect(curator).registerStrategy(malId, await mal.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 2, 5000);
    await registry.connect(curator).registerStrategy(goodId, await good.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 8000);

    await manager.connect(allocator).setTargetAllocations(await vault1.getAddress(), [malId], [4000]);
    await vault1.connect(allocator).approveManager(await manager.getAddress(), ethers.parseUnits("10000", 18));

    // Configure reentrancy attack on deposit -> blocked by ReentrancyGuard
    await mal.configureAttack(await manager.getAddress(), await vault1.getAddress(), true, false);
    await expect(
      manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), malId, ethers.parseUnits("1000", 18)),
    ).to.be.revert(ethers);

    // Randomized invariant sequence on vault2 using good strategy
    await manager.connect(otherOwner).setTargetAllocations(await vault2.getAddress(), [goodId], [8000]);
    await vault2.connect(otherOwner).approveManager(await manager.getAddress(), ethers.parseUnits("50000", 18));

    let seed = 421337;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed;
    };

    for (let step = 0; step < 25; step++) {
      const snap = await manager.getVaultAccounting(await vault2.getAddress());
      const alloc = await manager.getStrategyAllocation(await vault2.getAddress(), goodId);
      const action = nextRand() % 2;

      if (action === 0 && snap.idleAssets > ethers.parseUnits("1200", 18)) {
        const roomInIdle = snap.idleAssets - (snap.totalNav * 2000n + 9999n) / 10000n;
        const cap = (snap.totalNav * 8000n) / 10000n;
        const roomInCap = cap > alloc.deployedPrincipal ? cap - alloc.deployedPrincipal : 0n;
        const maxAlloc = roomInIdle < roomInCap ? roomInIdle : roomInCap;
        if (maxAlloc > ethers.parseUnits("10", 18)) {
          const amt = (maxAlloc * BigInt((nextRand() % 50) + 1)) / 100n;
          if (amt > 0n) {
            await manager.connect(otherOwner).allocateToStrategy(await vault2.getAddress(), goodId, amt);
          }
        }
      } else if (alloc.deployedPrincipal > ethers.parseUnits("10", 18)) {
        const amt = (alloc.deployedPrincipal * BigInt((nextRand() % 50) + 1)) / 100n;
        if (amt > 0n) {
          await manager.connect(otherOwner).withdrawFromStrategy(await vault2.getAddress(), goodId, amt);
        }
      }

      const afterSnap = await manager.getVaultAccounting(await vault2.getAddress());
      expect(afterSnap.totalNav).to.equal(afterSnap.idleAssets + afterSnap.verifiedDeployedNav);
      expect(afterSnap.immediatelyWithdrawableAssets <= afterSnap.totalNav).to.equal(true);
      expect(await cusd.allowance(await manager.getAddress(), await good.getAddress())).to.equal(0n);

      // Registry deployedCapitalByStrategy matches sum of vault deployedPrincipal
      const v1Alloc = await manager.getStrategyAllocation(await vault1.getAddress(), goodId);
      const v2Alloc = await manager.getStrategyAllocation(await vault2.getAddress(), goodId);
      expect(await registry.deployedCapitalByStrategy(goodId)).to.equal(
        v1Alloc.deployedPrincipal + v2Alloc.deployedPrincipal,
      );
    }
  });

  it("enforces pro-rata cost-basis realized yield/loss on partial withdrawals", async function () {
    const { curator, allocator, chainId, cusd, registry, manager, vault1 } = await deployStrategyStack();
    const sid = ethers.keccak256(ethers.toUtf8Bytes("COST_BASIS"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));

    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const adapter = await Adapter.deploy(await cusd.getAddress(), chainId, sid, pid, "1.0.0");
    await adapter.waitForDeployment();

    await registry.connect(curator).registerStrategy(sid, await adapter.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 8000);
    await manager.connect(allocator).setTargetAllocations(await vault1.getAddress(), [sid], [5000]);
    await vault1.connect(allocator).approveManager(await manager.getAddress(), ethers.parseUnits("10000", 18));
    await manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid, ethers.parseUnits("1000", 18));

    // Profitable partial withdrawal: 1000 principal grows to 1200 -> withdraw 600 (50%)
    // Expected: 500 principal returned, 100 realized yield, 500 deployedPrincipal remaining
    await cusd.transfer(await adapter.getAddress(), ethers.parseUnits("200", 18));
    await adapter.setValuation(ethers.parseUnits("1200", 18), ethers.parseUnits("1200", 18), true);
    await manager.connect(allocator).withdrawFromStrategy(await vault1.getAddress(), sid, ethers.parseUnits("600", 18));

    let alloc = await manager.getStrategyAllocation(await vault1.getAddress(), sid);
    let snap = await manager.getVaultAccounting(await vault1.getAddress());
    expect(alloc.deployedPrincipal).to.equal(ethers.parseUnits("500", 18));
    expect(snap.realizedYield).to.equal(ethers.parseUnits("100", 18));
    expect(snap.realizedLoss).to.equal(0n);
    expect(await registry.deployedCapitalByStrategy(sid)).to.equal(ethers.parseUnits("500", 18));

    // Loss-making partial withdrawal: remaining 500 principal drops to 400 -> withdraw 200 (50%)
    // Expected: 250 cost-basis reduced, 50 realized loss, 250 deployedPrincipal remaining
    await adapter.setValuation(ethers.parseUnits("400", 18), ethers.parseUnits("400", 18), true);
    await manager.connect(allocator).withdrawFromStrategy(await vault1.getAddress(), sid, ethers.parseUnits("200", 18));

    alloc = await manager.getStrategyAllocation(await vault1.getAddress(), sid);
    snap = await manager.getVaultAccounting(await vault1.getAddress());
    expect(alloc.deployedPrincipal).to.equal(ethers.parseUnits("250", 18));
    expect(snap.realizedLoss).to.equal(ethers.parseUnits("50", 18));
    expect(await registry.deployedCapitalByStrategy(sid)).to.equal(ethers.parseUnits("250", 18));
  });

  it("blocks lying adapters (incomplete transfer, wrong token, short-pull, post-deposit revert) and enforces vault asset/factory checks", async function () {
    const { admin, curator, allocator, attacker, chainId, cusd, otherAsset, registry, manager, vault1 } =
      await deployStrategyStack();
    const sid = ethers.keccak256(ethers.toUtf8Bytes("LYING_STRAT"));

    const Lying = await ethers.getContractFactory("MaliciousLyingAdapter");
    const lying = await Lying.deploy(await cusd.getAddress(), await otherAsset.getAddress(), chainId, sid);
    await lying.waitForDeployment();
    await otherAsset.transfer(await lying.getAddress(), ethers.parseUnits("5000", 18));

    await registry.connect(curator).registerStrategy(sid, await lying.getAddress(), await cusd.getAddress(), chainId, ethers.keccak256(ethers.toUtf8Bytes("L")), "1.0.0", 2, 5000);
    await manager.connect(allocator).setTargetAllocations(await vault1.getAddress(), [sid], [4000]);
    await vault1.connect(allocator).approveManager(await manager.getAddress(), ethers.parseUnits("10000", 18));

    // Mode 3: short-pull deposit -> AdapterTransferMismatch, vault funds untouched
    await lying.setLieMode(3);
    await expect(
      manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid, ethers.parseUnits("1000", 18)),
    ).to.be.revertedWithCustomError(manager, "AdapterTransferMismatch");
    expect(await cusd.allowance(await manager.getAddress(), await lying.getAddress())).to.equal(0n);

    // Mode 4: revert after pulling -> entire tx reverts cleanly
    await lying.setLieMode(4);
    await expect(
      manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid, ethers.parseUnits("1000", 18)),
    ).to.be.revertedWithCustomError(lying, "ExternalProtocolFailure");

    // Honest deposit succeeds
    await lying.setLieMode(0);
    await manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid, ethers.parseUnits("1000", 18));

    // Mode 1: incomplete withdrawal transfer -> AdapterTransferMismatch, deployedPrincipal unchanged
    await lying.setLieMode(1);
    await expect(
      manager.connect(allocator).withdrawFromStrategy(await vault1.getAddress(), sid, ethers.parseUnits("500", 18)),
    ).to.be.revertedWithCustomError(manager, "AdapterTransferMismatch");
    expect((await manager.getStrategyAllocation(await vault1.getAddress(), sid)).deployedPrincipal).to.equal(
      ethers.parseUnits("1000", 18),
    );

    // Mode 2: wrong token transferred -> balanceOf(vault) of cusd unchanged -> AdapterTransferMismatch
    await lying.setLieMode(2);
    await expect(
      manager.connect(allocator).withdrawFromStrategy(await vault1.getAddress(), sid, ethers.parseUnits("500", 18)),
    ).to.be.revertedWithCustomError(manager, "AdapterTransferMismatch");

    // Vault asset mismatch & factory check on initializeVault
    const VaultHolder = await ethers.getContractFactory("MockVaultHolder");
    const wrongVault = await VaultHolder.deploy(await otherAsset.getAddress(), attacker.address);
    await wrongVault.waitForDeployment();
    await expect(
      manager.connect(admin).initializeVault(await wrongVault.getAddress(), await cusd.getAddress(), 1000, attacker.address),
    ).to.be.revertedWithCustomError(manager, "VaultAssetMismatch");
  });

  it("handles multiple successive partial withdrawals without double-counting principal or yield", async function () {
    const { curator, allocator, chainId, cusd, registry, manager, vault1 } = await deployStrategyStack();
    const sid = ethers.keccak256(ethers.toUtf8Bytes("MULTI_PARTIAL"));
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));

    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const adapter = await Adapter.deploy(await cusd.getAddress(), chainId, sid, pid, "1.0.0");
    await adapter.waitForDeployment();

    await registry.connect(curator).registerStrategy(sid, await adapter.getAddress(), await cusd.getAddress(), chainId, pid, "1.0.0", 0, 8000);
    await manager.connect(allocator).setTargetAllocations(await vault1.getAddress(), [sid], [5000]);
    await vault1.connect(allocator).approveManager(await manager.getAddress(), ethers.parseUnits("10000", 18));
    await manager.connect(allocator).allocateToStrategy(await vault1.getAddress(), sid, ethers.parseUnits("1000", 18));

    // +200 interest -> value = 1200
    await cusd.transfer(await adapter.getAddress(), ethers.parseUnits("200", 18));
    await adapter.setValuation(ethers.parseUnits("1200", 18), ethers.parseUnits("1200", 18), true);

    // Partial #1: 300 (25% of 1200) -> 250 principal, 50 yield
    await manager.connect(allocator).withdrawFromStrategy(await vault1.getAddress(), sid, ethers.parseUnits("300", 18));
    let snap = await manager.getVaultAccounting(await vault1.getAddress());
    expect((await manager.getStrategyAllocation(await vault1.getAddress(), sid)).deployedPrincipal).to.equal(ethers.parseUnits("750", 18));
    expect(snap.realizedYield).to.equal(ethers.parseUnits("50", 18));

    // Partial #2: 450 (50% of remaining 900) -> 375 principal, 75 yield
    await manager.connect(allocator).withdrawFromStrategy(await vault1.getAddress(), sid, ethers.parseUnits("450", 18));
    snap = await manager.getVaultAccounting(await vault1.getAddress());
    expect((await manager.getStrategyAllocation(await vault1.getAddress(), sid)).deployedPrincipal).to.equal(ethers.parseUnits("375", 18));
    expect(snap.realizedYield).to.equal(ethers.parseUnits("125", 18));

    // Final #3: 450 (100% of remaining 450) -> 375 principal, 75 yield (total yield = 200, principal = 0)
    await manager.connect(allocator).withdrawFromStrategy(await vault1.getAddress(), sid, ethers.parseUnits("450", 18));
    snap = await manager.getVaultAccounting(await vault1.getAddress());
    expect((await manager.getStrategyAllocation(await vault1.getAddress(), sid)).deployedPrincipal).to.equal(0n);
    expect(snap.realizedYield).to.equal(ethers.parseUnits("200", 18));
    expect(snap.realizedLoss).to.equal(0n);
    expect(await registry.deployedCapitalByStrategy(sid)).to.equal(0n);
  });

  it("handles fee-on-transfer rejection, false-return rejection, no-return ERC20 compatibility, and rebalance cap enforcement", async function () {
    const { admin, curator, allocator, chainId, registry, manager } = await deployStrategyStack();
    const pid = ethers.keccak256(ethers.toUtf8Bytes("LENDING"));

    // 1. Fee-on-transfer token rejected
    const FeeToken = await ethers.getContractFactory("FeeOnTransferTestToken");
    const feeToken = await FeeToken.deploy(admin.address);
    await feeToken.waitForDeployment();
    const VaultHolder = await ethers.getContractFactory("MockVaultHolder");
    const feeVault = await VaultHolder.deploy(await feeToken.getAddress(), allocator.address);
    await feeVault.waitForDeployment();
    await feeToken.transfer(await feeVault.getAddress(), ethers.parseUnits("1000", 18));
    await manager.connect(admin).initializeVault(await feeVault.getAddress(), await feeToken.getAddress(), 0, allocator.address);

    const feeSid = ethers.keccak256(ethers.toUtf8Bytes("FEE_STRAT"));
    const Adapter = await ethers.getContractFactory("MockHealthyStrategyAdapter");
    const feeAdapter = await Adapter.deploy(await feeToken.getAddress(), chainId, feeSid, pid, "1.0.0");
    await feeAdapter.waitForDeployment();
    await registry.connect(curator).registerStrategy(feeSid, await feeAdapter.getAddress(), await feeToken.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await manager.connect(allocator).setTargetAllocations(await feeVault.getAddress(), [feeSid], [5000]);
    await feeVault.connect(allocator).approveManager(await manager.getAddress(), ethers.parseUnits("1000", 18));

    await expect(
      manager.connect(allocator).allocateToStrategy(await feeVault.getAddress(), feeSid, ethers.parseUnits("200", 18)),
    ).to.be.revertedWithCustomError(manager, "AdapterTransferMismatch");

    // 2. False-return token rejected via SafeERC20
    const FailToken = await ethers.getContractFactory("FailingTransferTestToken");
    const failToken = await FailToken.deploy(admin.address);
    await failToken.waitForDeployment();
    const failVault = await VaultHolder.deploy(await failToken.getAddress(), allocator.address);
    await failVault.waitForDeployment();
    await failToken.transfer(await failVault.getAddress(), ethers.parseUnits("1000", 18));
    await manager.connect(admin).initializeVault(await failVault.getAddress(), await failToken.getAddress(), 0, allocator.address);

    const failSid = ethers.keccak256(ethers.toUtf8Bytes("FAIL_TOK_STRAT"));
    const failAdapter = await Adapter.deploy(await failToken.getAddress(), chainId, failSid, pid, "1.0.0");
    await failAdapter.waitForDeployment();
    await registry.connect(curator).registerStrategy(failSid, await failAdapter.getAddress(), await failToken.getAddress(), chainId, pid, "1.0.0", 0, 5000);
    await manager.connect(allocator).setTargetAllocations(await failVault.getAddress(), [failSid], [5000]);
    await failVault.connect(allocator).approveManager(await manager.getAddress(), ethers.parseUnits("1000", 18));
    await failToken.setFailTransfers(true);

    await expect(
      manager.connect(allocator).allocateToStrategy(await failVault.getAddress(), failSid, ethers.parseUnits("200", 18)),
    ).to.be.revert(ethers);

    // 3. No-return (USDT-style) ERC20 works for allocate, withdraw, and rebalance cap enforcement
    const NoRetToken = await ethers.getContractFactory("NoReturnERC20TestToken");
    const noRetToken = await NoRetToken.deploy(admin.address);
    await noRetToken.waitForDeployment();
    const noRetVault = await VaultHolder.deploy(await noRetToken.getAddress(), allocator.address);
    await noRetVault.waitForDeployment();
    await noRetToken.transfer(await noRetVault.getAddress(), ethers.parseUnits("1000", 6));
    await manager.connect(admin).initializeVault(await noRetVault.getAddress(), await noRetToken.getAddress(), 1000, allocator.address);

    const nrSid1 = ethers.keccak256(ethers.toUtf8Bytes("NR_1"));
    const nrSid2 = ethers.keccak256(ethers.toUtf8Bytes("NR_2"));
    const nrA1 = await Adapter.deploy(await noRetToken.getAddress(), chainId, nrSid1, pid, "1.0.0");
    const nrA2 = await Adapter.deploy(await noRetToken.getAddress(), chainId, nrSid2, pid, "1.0.0");
    await nrA1.waitForDeployment();
    await nrA2.waitForDeployment();
    await registry.connect(curator).registerStrategy(nrSid1, await nrA1.getAddress(), await noRetToken.getAddress(), chainId, pid, "1.0.0", 0, 6000);
    await registry.connect(curator).registerStrategy(nrSid2, await nrA2.getAddress(), await noRetToken.getAddress(), chainId, pid, "1.0.0", 0, 2000);
    await manager.connect(allocator).setTargetAllocations(await noRetVault.getAddress(), [nrSid1, nrSid2], [6000, 2000]);
    await noRetVault.connect(allocator).approveManager(await manager.getAddress(), ethers.parseUnits("1000", 6));

    await manager.connect(allocator).allocateToStrategy(await noRetVault.getAddress(), nrSid1, ethers.parseUnits("500", 6));
    // Rebalance 300 from nrSid1 -> nrSid2 exceeds nrSid2's 20% (200) cap
    await expect(
      manager.connect(allocator).rebalance(await noRetVault.getAddress(), nrSid1, nrSid2, ethers.parseUnits("300", 6)),
    ).to.be.revertedWithCustomError(manager, "AllocationCapViolated");

    // Rebalance 200 succeeds and withdraw succeeds
    await manager.connect(allocator).rebalance(await noRetVault.getAddress(), nrSid1, nrSid2, ethers.parseUnits("200", 6));
    await manager.connect(allocator).withdrawFromStrategy(await noRetVault.getAddress(), nrSid2, ethers.parseUnits("200", 6));
    expect((await manager.getStrategyAllocation(await noRetVault.getAddress(), nrSid2)).deployedPrincipal).to.equal(0n);
  });
});
