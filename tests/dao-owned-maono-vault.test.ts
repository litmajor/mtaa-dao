import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.create();

async function increaseTime(seconds: number) {
  await ethers.provider.send("evm_increaseTime", [seconds]);
  await ethers.provider.send("evm_mine", []);
}

async function deployCanonicalChamaTreasury(
  implAddr: string,
  chamaReg: any,
  name: string,
  daoIdStr: string,
  signers: string[],
  signerNames: string[],
  threshold: number,
  stablecoinAddr: string,
  registryAddr: string,
) {
  const cloneAddr = await chamaReg.cloneTreasury.staticCall(implAddr);
  await (await chamaReg.cloneTreasury(implAddr)).wait();
  const treasury = await ethers.getContractAt("ChamaTreasury", cloneAddr);
  await (
    await treasury.initialize({
      chamaName: name,
      daoId: daoIdStr,
      signers,
      signerNames,
      threshold,
      stablecoin: stablecoinAddr,
      registry: registryAddr,
      smallTransferLimit: ethers.parseUnits("1000", 18),
      smallTransferDelay: 3600,
      largeTransferDelay: 7200,
    })
  ).wait();
  return treasury;
}

async function deployCanonicalDaoStack() {
  const [
    deployer,
    curator,
    guardian,
    signer1,
    signer2,
    signer3,
    signer4,
    dao2Signer1,
    dao2Signer2,
    dao2Signer3,
    personalUser,
    attacker,
    platformTreasury,
  ] = await ethers.getSigners();
  const net = await ethers.provider.getNetwork();
  const chainId = net.chainId;

  const Mtaa = await ethers.getContractFactory("MTAAToken");
  const mtaa = await Mtaa.deploy(deployer.address, deployer.address, deployer.address, deployer.address);
  await mtaa.waitForDeployment();

  const Asset = await ethers.getContractFactory("NonStandardDecimalsTestToken");
  const cusd = await Asset.deploy(deployer.address, 18);
  await cusd.waitForDeployment();

  const ChamaReg = await ethers.getContractFactory("MockChamaPlatformRegistry");
  const chamaReg = await ChamaReg.deploy(platformTreasury.address);
  await chamaReg.waitForDeployment();

  const ChamaTreasury = await ethers.getContractFactory("ChamaTreasury");
  const chamaImpl = await ChamaTreasury.deploy();
  await chamaImpl.waitForDeployment();

  const chamaTreasury1 = await deployCanonicalChamaTreasury(
    await chamaImpl.getAddress(),
    chamaReg,
    "Chama One",
    "dao-chama-1",
    [signer1.address, signer2.address, signer3.address],
    ["S1", "S2", "S3"],
    2,
    await cusd.getAddress(),
    await chamaReg.getAddress(),
  );

  const chamaTreasury2 = await deployCanonicalChamaTreasury(
    await chamaImpl.getAddress(),
    chamaReg,
    "Chama Two",
    "dao-chama-2",
    [dao2Signer1.address, dao2Signer2.address, dao2Signer3.address],
    ["D2S1", "D2S2", "D2S3"],
    2,
    await cusd.getAddress(),
    await chamaReg.getAddress(),
  );

  await cusd.transfer(personalUser.address, ethers.parseUnits("2000", 18));
  await cusd.transfer(await chamaTreasury1.getAddress(), ethers.parseUnits("5000", 18));
  await cusd.transfer(await chamaTreasury2.getAddress(), ethers.parseUnits("5000", 18));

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
    platformTreasury.address,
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

  const Controller = await ethers.getContractFactory("DaoVaultController");
  const controller1 = await Controller.deploy(await chamaTreasury1.getAddress());
  await controller1.waitForDeployment();

  const controller2 = await Controller.deploy(await chamaTreasury2.getAddress());
  await controller2.waitForDeployment();

  return {
    deployer,
    curator,
    guardian,
    signer1,
    signer2,
    signer3,
    signer4,
    dao2Signer1,
    dao2Signer2,
    personalUser,
    attacker,
    chamaTreasury1,
    chamaTreasury2,
    chainId,
    cusd,
    factory,
    registry,
    manager,
    daoId1: ethers.keccak256(ethers.toUtf8Bytes("dao-chama-1")),
    daoId2: ethers.keccak256(ethers.toUtf8Bytes("dao-chama-2")),
    controller1,
    controller2,
  };
}

