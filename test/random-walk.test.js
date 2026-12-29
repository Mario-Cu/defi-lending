// Over a thousand random operations. After each one the totals must match the positions, and at
// the end everybody has to be able to repay and leave with all their collateral.
import assert from "node:assert/strict";
import { it } from "node:test";
import { network } from "hardhat";

const SEEDS = [1, 2, 3];
const STEPS = 400;

/** mulberry32: small, and the same numbers for the same seed. */
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

for (const seed of SEEDS) {
  it(`stays consistent through ${STEPS} random operations (seed ${seed})`, async () => {
    const { ethers } = await network.create();
    const users = (await ethers.getSigners()).slice(0, 5);
    const lending = await ethers.deployContract("DeFiLending");
    const next = random(seed);
    const upTo = (n) => Math.floor(next() * n);
    const pick = (list) => list[upTo(list.length)];
    const done = {};
    const fromEvents = new Map(users.map((user) => [user.address, { collateral: 0n, debt: 0n }]));

    const operations = {
      deposit: (user) => user.deposit(upTo(500)),
      withdraw: (user) => user.withdraw(upTo(800)),
      // A bit more than allowed, so that some loans go to the limit and some are rejected
      borrow: async (user) => user.borrow(upTo(1.2 * Number((await lending.positionOf(user.runner)).maxBorrowable))),
      repay: (user) => user.repay(upTo(300)),
      liquidate: async (user) => {
        const checks = await Promise.all(users.map((target) => lending.isLiquidatable(target)));
        const targets = users.filter((_, i) => checks[i].liquidatable);
        return user.liquidate(pick(targets.length > 0 ? targets : users));
      },
      setRiskParameters: () => {
        // Generous half of the time, so that debts grow until the next change makes them too large
        const ltv = pick([9000, 1 + upTo(9000)]);
        return lending.setRiskParameters(ltv, ltv + 1 + upTo(1000), upTo(5001));
      },
    };

    const replay = ({ name, args }) => {
      if (name === "CollateralDeposited") fromEvents.get(args.user).collateral += args.amount;
      if (name === "CollateralWithdrawn") fromEvents.get(args.user).collateral -= args.amount;
      if (name === "LoanTaken") fromEvents.get(args.borrower).debt += args.amount;
      if (name === "LoanRepaid") fromEvents.get(args.borrower).debt -= args.amount;
      if (name === "PositionLiquidated") {
        fromEvents.get(args.liquidatedUser).debt -= args.debtRepaid;
        fromEvents.get(args.liquidatedUser).collateral -= args.collateralSeized;
        fromEvents.get(args.liquidator).collateral += args.collateralSeized;
      }
    };

    for (let step = 0; step < STEPS; step++) {
      const name = pick([...Object.keys(operations), "borrow", "liquidate", "liquidate"]);
      let receipt;
      try {
        const tx = await operations[name](lending.connect(pick(users)));
        receipt = await tx.wait();
      } catch (error) {
        // Only the contract's own rules may stop an operation, never an overflow or a division by zero
        assert.match(error.message, /reverted with reason string/, `${name}: ${error.message}`);
        continue;
      }
      done[name] = (done[name] ?? 0) + 1;
      receipt.logs.map((log) => lending.interface.parseLog(log)).forEach(replay);

      let collateral = 0n, debt = 0n;
      for (const user of users) {
        const position = await lending.positions(user);
        await lending.isLiquidatable(user);
        assert.deepEqual(fromEvents.get(user.address), { collateral: position.collateral, debt: position.debt }, "events tell the whole story");
        assert.ok(position.debt <= position.collateral, "debt is always covered");
        collateral += position.collateral;
        debt += position.debt;
      }
      assert.equal(await lending.totalCollateral(), collateral, `total collateral after ${name}`);
      assert.equal(await lending.totalDebt(), debt, `total debt after ${name}`);
    }

    for (const name of Object.keys(operations)) assert.ok(done[name] >= 5, `${name} ran ${done[name]} times`);

    for (const user of users) {
      const { debt, collateral } = await lending.positions(user);
      if (debt > 0n) await lending.connect(user).repay(debt);
      if (collateral > 0n) await lending.connect(user).withdraw(collateral);
    }
    assert.deepEqual([...(await lending.protocolStats())], [0n, 0n, 0n]);
  });
}
