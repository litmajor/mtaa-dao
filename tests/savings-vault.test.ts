import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.create();

async function increaseTime(seconds: number) {
  await ethers.provider.send("evm_increaseTime", [seconds]);
  await ethers.provider.send("evm_mine", []);
}

async function latestTimestamp(): Promise<number> {
  const block = await ethers.provider.getBlock("latest");
  return Number(block!.timestamp);
}

async function deployStack() {
  const [deployer, user1, user2, attacker] = await ethers.getSigners();

  // Deploy standard ERC20 token via MTAAToken for testing
  const Token = await ethers.getContractFactory("MTAAToken");
  const cusd = await Token.deploy(deployer.address, deployer.address, deployer.address, deployer.address);
  await cusd.waitForDeployment();
  const unsupported = await Token.deploy(deployer.address, deployer.address, deployer.address, deployer.address);
  await unsupported.waitForDeployment();

  await cusd.transfer(user1.address, ethers.parseUnits("10000", 18));
  await cusd.transfer(user2.address, ethers.parseUnits("10000", 18));

  const SavingsVault = await ethers.getContractFactory("SavingsVault");
  const impl = await SavingsVault.deploy();
  await impl.waitForDeployment();

  const { chainId } = await ethers.provider.getNetwork();
  const Factory = await ethers.getContractFactory("SavingsVaultFactory");
  const factory = await Factory.deploy(
    await impl.getAddress(),
    [await cusd.getAddress()],
    [chainId],
  );
  await factory.waitForDeployment();

  return { deployer, user1, user2, attacker, cusd, unsupported, impl, factory, chainId };
}

