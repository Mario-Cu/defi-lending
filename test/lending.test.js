import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { network } from "hardhat";

const { ethers } = await network.create();
const [owner, alice, keeper] = await ethers.getSigners();
const NONE = 0n, ACTIVE = 1n, LIQUIDATED = 2n;

let lending;
beforeEach(async () => {
  lending = await ethers.deployContract("DeFiLending");
});

const as = (signer) => lending.connect(signer);
const position = async (user) => {
  const { collateral, debt, status, maxBorrowable } = await lending.positionOf(user);
  return { collateral, debt, status, maxBorrowable };
};
const rejects = (promise, reason) => assert.rejects(promise, (error) => error.message.includes(reason) || assert.fail(`expected "${reason}", got: ${error.message}`));

/** Alice has 1500 of collateral and owes 600. Then the owner lowers the limits. */
async function makeAliceLiquidatable(ltv = 3000, threshold = 3500, penalty = 1000) {
  await as(alice).deposit(500);
  await as(alice).borrow(600);
  await lending.setRiskParameters(ltv, threshold, penalty);
}

describe("deposit", () => {
  it("adds the starting collateral only the first time", async () => {
    assert.deepEqual(await position(alice), { collateral: 0n, debt: 0n, status: NONE, maxBorrowable: 0n });
    await as(alice).deposit(500);
    assert.deepEqual(await position(alice), { collateral: 1500n, debt: 0n, status: ACTIVE, maxBorrowable: 1125n });
    await as(alice).deposit(500);
    assert.equal((await position(alice)).collateral, 2000n);
    assert.equal(await lending.totalCollateral(), 2000n);
  });

  it("rejects zero", async () => {
    await rejects(as(alice).deposit(0), "Amount must be greater than zero");
  });

  it("does not let one account block the others with a huge deposit", async () => {
    const max = await lending.MAX_COLLATERAL();
    await rejects(as(alice).deposit(ethers.MaxUint256), "Deposit is too large");
    await rejects(as(alice).deposit(max), "Deposit is too large"); // the starting collateral counts too
    await as(alice).deposit(max - 1000n);
    await rejects(as(alice).deposit(1), "Deposit is too large");
    await as(keeper).deposit(500);
    assert.equal(await lending.totalCollateral(), max + 1500n);
    assert.equal((await position(alice)).maxBorrowable, (max * 7500n) / 10000n);
  });
});

describe("borrow", () => {
  it("lends up to the loan-to-value limit and not one unit more", async () => {
    await as(alice).deposit(500);
    await as(alice).borrow(800);
    assert.deepEqual(await position(alice), { collateral: 1500n, debt: 800n, status: ACTIVE, maxBorrowable: 325n });
    await rejects(as(alice).borrow(326), "Loan exceeds the loan-to-value limit");
    await as(alice).borrow(325);
    assert.equal((await position(alice)).maxBorrowable, 0n);
    assert.equal(await lending.totalDebt(), 1125n);
  });

  it("works on the starting collateral alone", async () => {
    await as(alice).borrow(750);
    assert.deepEqual(await position(alice), { collateral: 1000n, debt: 750n, status: ACTIVE, maxBorrowable: 0n });
  });

  it("rejects zero, and amounts that would overflow", async () => {
    await rejects(as(alice).borrow(0), "Amount must be greater than zero");
    await as(alice).borrow(1);
    await rejects(as(alice).borrow(ethers.MaxUint256), "Loan exceeds the loan-to-value limit");
  });

  it("needs exactly the collateral that collateralNeeded says", async () => {
    // 100 / 75 % = 133.33: 133 is not enough
    assert.equal(await lending.collateralNeeded(100), 134n);
    await as(alice).deposit(1);
    await as(alice).withdraw(1001 - 134);
    await as(alice).borrow(100);
    await rejects(as(alice).withdraw(1), "Remaining collateral would not cover the debt");
  });
});

describe("repay", () => {
  it("reduces the debt and ignores anything above it", async () => {
    await as(alice).deposit(500);
    await as(alice).borrow(800);
    await as(alice).repay(200);
    assert.equal((await position(alice)).debt, 600n);
    await as(alice).repay(10_000);
    assert.equal((await position(alice)).debt, 0n);
    assert.equal(await lending.totalDebt(), 0n);
  });

  it("rejects zero, and accounts without debt", async () => {
    await rejects(as(alice).repay(1), "There is no debt to repay");
    await rejects(as(alice).repay(0), "Amount must be greater than zero");
  });
});

describe("withdraw", () => {
  it("keeps the debt covered", async () => {
    await as(alice).deposit(500);
    await as(alice).borrow(600);
    // 600 / 75 % = 800 has to stay
    await rejects(as(alice).withdraw(701), "Remaining collateral would not cover the debt");
    await as(alice).withdraw(700);
    assert.deepEqual(await position(alice), { collateral: 800n, debt: 600n, status: ACTIVE, maxBorrowable: 0n });
  });

  it("cannot make a position liquidatable", async () => {
    await as(alice).deposit(500);
    await as(alice).borrow(600);
    await as(alice).withdraw(700);
    assert.equal((await lending.isLiquidatable(alice)).liquidatable, false);
  });

  it("gives everything back when there is no debt", async () => {
    await as(alice).deposit(500);
    await as(alice).withdraw(1500);
    assert.equal(await lending.totalCollateral(), 0n);
    await rejects(as(alice).withdraw(1), "Not enough collateral");
    await as(alice).deposit(5);
    assert.equal((await position(alice)).collateral, 5n); // no second starting collateral
  });

  it("rejects zero, and accounts that never took part", async () => {
    await rejects(as(alice).withdraw(0), "Amount must be greater than zero");
    await rejects(as(alice).withdraw(1), "Not enough collateral");
  });
});

