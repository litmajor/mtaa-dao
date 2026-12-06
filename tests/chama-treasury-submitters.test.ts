import { expect } from "chai";
import { network } from "hardhat";

const { ethers } = await network.create();

async function deployTreasury(signerCount: number, threshold: number) {
  const accounts = await ethers.getSigners();
  const [deployer, ...signers] = accounts;
  const implementation = await (await ethers.getContractFactory("ChamaTreasury")).deploy();
  await implementation.waitForDeployment();

  const factory = await (await ethers.getContractFactory("ChamaTreasuryFactory")).deploy(
    deployer.address,
    deployer.address,
    await implementation.getAddress(),
  );
  await factory.waitForDeployment();

  const treasurySigners = signers.slice(0, signerCount);
  const names = treasurySigners.map((_, index) => `Signer ${index + 1}`);
  const daoId = `submitter-test-${signerCount}-${threshold}`;
  await factory.connect(treasurySigners[0]).deployTreasury(
    "Submitter Quorum Test",
    daoId,
    treasurySigners.map((signer) => signer.address),
    names,
    threshold,
    0,
  );

  const treasuryAddress = await factory.treasuryByDaoId(daoId);
  const treasury = await ethers.getContractAt("ChamaTreasury", treasuryAddress);
  return {
    treasury,
    treasurySigners,
    recipient: accounts[accounts.length - 1],
    module: accounts[accounts.length - 2],
  };
}

describe("ChamaTreasury submitter-excluded quorum", () => {
  it("requires the configured number of independent approvals, capped at signers minus one", async () => {
    const { treasury, treasurySigners, recipient } = await deployTreasury(3, 2);
    const [submitter, signerA, signerB] = treasurySigners;

    await treasury.connect(submitter).proposeWithdrawal(
      recipient.address,
      1n,
      0n,
      "Test payout",
      0,
      0n,
    );

    expect(await treasury.proposalRequiredApprovals(0n)).to.equal(2n);
    let proposal = await treasury.getProposal(0n);
    expect(proposal.confirmations).to.equal(0n);
    expect(proposal.status).to.equal(0n);

    await expect(treasury.connect(submitter).confirmProposal(0n))
      .to.be.revertedWithCustomError(treasury, "SubmitterCannotConfirm");

    await treasury.connect(signerA).confirmProposal(0n);
    proposal = await treasury.getProposal(0n);
    expect(proposal.confirmations).to.equal(1n);
    expect(proposal.status).to.equal(0n);

    await treasury.connect(signerB).confirmProposal(0n);
    proposal = await treasury.getProposal(0n);
    expect(proposal.confirmations).to.equal(2n);
    expect(proposal.status).to.equal(1n);
  });

  it("caps a two-signer treasury at one independent approval", async () => {
    const { treasury, treasurySigners, recipient } = await deployTreasury(2, 2);
    const [submitter, otherSigner] = treasurySigners;

    await treasury.connect(submitter).proposeWithdrawal(
      recipient.address,
      1n,
      0n,
      "Two-signer payout",
      0,
      0n,
    );

    expect(await treasury.proposalRequiredApprovals(0n)).to.equal(1n);
    await treasury.connect(otherSigner).confirmProposal(0n);
    const proposal = await treasury.getProposal(0n);
    expect(proposal.confirmations).to.equal(1n);
    expect(proposal.status).to.equal(1n);
  });

  it("keeps module-originated proposals at the configured signer threshold", async () => {
    const { treasury, treasurySigners, recipient, module } = await deployTreasury(3, 2);
    const [deployer, signerA, signerB] = treasurySigners;

    await treasury.connect(deployer).setApprovedProposer(module.address, true);
    await treasury.connect(module).proposeWithdrawalByModule(
      recipient.address,
      1n,
      0n,
      "Module payout",
      0,
      0n,
    );

    expect(await treasury.proposalRequiredApprovals(0n)).to.equal(2n);
    await treasury.connect(signerA).confirmProposal(0n);
    expect((await treasury.getProposal(0n)).status).to.equal(0n);
    await treasury.connect(signerB).confirmProposal(0n);
    expect((await treasury.getProposal(0n)).status).to.equal(1n);
  });
});
