# Borrowing without a bank

A small lending protocol in Solidity: deposit collateral, borrow against it, and lose part of it if the debt goes over the limit. It comes with a web page to try it in a minute, with no wallet and no real money.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/position-dark.svg">
  <img src="docs/position-light.svg" alt="Alice has 1,500 of collateral and borrows 600. She could borrow up to 1,125 and would be liquidated above 1,275. The owner lowers the limits to 450 and 525, so her 600 can be liquidated. Keeper closes the debt and takes 660 of collateral, the debt plus 10 %. Alice keeps 840.">
</picture>

## Try it

You need Node.js 22.13 or later.

```bash
git clone https://github.com/Mario-Cu/defi-lending
cd defi-lending
npm ci
npm start      # a local chain, the contract and the page, at http://localhost:8000
```

The page comes with four test accounts. To see a liquidation:

1. As **Alice**, deposit 500 and borrow 600. The first deposit adds 1,000 units to start with.
2. As **Owner**, set the limits to 30 % and 35 %.
3. As **Keeper**, liquidate Alice.
4. As **Alice** again, withdraw what is left.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/keeper-dark.png">
  <img src="docs/keeper-light.png" width="800" alt="The page seen by Keeper, who has not taken part yet. Alice's position is over the liquidation limit and has a button to liquidate it. Bob's is at 71 % of the limit.">
</picture>

If the browser has MetaMask, the page can use it instead of the test accounts. For a copy of the contract on another network, add its address: `http://localhost:8000/?contract=0x…`

## The rules

| | Who | What the contract checks |
|---|---|---|
| `deposit` | Anyone | |
| `borrow` | Anyone | The debt stays within 75 % of the collateral |
| `withdraw` | Anyone with collateral | What stays still covers the debt, with the same 75 % |
| `repay` | Anyone with debt | Paying too much only closes the debt |
| `liquidate` | Anyone, on somebody else's position | The debt is above 85 % of the collateral |
| `setRiskParameters` | The owner | The liquidation limit stays above the borrowing limit |

The gap between 75 % and 85 % is the safety margin: nobody can borrow or withdraw their way into a liquidation.

The code is in [`contracts/DeFiLending.sol`](contracts/DeFiLending.sol), in one file and without dependencies.

## What the first version got wrong

It was coursework, checked by hand in Remix with 11 cases, and all of them passed. Going back to it with automated tests showed what they had missed:

| Problem | Now |
|---|---|
| A liquidated user could not withdraw the collateral that was left, nor anything deposited later | It is still theirs, and they can use the protocol again |
| Each liquidation lowered the total collateral, although it had only changed hands | The total is always the sum of the positions |
| One huge deposit made everybody else's deposits fail, because the total overflowed | Each position has a maximum |
| The collateral needed for a loan was rounded down, so it could fall one unit short | Rounded up |
| Checking a tiny position, or a limit of 0 %, could divide by zero | Compared without dividing, and 0 % is rejected |

`npm test` covers each rule and each of these problems. It also tries 1,200 random operations by five users: after each one that goes through, the totals must match the positions, and at the end everybody must be able to repay and leave with all their collateral. `npm run test:web` uses the page in Chrome, from the first deposit to the liquidation. CI runs both.

## What it is not

This is a teaching project, not audited and not meant for real money.

- **There are no tokens.** Amounts are units in the contract's own ledger. Nothing is paid when somebody deposits, borrows or repays, and the liquidator is taken to have paid the debt.
- **The price is fixed**, at one unit of debt per unit of collateral. That is why only the owner can make a position liquidatable, by lowering the limits. In a real protocol, a price feed does that.
- **There is no interest.**
- **The owner is trusted** and can change the limits at any moment. Real protocols add a delay or a vote.

The next useful step is to replace the ledger with ERC-20 tokens and a price feed.

MetaMask is tested through a stand-in with the same interface, not with the real extension.

## Repository

```
contracts/   the contract
scripts/     local chain and web server, README screenshots
test/        contract tests
test-web/    page tests, in a real browser
web/         the page: HTML, CSS and JavaScript, no build step
```

## Licence and credits

[MIT](LICENSE). By Mario Cobreros del Caz, from a project for the master's in Computer Engineering at the University of Valladolid, 2025/2026. The owner role and the starting balance follow an example from the course, "Banco de Favores".

Built with [Hardhat](https://hardhat.org) and [ethers](https://docs.ethers.org). The page uses the [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) typeface (SIL Open Font License).