describe("SavingsVault & SavingsVaultFactory", function () {
  it("prevents direct initialization of the implementation contract", async function () {
    const { impl, user1, cusd, factory } = await deployStack();
    await expect(
      impl.initialize({
        asset: await cusd.getAddress(),
        owner: user1.address,
        factory: await factory.getAddress(),
        name: "Bad Init",
        withdrawalPolicy: 0,
        vaultMaturityAt: 0,
        defaultLockDuration: 0,
        allowDepositsAfterLock: true,
        cadence: 0,
        targetContributionAmount: 0,
        customIntervalSeconds: 0,
      }),
    ).to.be.revert(ethers);
  });

  it("rejects unsupported assets, duplicate deploymentRef, and zero-value deposits", async function () {
    const { factory, user1, cusd, unsupported } = await deployStack();
    const ref = ethers.keccak256(ethers.toUtf8Bytes("vault-ref-1"));

    await expect(
      factory.connect(user1).deploySavingsVault(
        ref,
        await unsupported.getAddress(),
        "Unsupported",
        0,
        0,
        0,
        true,
        0,
        0,
        0,
      ),
    ).to.be.revertedWithCustomError(factory, "UnsupportedAsset");

    const tx = await factory.connect(user1).deploySavingsVault(
      ref,
      await cusd.getAddress(),
      "Flex Savings",
      0,
      0,
      0,
      true,
      2,
      ethers.parseUnits("100", 18),
      0,
    );
    await tx.wait();

    await expect(
      factory.connect(user1).deploySavingsVault(
        ref,
        await cusd.getAddress(),
        "Duplicate Ref",
        0,
        0,
        0,
        true,
        0,
        0,
        0,
      ),
    ).to.be.revertedWithCustomError(factory, "DuplicateDeploymentRef");

    const vaultAddr = await factory.deploymentByRef(ref);
    const vault = await ethers.getContractAt("SavingsVault", vaultAddr);
    await expect(vault.connect(user1).deposit(0)).to.be.revertedWithCustomError(vault, "ZeroAmount");
  });

  it("supports flexible deposits, partial withdrawals, and rejects unauthorized callers", async function () {
    const { factory, user1, attacker, cusd } = await deployStack();
    const ref = ethers.keccak256(ethers.toUtf8Bytes("flex-1"));
    await (
      await factory.connect(user1).deploySavingsVault(
        ref,
        await cusd.getAddress(),
        "My Flexible Vault",
        0, // FLEXIBLE
        0,
        0,
        true,
        2, // WEEKLY
        ethers.parseUnits("50", 18),
        0,
      )
    ).wait();

    const vault = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(ref));
    const depAmount = ethers.parseUnits("200", 18);
    await cusd.connect(user1).approve(await vault.getAddress(), depAmount);
    await vault.connect(user1).deposit(depAmount);

    expect(await vault.activePrincipal()).to.equal(depAmount);
    expect(await vault.withdrawableAmount()).to.equal(depAmount);
    expect(await vault.allocationStrategy()).to.equal("idle");

    // Unauthorized withdrawal & pause blocked
    await expect(
      vault.connect(attacker).withdraw(ethers.parseUnits("10", 18), attacker.address),
    ).to.be.revertedWithCustomError(vault, "OwnableUnauthorizedAccount");
    await expect(vault.connect(attacker).pause()).to.be.revertedWithCustomError(
      vault,
      "OwnableUnauthorizedAccount",
    );

    // Partial withdrawal
    const part = ethers.parseUnits("75", 18);
    await vault.connect(user1).withdraw(part, user1.address);
    expect(await vault.activePrincipal()).to.equal(ethers.parseUnits("125", 18));
    expect(await vault.withdrawableAmount()).to.equal(ethers.parseUnits("125", 18));
  });

  it("enforces vault-level maturity and post-lock deposit restriction on-chain", async function () {
    const { factory, user1, cusd } = await deployStack();
    const latest = await ethers.provider.getBlock("latest");
    const maturity = BigInt(latest!.timestamp) + 30n * 86400n;
    const ref = ethers.keccak256(ethers.toUtf8Bytes("vault-maturity-1"));

    await (
      await factory.connect(user1).deploySavingsVault(
        ref,
        await cusd.getAddress(),
        "December Lock",
        1, // VAULT_MATURITY
        maturity,
        0,
        false, // allowDepositsAfterLock = false
        3, // MONTHLY
        ethers.parseUnits("100", 18),
        0,
      )
    ).wait();

    const vault = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(ref));
    const dep1 = ethers.parseUnits("100", 18);
    await cusd.connect(user1).approve(await vault.getAddress(), dep1 * 2n);
    await vault.connect(user1).deposit(dep1);

    // Second deposit blocked when allowDepositsAfterLock == false
    await expect(vault.connect(user1).deposit(dep1)).to.be.revertedWithCustomError(
      vault,
      "DepositsLocked",
    );

    // Early withdrawal & emergencyExit blocked before maturity
    expect(await vault.withdrawableAmount()).to.equal(0n);
    await expect(
      vault.connect(user1).withdraw(dep1, user1.address),
    ).to.be.revertedWithCustomError(vault, "VaultNotMatured");
    await expect(
      vault.connect(user1).emergencyExit(user1.address),
    ).to.be.revertedWithCustomError(vault, "VaultNotMatured");

    // Advance past maturity
    await increaseTime(31 * 86400);
    expect(await vault.withdrawableAmount()).to.equal(dep1);
    await vault.connect(user1).withdraw(dep1, user1.address);
    expect(await vault.activePrincipal()).to.equal(0n);
  });

  it("enforces deposit-level maturity tranches independently with partial withdrawals", async function () {
    const { factory, user1, cusd } = await deployStack();
    const lockDuration = 60n * 86400n; // 60 days per deposit
    const ref = ethers.keccak256(ethers.toUtf8Bytes("deposit-maturity-1"));

    await (
      await factory.connect(user1).deploySavingsVault(
        ref,
        await cusd.getAddress(),
        "Rolling Tranches",
        2, // DEPOSIT_MATURITY
        0,
        lockDuration,
        true,
        3,
        ethers.parseUnits("100", 18),
        0,
      )
    ).wait();

    const vault = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(ref));
    const amt1 = ethers.parseUnits("100", 18);
    const amt2 = ethers.parseUnits("150", 18);
    await cusd.connect(user1).approve(await vault.getAddress(), amt1 + amt2);

    // Tranche 0 at t=0
    await vault.connect(user1).deposit(amt1);
    // Tranche 1 at t=+40 days
    await increaseTime(40 * 86400);
    await vault.connect(user1).deposit(amt2);

    // Advance +25 days (t=65 days): Tranche 0 matured, Tranche 1 still locked (needs 100 days)
    await increaseTime(25 * 86400);
    expect(await vault.withdrawableAmount()).to.equal(amt1);

    // Cannot withdraw immature tranche 1 directly
    await expect(
      vault.connect(user1).withdrawTranche(1, ethers.parseUnits("10", 18), user1.address),
    ).to.be.revertedWithCustomError(vault, "TrancheNotMatured");

    // Cannot withdraw more than matured tranche 0 via FIFO withdraw
    await expect(
      vault.connect(user1).withdraw(amt1 + 1n, user1.address),
    ).to.be.revertedWithCustomError(vault, "InsufficientAvailableBalance");

    // Partial withdraw 40 from Tranche 0, then remaining 60 via FIFO
    await vault.connect(user1).withdrawTranche(0, ethers.parseUnits("40", 18), user1.address);
    expect(await vault.withdrawableAmount()).to.equal(ethers.parseUnits("60", 18));
    await vault.connect(user1).withdraw(ethers.parseUnits("60", 18), user1.address);
    expect(await vault.activePrincipal()).to.equal(amt2);
  });

  it("reports 0 withdrawable when paused and supports emergencyExit for eligible principal", async function () {
    const { factory, user1, cusd } = await deployStack();
    const ref = ethers.keccak256(ethers.toUtf8Bytes("pause-1"));
    await (
      await factory.connect(user1).deploySavingsVault(
        ref,
        await cusd.getAddress(),
        "Pause Test",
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
    const dep = ethers.parseUnits("80", 18);
    await cusd.connect(user1).approve(await vault.getAddress(), dep);
    await vault.connect(user1).deposit(dep);

    await vault.connect(user1).pause();
    expect(await vault.withdrawableAmount()).to.equal(0n);
    await expect(vault.connect(user1).withdraw(dep, user1.address)).to.be.revert(ethers);

    // Owner can still emergencyExit eligible principal when paused
    await vault.connect(user1).emergencyExit(user1.address);
    expect(await vault.activePrincipal()).to.equal(0n);
  });

  it("blocks clone initialization replay and unauthorized factory/vault admin calls", async function () {
    const { factory, user1, attacker, cusd } = await deployStack();
    const ref = ethers.keccak256(ethers.toUtf8Bytes("replay-init-1"));
    await (
      await factory.connect(user1).deploySavingsVault(
        ref,
        await cusd.getAddress(),
        "Replay Guard",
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

    await expect(
      vault.connect(attacker).initialize({
        asset: await cusd.getAddress(),
        owner: attacker.address,
        factory: await factory.getAddress(),
        name: "Hijacked",
        withdrawalPolicy: 0,
        vaultMaturityAt: 0,
        defaultLockDuration: 0,
        allowDepositsAfterLock: true,
        cadence: 0,
        targetContributionAmount: 0,
        customIntervalSeconds: 0,
      }),
    ).to.be.revert(ethers);

    await expect(factory.connect(attacker).setSupportedAsset(await cusd.getAddress(), false)).to.be.revert(ethers);
    await expect(factory.connect(attacker).setSupportedChain(1, true)).to.be.revert(ethers);
    await expect(factory.connect(attacker).setVaultImplementation(attacker.address)).to.be.revert(ethers);
    await expect(vault.connect(attacker).pause()).to.be.revert(ethers);
    await expect(vault.connect(attacker).extendMaturity(BigInt(await latestTimestamp() + 3600))).to.be.revert(ethers);
  });

  it("rejects invalid implementation and unsupported chain in SavingsVaultFactory", async function () {
    const [deployer, user1] = await ethers.getSigners();
    const Token = await ethers.getContractFactory("MTAAToken");
    const cusd = await Token.deploy(deployer.address, deployer.address, deployer.address, deployer.address);
    await cusd.waitForDeployment();

    const Factory = await ethers.getContractFactory("SavingsVaultFactory");
    await expect(
      Factory.deploy(deployer.address, [await cusd.getAddress()], []),
    ).to.be.revertedWithCustomError(Factory, "InvalidImplementation");

    const SavingsVault = await ethers.getContractFactory("SavingsVault");
    const impl = await SavingsVault.deploy();
    await impl.waitForDeployment();

    // Deploy factory configured for a different chainId (999999)
    const wrongChainFactory = await Factory.deploy(
      await impl.getAddress(),
      [await cusd.getAddress()],
      [999999],
    );
    await wrongChainFactory.waitForDeployment();

    const ref = ethers.keccak256(ethers.toUtf8Bytes("wrong-chain"));
    await expect(
      wrongChainFactory.connect(user1).deploySavingsVault(
        ref,
        await cusd.getAddress(),
        "Wrong Chain",
        0,
        0,
        0,
        true,
        0,
        0,
        0,
      ),
    ).to.be.revertedWithCustomError(wrongChainFactory, "UnsupportedChain");

    await expect(
      wrongChainFactory.setVaultImplementation(deployer.address),
    ).to.be.revertedWithCustomError(wrongChainFactory, "InvalidImplementation");
  });

  it("enforces maturity extension bounds and blocks emergencyExit before maturity", async function () {
    const { factory, user1, attacker, cusd } = await deployStack();
    const now = await latestTimestamp();
    const initialMat = BigInt(now + 10 * 86400);
    const ref = ethers.keccak256(ethers.toUtf8Bytes("mat-bounds-1"));

    await (
      await factory.connect(user1).deploySavingsVault(
        ref,
        await cusd.getAddress(),
        "Maturity Bounds",
        1, // VAULT_MATURITY
        initialMat,
        0,
        true,
        0,
        0,
        0,
      )
    ).wait();

    const vault = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(ref));
    const dep = ethers.parseUnits("50", 18);
    await cusd.connect(user1).approve(await vault.getAddress(), dep);
    await vault.connect(user1).deposit(dep);

    // Unauthorized extension blocked
    await expect(vault.connect(attacker).extendMaturity(initialMat + 86400n)).to.be.revert(ethers);

    // Cannot shrink maturity
    await expect(vault.connect(user1).extendMaturity(initialMat)).to.be.revertedWithCustomError(
      vault,
      "InvalidConfiguration",
    );

    // Cannot exceed MAX_LOCK_DURATION (10 years)
    const maxLock = await vault.MAX_LOCK_DURATION();
    await expect(
      vault.connect(user1).extendMaturity(BigInt(now) + maxLock + 86400n),
    ).to.be.revertedWithCustomError(vault, "InvalidConfiguration");

    // Emergency exit while paused STILL cannot bypass active maturity lock
    await vault.connect(user1).pause();
    await expect(vault.connect(user1).emergencyExit(user1.address)).to.be.revertedWithCustomError(
      vault,
      "VaultNotMatured",
    );

    // Extend maturity legitimately, advance past it, unpause, and withdraw
    const extendedMat = initialMat + 5n * 86400n;
    await vault.connect(user1).extendMaturity(extendedMat);
    expect(await vault.vaultMaturityAt()).to.equal(extendedMat);

    await increaseTime(11 * 86400);
    // Still locked because extended by 5 days
    await expect(vault.connect(user1).emergencyExit(user1.address)).to.be.revertedWithCustomError(
      vault,
      "VaultNotMatured",
    );

    await increaseTime(5 * 86400);
    expect(await vault.emergencyWithdrawableAmount()).to.equal(dep);
    await vault.connect(user1).emergencyExit(user1.address);
    expect(await vault.activePrincipal()).to.equal(0n);
  });

  it("supports 2-step ownership transfer, blocks renounceOwnership, and guards closeVault", async function () {
    const { factory, user1, user2, cusd } = await deployStack();
    const ref = ethers.keccak256(ethers.toUtf8Bytes("own-close-1"));
    await (
      await factory.connect(user1).deploySavingsVault(
        ref,
        await cusd.getAddress(),
        "Ownership Vault",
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
    const dep = ethers.parseUnits("30", 18);
    await cusd.connect(user1).approve(await vault.getAddress(), dep);
    await vault.connect(user1).deposit(dep);

    // Cannot renounce ownership
    await expect(vault.connect(user1).renounceOwnership()).to.be.revertedWithCustomError(
      vault,
      "OwnershipCannotBeRenounced",
    );

    // Cannot close vault while principal remains
    await expect(vault.connect(user1).closeVault()).to.be.revertedWithCustomError(
      vault,
      "ActivePrincipalRemaining",
    );

    // 2-step ownership transfer
    await vault.connect(user1).transferOwnership(user2.address);
    expect(await vault.owner()).to.equal(user1.address);
    await vault.connect(user2).acceptOwnership();
    expect(await vault.owner()).to.equal(user2.address);

    // New owner can withdraw and then close vault
    await vault.connect(user2).withdraw(dep, user2.address);
    await vault.connect(user2).closeVault();
    expect(await vault.isClosed()).to.equal(true);

    // Closed vault blocks new deposits
    await cusd.connect(user2).approve(await vault.getAddress(), dep);
    await expect(vault.connect(user2).deposit(dep)).to.be.revertedWithCustomError(
      vault,
      "VaultIsClosed",
    );
  });

  it("handles fee-on-transfer, failing transfer, and blocks reentrancy", async function () {
    const [deployer, user1] = await ethers.getSigners();
    const SavingsVault = await ethers.getContractFactory("SavingsVault");
    const impl = await SavingsVault.deploy();
    await impl.waitForDeployment();
    const { chainId } = await ethers.provider.getNetwork();

    const FeeToken = await ethers.getContractFactory("FeeOnTransferTestToken");
    const feeToken = await FeeToken.deploy(user1.address);
    await feeToken.waitForDeployment();

    const FailToken = await ethers.getContractFactory("FailingTransferTestToken");
    const failToken = await FailToken.deploy(user1.address);
    await failToken.waitForDeployment();

    const ReentToken = await ethers.getContractFactory("ReentrantTestToken");
    const reentToken = await ReentToken.deploy(user1.address);
    await reentToken.waitForDeployment();

    const Factory = await ethers.getContractFactory("SavingsVaultFactory");
    const factory = await Factory.deploy(
      await impl.getAddress(),
      [await feeToken.getAddress(), await failToken.getAddress(), await reentToken.getAddress()],
      [chainId],
    );
    await factory.waitForDeployment();

    // 1. Fee-on-transfer: records exact received principal so withdrawal succeeds cleanly
    const feeRef = ethers.keccak256(ethers.toUtf8Bytes("fee-1"));
    await (
      await factory.connect(user1).deploySavingsVault(
        feeRef,
        await feeToken.getAddress(),
        "Fee Vault",
        0,
        0,
        0,
        true,
        0,
        0,
        0,
      )
    ).wait();
    const feeVault = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(feeRef));
    const depAmount = ethers.parseUnits("100", 18);
    await feeToken.connect(user1).approve(await feeVault.getAddress(), depAmount);
    await feeVault.connect(user1).deposit(depAmount);
    const expectedNet = ethers.parseUnits("90", 18); // 10% fee
    expect(await feeVault.activePrincipal()).to.equal(expectedNet);
    expect(await feeToken.balanceOf(await feeVault.getAddress())).to.equal(expectedNet);
    await feeVault.connect(user1).withdraw(expectedNet, user1.address);
    expect(await feeVault.activePrincipal()).to.equal(0n);

    // 2. Failing ERC20 transfer reverts cleanly via SafeERC20
    const failRef = ethers.keccak256(ethers.toUtf8Bytes("fail-1"));
    await (
      await factory.connect(user1).deploySavingsVault(
        failRef,
        await failToken.getAddress(),
        "Fail Vault",
        0,
        0,
        0,
        true,
        0,
        0,
        0,
      )
    ).wait();
    const failVault = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(failRef));
    await failToken.connect(user1).approve(await failVault.getAddress(), depAmount);
    await failToken.setFailTransfers(true);
    await expect(failVault.connect(user1).deposit(depAmount)).to.be.revert(ethers);
    expect(await failVault.activePrincipal()).to.equal(0n);

    // 3. Reentrancy attack on withdraw is blocked by ReentrancyGuardUpgradeable
    const reentRef = ethers.keccak256(ethers.toUtf8Bytes("reent-1"));
    await (
      await factory.connect(user1).deploySavingsVault(
        reentRef,
        await reentToken.getAddress(),
        "Reent Vault",
        0,
        0,
        0,
        true,
        0,
        0,
        0,
      )
    ).wait();
    const reentVault = await ethers.getContractAt("SavingsVault", await factory.deploymentByRef(reentRef));
    await reentToken.connect(user1).approve(await reentVault.getAddress(), depAmount);
    await reentVault.connect(user1).deposit(depAmount);
    await reentToken.configureAttack(await reentVault.getAddress(), true);
    await expect(
      reentVault.connect(user1).withdraw(ethers.parseUnits("10", 18), user1.address),
    ).to.be.revert(ethers);
  });
});
