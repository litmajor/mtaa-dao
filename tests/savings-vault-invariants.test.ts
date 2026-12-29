import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.create();

/**
 * Deterministic PRNG (mulberry32) so property/fuzz sequences are reproducible
 * on failure and exercise randomized state transitions without external deps.
 */
function createPrng(seed: number) {
  let state = seed >>> 0;
  return function next(): number {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function increaseTime(seconds: number) {
  await ethers.provider.send("evm_increaseTime", [seconds]);
  await ethers.provider.send("evm_mine", []);
}

async function latestTimestamp(): Promise<number> {
  const block = await ethers.provider.getBlock("latest");
  return Number(block!.timestamp);
}

async function assertPrincipalConservationInvariants(
  vault: any,
  token: any,
) {
  const deposited: bigint = await vault.totalPrincipalDeposited();
  const withdrawn: bigint = await vault.totalPrincipalWithdrawn();
  const active: bigint = await vault.activePrincipal();
  const withdrawable: bigint = await vault.withdrawableAmount();
  const emergencyWithdrawable: bigint = await vault.emergencyWithdrawableAmount();
  const isPaused: boolean = await vault.paused();
  const trancheCount = Number(await vault.trancheCount());
  const contractBalance: bigint = await token.balanceOf(await vault.getAddress());

  // 1. Core Principal Conservation Invariant:
  //    Deposited Principal - Withdrawn Principal == Active Principal
  expect(deposited - withdrawn).to.equal(active);

  // 2. Tranche Sum Invariant:
  //    Sum of remaining principal across all tranches == Active Principal
  let trancheSum = 0n;
  for (let i = 0; i < trancheCount; i++) {
    const t = await vault.getTranche(i);
    expect(t.principal).to.be.gte(t.withdrawn);
    trancheSum += (t.principal - t.withdrawn);
  }
  expect(trancheSum).to.equal(active);

  // 3. Custody / Solvency Invariant:
  //    Contract token balance >= Active Principal (direct transfers never inflate active)
  expect(contractBalance).to.be.gte(active);

  // 4. Pause & Withdrawal Bound Invariants:
  expect(withdrawable).to.be.lte(active);
  expect(emergencyWithdrawable).to.be.lte(active);
  if (isPaused) {
    expect(withdrawable).to.equal(0n);
  } else {
    expect(withdrawable).to.equal(emergencyWithdrawable);
  }
}

async function deployBaseStack() {
  const [deployer, user1, user2, attacker] = await ethers.getSigners();
  const Token = await ethers.getContractFactory("MTAAToken");
  const token = await Token.deploy(
    deployer.address,
    deployer.address,
    deployer.address,
    deployer.address,
  );
  await token.waitForDeployment();
  await token.transfer(user1.address, ethers.parseUnits("100000", 18));
  await token.transfer(user2.address, ethers.parseUnits("100000", 18));

  const SavingsVault = await ethers.getContractFactory("SavingsVault");
  const impl = await SavingsVault.deploy();
  await impl.waitForDeployment();

  const { chainId } = await ethers.provider.getNetwork();
  const Factory = await ethers.getContractFactory("SavingsVaultFactory");
  const factory = await Factory.deploy(
    await impl.getAddress(),
    [await token.getAddress()],
    [chainId],
  );
  await factory.waitForDeployment();

  return { deployer, user1, user2, attacker, token, impl, factory, chainId };
}

describe("SavingsVault Stateful Fuzz, Invariants & Adversarial Security", function () {
  it("preserves principal conservation invariants across multi-seed randomized sequences for all 3 policies", async function () {
    this.timeout(120000);
    const policies = [0, 1, 2]; // FLEXIBLE, VAULT_MATURITY, DEPOSIT_MATURITY
    const seeds = [104729, 224737, 350377];

    for (const seed of seeds) {
      for (const policy of policies) {
        try {
          const { user1, user2, token, factory } = await deployBaseStack();
          const rand = createPrng(seed + policy * 97);
          const now = await latestTimestamp();
          const vaultMaturityAt = policy === 1 ? BigInt(now + 20 * 86400) : 0n;
          const defaultLockDuration = policy === 2 ? 10n * 86400n : 0n;
          const ref1 = ethers.keccak256(ethers.toUtf8Bytes(`fuzz-${seed}-p${policy}-u1`));
          const ref2 = ethers.keccak256(ethers.toUtf8Bytes(`fuzz-${seed}-p${policy}-u2`));

          await (
            await factory.connect(user1).deploySavingsVault(
              ref1,
              await token.getAddress(),
              `Fuzz Vault U1 ${policy}`,
              policy,
              vaultMaturityAt,
              defaultLockDuration,
              true,
              2,
              ethers.parseUnits("10", 18),
              0,
            )
          ).wait();
          await (
            await factory.connect(user2).deploySavingsVault(
              ref2,
              await token.getAddress(),
              `Fuzz Vault U2 ${policy}`,
              policy,
              vaultMaturityAt,
              defaultLockDuration,
              true,
              2,
              ethers.parseUnits("10", 18),
              0,
            )
          ).wait();

          const vault1 = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(ref1));
          const vault2 = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(ref2));
          await token.connect(user1).approve(await vault1.getAddress(), ethers.MaxUint256);
          await token.connect(user2).approve(await vault2.getAddress(), ethers.MaxUint256);

          for (let step = 0; step < 60; step++) {
            const op = Math.floor(rand() * 8);

            if (op === 0 || op === 1) {
              // Valid deposit to vault1 (and periodically vault2)
              const amt = ethers.parseUnits(String(1 + Math.floor(rand() * 200)), 18);
              if (!(await vault1.paused())) {
                await vault1.connect(user1).deposit(amt);
              }
              if (step % 5 === 0 && !(await vault2.paused())) {
                await vault2.connect(user2).deposit(amt);
              }
            } else if (op === 2) {
              // Partial or full withdraw if withdrawable > 0
              const avail: bigint = await vault1.withdrawableAmount();
              if (avail > 0n) {
                const pct = BigInt(1 + Math.floor(rand() * 100));
                const req = (avail * pct) / 100n || 1n;
                await vault1.connect(user1).withdraw(req > avail ? avail : req, user1.address);
              }
            } else if (op === 3) {
              // Partial tranche withdraw on matured tranche when DEPOSIT_MATURITY
              const count = Number(await vault1.trancheCount());
              if (count > 0 && !(await vault1.paused())) {
                const tid = Math.floor(rand() * count);
                const t = await vault1.getTranche(tid);
                const cur = BigInt(await latestTimestamp());
                const rem = t.principal - t.withdrawn;
                if (rem > 0n && (policy !== 2 || cur >= t.unlockAt) && (policy !== 1 || cur >= (await vault1.vaultMaturityAt()))) {
                  const take = rem > 1n ? rem / 2n : rem;
                  await vault1.connect(user1).withdrawTranche(tid, take, user1.address);
                }
              }
            } else if (op === 4) {
              // Toggle pause / unpause
              if (await vault1.paused()) await vault1.connect(user1).unpause();
              else await vault1.connect(user1).pause();
            } else if (op === 5) {
              // Advance time 1..15 days
              await increaseTime((1 + Math.floor(rand() * 15)) * 86400);
            } else if (op === 6 && policy === 1) {
              // Extend maturity within 10-year bound
              const curMat: bigint = await vault1.vaultMaturityAt();
              const curTs = BigInt(await latestTimestamp());
              const nextMat = (curMat > curTs ? curMat : curTs) + 5n * 86400n;
              const maxLock: bigint = await vault1.MAX_LOCK_DURATION();
              if (nextMat <= curTs + maxLock) {
                await vault1.connect(user1).extendMaturity(nextMat);
              }
            } else {
              // Unsolicited ERC20 donation + failed unauthorized call must leave state unchanged
              const beforeActive = await vault1.activePrincipal();
              await token.connect(user2).transfer(await vault1.getAddress(), ethers.parseUnits("3", 18));
              await expect(
                vault1.connect(user2).withdraw(1n, user2.address),
              ).to.be.revert(ethers);
              expect(await vault1.activePrincipal()).to.equal(beforeActive);
            }

            await assertPrincipalConservationInvariants(vault1, token);
            await assertPrincipalConservationInvariants(vault2, token);
          }
        } catch (err) {
          throw new Error(`Fuzz invariant failed (seed=${seed}, policy=${policy}): ${(err as Error).message}`);
        }
      }
    }
  });

  it("supports USDT-style no-return ERC20 and 6-decimal USDC-style tokens safely", async function () {
    const [deployer, user1] = await ethers.getSigners();
    const SavingsVault = await ethers.getContractFactory("SavingsVault");
    const impl = await SavingsVault.deploy();
    await impl.waitForDeployment();
    const { chainId } = await ethers.provider.getNetwork();

    const NoReturn = await ethers.getContractFactory("NoReturnERC20TestToken");
    const nrt = await NoReturn.deploy(user1.address);
    await nrt.waitForDeployment();

    const Dec6 = await ethers.getContractFactory("NonStandardDecimalsTestToken");
    const usdc6 = await Dec6.deploy(user1.address, 6);
    await usdc6.waitForDeployment();

    const Factory = await ethers.getContractFactory("SavingsVaultFactory");
    const factory = await Factory.deploy(
      await impl.getAddress(),
      [await nrt.getAddress(), await usdc6.getAddress()],
      [chainId],
    );
    await factory.waitForDeployment();

    // No-return USDT-style token
    const nrtRef = ethers.keccak256(ethers.toUtf8Bytes("nrt-1"));
    await (
      await factory.connect(user1).deploySavingsVault(
        nrtRef,
        await nrt.getAddress(),
        "USDT Style",
        0,
        0,
        0,
        true,
        0,
        0,
        0,
      )
    ).wait();
    const nrtVault = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(nrtRef));
    const dep6 = ethers.parseUnits("125.5", 6);
    await nrt.connect(user1).approve(await nrtVault.getAddress(), dep6);
    await nrtVault.connect(user1).deposit(dep6);
    expect(await nrtVault.assetDecimals()).to.equal(6);
    expect(await nrtVault.activePrincipal()).to.equal(dep6);
    await nrtVault.connect(user1).withdraw(dep6, user1.address);
    await assertPrincipalConservationInvariants(nrtVault, nrt);

    // 6-decimal USDC-style token
    const decRef = ethers.keccak256(ethers.toUtf8Bytes("usdc6-1"));
    await (
      await factory.connect(user1).deploySavingsVault(
        decRef,
        await usdc6.getAddress(),
        "USDC6 Style",
        0,
        0,
        0,
        true,
        0,
        0,
        0,
      )
    ).wait();
    const decVault = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(decRef));
    await usdc6.connect(user1).approve(await decVault.getAddress(), dep6);
    await decVault.connect(user1).deposit(dep6);
    expect(await decVault.assetDecimals()).to.equal(6);
    await decVault.connect(user1).withdraw(ethers.parseUnits("25.5", 6), user1.address);
    expect(await decVault.activePrincipal()).to.equal(ethers.parseUnits("100", 6));
    await assertPrincipalConservationInvariants(decVault, usdc6);
  });

  it("blocks reentrancy across withdraw, withdrawTranche, emergencyExit, and deposit", async function () {
    const [, user1] = await ethers.getSigners();
    const SavingsVault = await ethers.getContractFactory("SavingsVault");
    const impl = await SavingsVault.deploy();
    await impl.waitForDeployment();
    const { chainId } = await ethers.provider.getNetwork();

    const Reent = await ethers.getContractFactory("ReentrantTestToken");
    const reent = await Reent.deploy(user1.address);
    await reent.waitForDeployment();

    const Factory = await ethers.getContractFactory("SavingsVaultFactory");
    const factory = await Factory.deploy(
      await impl.getAddress(),
      [await reent.getAddress()],
      [chainId],
    );
    await factory.waitForDeployment();

    const ref = ethers.keccak256(ethers.toUtf8Bytes("reent-all"));
    await (
      await factory.connect(user1).deploySavingsVault(
        ref,
        await reent.getAddress(),
        "Reent All",
        0,
        0,
        0,
        true,
        0,
        0,
        0,
      )
    ).wait();
    const vault = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(ref));
    const dep = ethers.parseUnits("50", 18);
    await reent.connect(user1).approve(await vault.getAddress(), ethers.MaxUint256);
    await vault.connect(user1).deposit(dep);

    // Transfer vault ownership to ReentrantTestToken so the reentrant callback passes `onlyOwner`
    // and is specifically blocked by `ReentrancyGuardUpgradeable` ("ReentrancyGuard: reentrant call").
    await vault.connect(user1).transferOwnership(await reent.getAddress());
    await reent.acceptVaultOwnership(await vault.getAddress());
    await reent.connect(user1).transfer(await reent.getAddress(), ethers.parseUnits("20", 18));
    const approveData = reent.interface.encodeFunctionData("approve", [await vault.getAddress(), ethers.MaxUint256]);
    await reent.executeAsOwner(await reent.getAddress(), approveData);

    for (const mode of [0, 1, 2, 3]) {
      await reent.configureAttackMode(await vault.getAddress(), true, mode);
      let callData: string;
      if (mode === 0) {
        callData = vault.interface.encodeFunctionData("withdraw", [ethers.parseUnits("5", 18), user1.address]);
      } else if (mode === 1) {
        callData = vault.interface.encodeFunctionData("withdrawTranche", [0, ethers.parseUnits("5", 18), user1.address]);
      } else if (mode === 2) {
        callData = vault.interface.encodeFunctionData("emergencyExit", [user1.address]);
      } else {
        callData = vault.interface.encodeFunctionData("deposit", [ethers.parseUnits("5", 18)]);
      }
      await expect(
        reent.executeAsOwner(await vault.getAddress(), callData),
      ).to.be.revertedWith("ReentrancyGuard: reentrant call");
      expect(await vault.activePrincipal()).to.equal(dep);
      expect(await reent.balanceOf(await vault.getAddress())).to.equal(dep);
    }
    await assertPrincipalConservationInvariants(vault, reent);
  });

  it("enforces timelock boundary conditions and blocks unauthorized ownership/factory attacks", async function () {
    const { deployer, user1, attacker, token, factory } = await deployBaseStack();
    const now = await latestTimestamp();
    const maturity = BigInt(now + 10000);
    const ref = ethers.keccak256(ethers.toUtf8Bytes("boundary-1"));

    await (
      await factory.connect(user1).deploySavingsVault(
        ref,
        await token.getAddress(),
        "Boundary Vault",
        1, // VAULT_MATURITY
        maturity,
        0,
        false, // allowDepositsAfterLock = false
        3, // MONTHLY
        ethers.parseUnits("25", 18),
        0,
      )
    ).wait();

    const vaultAddr = await factory.deploymentByRef(ref);
    const vault = await ethers.getContractAt("SavingsVault", vaultAddr);

    // Deployment configuration & ownership verification
    expect(await factory.isLegitimateVault(vaultAddr)).to.equal(true);
    expect(await vault.factory()).to.equal(await factory.getAddress());
    expect(await vault.owner()).to.equal(user1.address);
    expect(await vault.allocationStrategy()).to.equal("idle");
    const sched = await vault.schedule();
    expect(sched.cadence).to.equal(3n);
    expect(sched.intervalSeconds).to.equal(BigInt(30 * 86400));

    // Factory owner (deployer) CANNOT pause, withdraw, extendMaturity, or close user's vault
    await expect(vault.connect(deployer).pause()).to.be.revert(ethers);
    await expect(vault.connect(deployer).extendMaturity(maturity + 100n)).to.be.revert(ethers);
    await expect(vault.connect(deployer).emergencyExit(deployer.address)).to.be.revert(ethers);

    // Attacker cannot accept pending ownership
    await vault.connect(user1).transferOwnership(deployer.address);
    await expect(vault.connect(attacker).acceptOwnership()).to.be.revert(ethers);
    // Cancel pending transfer back to user1
    await vault.connect(user1).transferOwnership(user1.address);

    // Factory rejects zero deploymentRef and EOA asset/implementation
    await expect(
      factory.connect(user1).deploySavingsVault(
        ethers.ZeroHash,
        await token.getAddress(),
        "Zero Ref",
        0,
        0,
        0,
        true,
        0,
        0,
        0,
      ),
    ).to.be.revertedWithCustomError(factory, "DuplicateDeploymentRef");
    await expect(
      factory.connect(deployer).setSupportedAsset(attacker.address, true),
    ).to.be.revertedWithCustomError(factory, "InvalidAddress");

    // First deposit succeeds, second blocked by allowDepositsAfterLock == false
    const dep = ethers.parseUnits("25", 18);
    await token.connect(user1).approve(vaultAddr, dep * 2n);
    await vault.connect(user1).deposit(dep);
    await expect(vault.connect(user1).deposit(dep)).to.be.revertedWithCustomError(
      vault,
      "DepositsLocked",
    );

    // Exact maturity boundary: locked at maturity - 1, unlocked at >= maturity
    const cur = BigInt(await latestTimestamp());
    if (cur < maturity - 2n) {
      await increaseTime(Number(maturity - 2n - cur));
    }
    expect(await vault.withdrawableAmount()).to.equal(0n);
    // Next mined block will have timestamp == maturity - 1 (still locked)
    await expect(vault.connect(user1).withdraw(dep, user1.address)).to.be.revertedWithCustomError(
      vault,
      "VaultNotMatured",
    );

    await increaseTime(2);
    expect(await vault.withdrawableAmount()).to.equal(dep);
    await vault.connect(user1).withdraw(dep, user1.address);
    await assertPrincipalConservationInvariants(vault, token);
  });
});