describe("DAO-Owned MaonoVault — Canonical ChamaTreasury Authority", function () {
  it("enforces canonical ChamaTreasury controller binding and rejects EOA/mismatched deployments", async function () {
    const {
      signer1,
      signer2,
      personalUser,
      attacker,
      chamaTreasury1,
      chamaTreasury2,
      cusd,
      factory,
      daoId1,
      controller1,
    } = await deployCanonicalDaoStack();

    // Personal regression
    await (await factory.connect(personalUser).deployVault(await cusd.getAddress(), "Personal", "pMV", 3)).wait();
    const personalVault = await ethers.getContractAt("MaonoVault", (await factory.getUserVaults(personalUser.address))[0]);
    expect(await personalVault.ownershipType()).to.equal(0n);

    // EOA cannot be daoOwner
    const ref1 = ethers.keccak256(ethers.toUtf8Bytes("CANON_1"));
    await expect(
      factory.connect(attacker).deployDaoVault(
        await cusd.getAddress(),
        "Bad EOA",
        "bMV",
        3,
        attacker.address,
        daoId1,
        await chamaTreasury1.getAddress(),
        ref1,
      ),
    ).to.be.revertedWithCustomError(factory, "DaoOwnerMustBeContract");

    // Controller bound to wrong treasury rejected
    const Controller = await ethers.getContractFactory("DaoVaultController");
    const wrongCtrl = await Controller.deploy(await chamaTreasury2.getAddress());
    await wrongCtrl.waitForDeployment();
    await wrongCtrl
      .connect((await ethers.getSigners())[7])
      .proposeDeployVault(await factory.getAddress(), await cusd.getAddress(), "X", "X", 3, ref1);
    await wrongCtrl.connect((await ethers.getSigners())[8]).confirmAction(1n);
    // Cannot deploy using wrong daoId/treasury even if controller2 calls factory with mismatched params
    await expect(
      factory.connect(attacker).deployDaoVault(
        await cusd.getAddress(),
        "X",
        "X",
        3,
        await wrongCtrl.getAddress(),
        daoId1,
        await chamaTreasury1.getAddress(),
        ref1,
      ),
    ).to.be.revertedWithCustomError(factory, "UnauthorizedDaoDeployment");

    // Canonical deployment via controller1
    await controller1
      .connect(signer1)
      .proposeDeployVault(await factory.getAddress(), await cusd.getAddress(), "Chama Yield", "cMV", 3, ref1);
    await expect(controller1.connect(signer1).executeAction(1n)).to.be.revertedWithCustomError(
      controller1,
      "InsufficientConfirmations",
    );
    await controller1.connect(signer2).confirmAction(1n);
    await controller1.connect(signer1).executeAction(1n);

    const daoVault = await ethers.getContractAt("MaonoVault", await factory.daoDeploymentByRef(ref1));
    expect(await daoVault.owner()).to.equal(await controller1.getAddress());
    expect(await daoVault.beneficiaryTreasury()).to.equal(await chamaTreasury1.getAddress());
    expect(await daoVault.beneficiaryDaoId()).to.equal(daoId1);

    // Replay rejected
    await controller1
      .connect(signer1)
      .proposeDeployVault(await factory.getAddress(), await cusd.getAddress(), "Replay", "rMV", 3, ref1);
    await controller1.connect(signer2).confirmAction(2n);
    await expect(controller1.connect(signer1).executeAction(2n)).to.be.revertedWithCustomError(
      factory,
      "DuplicateDeploymentRef",
    );
  });

  it("propagates ChamaTreasury signer rotation, threshold updates, and epoch invalidation live to DaoVaultController", async function () {
    const {
      signer1,
      signer2,
      signer3,
      signer4,
      chamaTreasury1,
      cusd,
      factory,
      controller1,
    } = await deployCanonicalDaoStack();

    const ref = ethers.keccak256(ethers.toUtf8Bytes("ROTATION_1"));
    await controller1
      .connect(signer1)
      .proposeDeployVault(await factory.getAddress(), await cusd.getAddress(), "Chama Yield", "cMV", 3, ref);
    await controller1.connect(signer2).confirmAction(1n);
    await controller1.connect(signer1).executeAction(1n);
    const daoVault = await ethers.getContractAt("MaonoVault", await factory.daoDeploymentByRef(ref));

    // Create a pending controller proposal in epoch 0 (confirmed by signer1 + signer2)
    await controller1.connect(signer1).proposePauseVault(await daoVault.getAddress());
    await controller1.connect(signer2).confirmAction(2n);

    // Rotate signers in canonical ChamaTreasury: remove signer3 & add signer4, then change threshold to 3
    // 1. Add signer4 via ChamaTreasury admin proposal (action 0 = ADD_SIGNER)
    await chamaTreasury1.connect(signer1).proposeAdmin(0, signer4.address, ethers.ZeroAddress, 0, 0, 0, "S4");
    await chamaTreasury1.connect(signer2).confirmProposal(0);
    await increaseTime(7201);
    await chamaTreasury1.connect(signer1).executeProposal(0);

    // Pending controller action #2 from old epoch MUST now fail with StaleProposalEpoch
    await expect(controller1.connect(signer1).executeAction(2n)).to.be.revertedWithCustomError(
      controller1,
      "StaleProposalEpoch",
    );

    // Newly added signer4 is immediately recognized by DaoVaultController
    expect(await controller1.isCanonicalSigner(signer4.address)).to.equal(true);

    // 2. Remove signer1 via ChamaTreasury admin proposal (action 1 = REMOVE_SIGNER)
    // Wait: we have 4 signers (S1, S2, S3, S4) and threshold 2 (<= 4 - 2), so REMOVE_SIGNER(S1) succeeds -> 3 signers left
    await chamaTreasury1.connect(signer2).proposeAdmin(1, signer1.address, ethers.ZeroAddress, 0, 0, 0, "");
    await chamaTreasury1.connect(signer4).confirmProposal(1);
    await increaseTime(7201);
    await chamaTreasury1.connect(signer2).executeProposal(1);

    // Removed signer1 can no longer propose, confirm, execute, or sweep on DaoVaultController
    await expect(controller1.connect(signer1).proposePauseVault(await daoVault.getAddress())).to.be.revertedWithCustomError(
      controller1,
      "NotCanonicalTreasurySigner",
    );
    await expect(controller1.connect(signer1).sweepIdleToTreasury(await cusd.getAddress())).to.be.revertedWithCustomError(
      controller1,
      "NotCanonicalTreasurySigner",
    );

    // 3. Add another signer (deployer) so 4 signers exist, then raise canonical threshold to 3 (action 3 = SET_THRESHOLD)
    await chamaTreasury1.connect(signer2).proposeAdmin(0, (await ethers.getSigners())[0].address, ethers.ZeroAddress, 0, 0, 0, "S5");
    await chamaTreasury1.connect(signer3).confirmProposal(2);
    await increaseTime(7201);
    await chamaTreasury1.connect(signer2).executeProposal(2);

    await chamaTreasury1.connect(signer2).proposeAdmin(3, ethers.ZeroAddress, ethers.ZeroAddress, 3, 0, 0, "");
    await chamaTreasury1.connect(signer3).confirmProposal(3);
    await increaseTime(7201);
    await chamaTreasury1.connect(signer2).executeProposal(3);
    expect(await controller1.canonicalThreshold()).to.equal(3n);

    // Controller action now requires 3 canonical confirmations (2 is insufficient)
    await controller1.connect(signer2).proposePauseVault(await daoVault.getAddress());
    await controller1.connect(signer3).confirmAction(3n);
    await expect(controller1.connect(signer2).executeAction(3n)).to.be.revertedWithCustomError(
      controller1,
      "InsufficientConfirmations",
    );
    await controller1.connect(signer4).confirmAction(3n);
    await controller1.connect(signer2).executeAction(3n);
    expect(await daoVault.paused()).to.equal(true);
  });

  it("enforces ChamaTreasury disbursement -> controller funding -> sweep recovery -> treasury redemption", async function () {
    const {
      signer1,
      signer2,
      attacker,
      chamaTreasury1,
      cusd,
      factory,
      controller1,
    } = await deployCanonicalDaoStack();

    const ref = ethers.keccak256(ethers.toUtf8Bytes("FUND_CANON_1"));
    await controller1
      .connect(signer1)
      .proposeDeployVault(await factory.getAddress(), await cusd.getAddress(), "Chama Yield", "cMV", 3, ref);
    await controller1.connect(signer2).confirmAction(1n);
    await controller1.connect(signer1).executeAction(1n);
    const daoVault = await ethers.getContractAt("MaonoVault", await factory.daoDeploymentByRef(ref));

    // Activate LIVE_VAULT mode on ChamaTreasury (AdminAction.ACTIVATE_LIVE = 5)
    await chamaTreasury1.connect(signer1).proposeAdmin(5, ethers.ZeroAddress, ethers.ZeroAddress, 0, 0, 0, "");
    await chamaTreasury1.connect(signer2).confirmProposal(0);
    await increaseTime(7201);
    await chamaTreasury1.connect(signer1).executeProposal(0);

    // ChamaTreasury proposes and executes INVESTMENT disbursement (ProposalType.INVESTMENT = 2) to controller1
    const fundAmt = ethers.parseUnits("800", 18);
    await chamaTreasury1
      .connect(signer1)
      .proposeWithdrawal(await controller1.getAddress(), fundAmt, 0, "Deploy to MaonoVault", 2, 1);
    await chamaTreasury1.connect(signer2).confirmProposal(1);

    // Approved (not yet executed) treasury proposal CANNOT be used to propose/execute controller funding
    await expect(
      controller1.connect(signer1).proposeFundVault(await daoVault.getAddress(), await cusd.getAddress(), fundAmt, 1n),
    ).to.be.revertedWithCustomError(controller1, "InvalidTreasuryProposal");

    // Execute treasury proposal #1 -> transfers 800 cUSD to controller1
    await increaseTime(3601);
    await chamaTreasury1.connect(signer1).executeProposal(1);

    // Controller1 binds executed treasuryProposalId=1 to daoVault (reserves 800 cUSD in current epoch)
    await controller1.connect(signer1).proposeFundVault(await daoVault.getAddress(), await cusd.getAddress(), fundAmt, 1n);

    // Sweep safety: while FUND_VAULT #2 is active in current epoch, extra 50 cUSD can be swept,
    // but the 800 cUSD reserved for FUND_VAULT #2 CANNOT be swept by a single signer!
    await cusd.transfer(await controller1.getAddress(), ethers.parseUnits("50", 18));
    const tBeforeSweep = await cusd.balanceOf(await chamaTreasury1.getAddress());
    await controller1.connect(signer1).sweepIdleToTreasury(await cusd.getAddress());
    expect((await cusd.balanceOf(await chamaTreasury1.getAddress())) - tBeforeSweep).to.equal(ethers.parseUnits("50", 18));
    expect(await cusd.balanceOf(await controller1.getAddress())).to.equal(fundAmt);

    // Second sweep is idempotent (sweeps 0)
    await controller1.connect(signer1).sweepIdleToTreasury(await cusd.getAddress());
    expect(await cusd.balanceOf(await controller1.getAddress())).to.equal(fundAmt);

    // Confirm and execute FUND_VAULT #2 -> deposits 800 cUSD into daoVault
    await controller1.connect(signer2).confirmAction(2n);
    await controller1.connect(signer1).executeAction(2n);
    expect(await daoVault.totalAssets()).to.equal(fundAmt);

    // Reusing treasuryProposalId=1 for a duplicate deposit is rejected
    await cusd.transfer(await controller1.getAddress(), fundAmt);
    await expect(
      controller1.connect(signer1).proposeFundVault(await daoVault.getAddress(), await cusd.getAddress(), fundAmt, 1n),
    ).to.be.revertedWithCustomError(controller1, "TreasuryProposalAlreadyUsed");

    // Sweep remaining unreserved 800 cUSD back to chamaTreasury1
    const tBeforeUnreservedSweep = await cusd.balanceOf(await chamaTreasury1.getAddress());
    await controller1.connect(signer1).sweepIdleToTreasury(await cusd.getAddress());
    expect((await cusd.balanceOf(await chamaTreasury1.getAddress())) - tBeforeUnreservedSweep).to.equal(fundAmt);

    // Unauthorized redemption recipient rejected
    const shares = await daoVault.balanceOf(await controller1.getAddress());
    await expect(
      daoVault.connect(attacker).redeem(shares, attacker.address, await controller1.getAddress()),
    ).to.be.revertedWithCustomError(daoVault, "UnauthorizedDaoRedemptionRecipient");

    // Canonical redemption returns proceeds directly to chamaTreasury1
    const tBeforeRedeem = await cusd.balanceOf(await chamaTreasury1.getAddress());
    await controller1.connect(signer1).proposeRedeemToTreasury(await daoVault.getAddress(), shares);
    await controller1.connect(signer2).confirmAction(3n);
    await controller1.connect(signer1).executeAction(3n);
    expect((await cusd.balanceOf(await chamaTreasury1.getAddress())) - tBeforeRedeem).to.be.closeTo(fundAmt, 1000n);
  });
});