describe("liquidate", () => {
  it("rejects healthy positions, empty ones and your own", async () => {
    await as(alice).deposit(500);
    await as(alice).borrow(600);
    const { liquidatable, limitUsed } = await lending.isLiquidatable(alice);
    assert.equal(liquidatable, false);
    assert.equal(limitUsed, 4705n); // 600 of 1275
    await rejects(as(keeper).liquidate(alice), "Position is not liquidatable");
    await rejects(as(keeper).liquidate(owner), "Position is not liquidatable");
    await rejects(as(alice).liquidate(alice), "You cannot liquidate yourself");
  });

  it("starts one unit above the threshold", async () => {
    await as(alice).borrow(500);
    await lending.setRiskParameters(4000, 5000, 1000); // limit: exactly 500
    assert.deepEqual([...(await lending.isLiquidatable(alice))], [false, 10000n]);
    await lending.setRiskParameters(4000, 4999, 1000); // limit: 499.9
    assert.deepEqual([...(await lending.isLiquidatable(alice))], [true, 10002n]);
  });

  it("closes the debt and moves the collateral, plus the penalty, to the liquidator", async () => {
    await makeAliceLiquidatable();
    await as(keeper).liquidate(alice);
    assert.deepEqual(await position(alice), { collateral: 840n, debt: 0n, status: LIQUIDATED, maxBorrowable: 252n });
    assert.equal((await position(keeper)).collateral, 1660n); // 1000 to start with + 600 + 10 %
    assert.equal(await lending.totalDebt(), 0n);
  });

  it("never takes more collateral than there is", async () => {
    await makeAliceLiquidatable(1000, 2000, 5000);
    await as(alice).repay(1);
    await as(alice).repay(1);
    await lending.setRiskParameters(1000, 2000, 5000);
    await as(keeper).liquidate(alice);
    assert.equal((await position(alice)).collateral, 1500n - 897n);

    // Now one where debt + penalty is above the collateral
    await lending.setRiskParameters(9000, 9500, 5000);
    await as(owner).borrow(900);
    await lending.setRiskParameters(1000, 2000, 5000);
    await as(keeper).liquidate(owner);
    assert.equal((await position(owner)).collateral, 0n);
  });

  it("keeps the total collateral equal to the sum of the positions", async () => {
    await makeAliceLiquidatable();
    await as(keeper).liquidate(alice);
    assert.equal(await lending.totalCollateral(), 840n + 1660n);
    // With a wrong total, the last one to leave could not take their collateral out
    await as(alice).withdraw(840);
    await as(keeper).withdraw(1660);
    assert.equal(await lending.totalCollateral(), 0n);
  });

  it("lets the liquidated user withdraw what is left", async () => {
    await makeAliceLiquidatable();
    await as(keeper).liquidate(alice);
    await as(alice).withdraw(840);
    assert.deepEqual(await position(alice), { collateral: 0n, debt: 0n, status: LIQUIDATED, maxBorrowable: 0n });
  });

  it("lets the liquidated user start again, without a second starting collateral", async () => {
    await makeAliceLiquidatable();
    await as(keeper).liquidate(alice);
    await as(alice).borrow(252);
    assert.deepEqual(await position(alice), { collateral: 840n, debt: 252n, status: ACTIVE, maxBorrowable: 0n });
    await as(alice).deposit(100);
    assert.equal((await position(alice)).collateral, 940n);
  });

  it("can check positions whose limit rounds down to zero", async () => {
    await as(alice).borrow(1);
    await as(alice).withdraw(998); // 2 of collateral, 1 of debt
    await lending.setRiskParameters(1, 2, 0);
    assert.equal((await lending.isLiquidatable(alice)).liquidatable, true);
    await as(keeper).liquidate(alice);
    assert.equal((await position(alice)).debt, 0n);
  });
});

describe("owner", () => {
  it("is the only one who can change the limits", async () => {
    await rejects(as(alice).setRiskParameters(6000, 7500, 500), "Only the owner can do this");
    await lending.setRiskParameters(6000, 7500, 500);
    assert.deepEqual([...(await lending.riskParameters())], [6000n, 7500n, 500n]);
  });

  it("cannot set limits that make no sense", async () => {
    await rejects(lending.setRiskParameters(0, 7500, 500), "Loan-to-value must be greater than zero");
    await rejects(lending.setRiskParameters(7500, 7500, 500), "Threshold must be above the loan-to-value");
    await rejects(lending.setRiskParameters(7500, 10001, 500), "Threshold cannot exceed 100%");
    await rejects(lending.setRiskParameters(6000, 7500, 5001), "Penalty cannot exceed 50%");
  });

  it("can hand over the contract", async () => {
    await rejects(as(alice).transferOwnership(alice), "Only the owner can do this");
    await rejects(lending.transferOwnership(ethers.ZeroAddress), "New owner cannot be the zero address");
    await lending.transferOwnership(alice);
    await rejects(lending.setRiskParameters(6000, 7500, 500), "Only the owner can do this");
    await as(alice).setRiskParameters(6000, 7500, 500);
  });
});

it("reports the totals of the protocol", async () => {
  assert.deepEqual([...(await lending.protocolStats())], [0n, 0n, 0n]);
  await as(alice).deposit(500);
  await as(alice).borrow(600);
  assert.deepEqual([...(await lending.protocolStats())], [1500n, 600n, 4000n]);
});
