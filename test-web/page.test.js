// Uses the page like a person would, in a real browser and against a real (local) chain.
// Needs Chrome. CHROME_PATH points to another Chromium-based browser.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, it } from "node:test";
import { chromium } from "playwright-core";
import { start } from "../scripts/serve.js";

let browser, page, app, problems;

before(async () => {
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
});
after(() => browser.close());

beforeEach(async () => {
  app = await start(0);
  page = await browser.newPage();
  problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
});
afterEach(async () => {
  await page.close();
  app.server.close();
  assert.deepEqual(problems, []);
});

const shows = (selector, text) => page.locator(selector).filter({ hasText: text }).waitFor({ timeout: 10_000 });
const operate = async (operation, amount) => {
  await page.fill("#amount", String(amount));
  await page.click(`button[value=${operation}]`);
};

it("goes from a deposit to a liquidation, and lets the user take the rest", async () => {
  await page.goto(app.url);
  await shows("#summary", "Alice has not taken part yet.");

  await operate("deposit", 500);
  await shows("#summary", "Alice has 1,500 of collateral and no debt.");
  await operate("borrow", 800);
  await shows("#message", "Borrowed 800.");
  await operate("borrow", 500);
  await shows("#message.error", "Loan exceeds the loan-to-value limit.");
  await operate("repay", 200);
  await shows("#summary", "Alice owes 600 against 1,500 of collateral.");
  await shows("#my-bar", "Can borrow up to 1,125");
  assert.equal(await page.isDisabled("#limits button"), true);

  await page.selectOption("#account", { label: "Owner" });
  await shows("#limits-note", "They apply to open positions too");
  await page.fill("[name=ltv]", "30");
  await page.fill("[name=threshold]", "35");
  await page.click("#limits button");
  await shows("#message", "Limits changed.");

  await page.selectOption("#account", { label: "Alice" });
  await shows("#summary", "Alice owes 600 against 1,500 of collateral, and can be liquidated.");
  assert.equal(await page.locator(".liquidate").count(), 0);

  await page.selectOption("#account", { label: "Keeper" });
  await shows("#summary", "Keeper has not taken part yet.");
  await page.click("text=Liquidate Alice");
  await shows("#summary", "Keeper has 1,660 of collateral and no debt.");

  await page.selectOption("#account", { label: "Alice" });
  await shows("#summary", "Alice was liquidated and keeps 840 of collateral.");
  await operate("withdraw", 840);
  await shows("#message", "Withdrew 840.");
  await shows("#totals", "0 borrowed against 1,660 of collateral.");
});

it("explains amounts it cannot use, without sending anything", async () => {
  await page.goto(app.url);
  await shows("#summary", "Alice has not taken part yet.");
  for (const amount of ["", "0", "-5", "1.5", "abc"]) {
    await operate("deposit", amount);
    await shows("#message.error", "Write a whole number above zero.");
    await page.evaluate(() => (document.getElementById("message").textContent = ""));
  }
  await operate("deposit", "9".repeat(80));
  await page.locator("#message.error").filter({ hasText: /\S/ }).waitFor();
  await shows("#summary", "Alice has not taken part yet.");
});

/** A stand-in for MetaMask: the same interface, but it signs without asking. */
function fakeWallet(index) {
  const listeners = {};
  const rpc = async (method, params = []) => {
    const response = await fetch("/rpc", { method: "POST", body: JSON.stringify({ id: 1, method, params }) });
    const { result, error } = await response.json();
    if (error) throw error;
    return result;
  };
  window.asked = [];
  window.ethereum = {
    on: (event, listener) => (listeners[event] = listener),
    async request({ method, params }) {
      window.asked.push(method);
      if (method === "eth_requestAccounts") return [(await rpc("eth_accounts"))[index]];
      if (method === "wallet_switchEthereumChain") throw { code: 4902, message: "Unknown chain" };
      if (method === "wallet_addEthereumChain") return null;
      if (method === "eth_sendTransaction" && window.reject) throw { code: 4001, message: "User rejected the request" };
      return rpc(method, params);
    },
  };
}

it("works with a wallet: adds the chain, gives it gas and sends through it", async () => {
  await page.addInitScript(fakeWallet, 7);
  await page.goto(app.url);
  await shows("#summary", "Alice has not taken part yet.");
  const rpc = (method, params) => page.evaluate(async (call) => (await (await fetch("/rpc", { method: "POST", body: JSON.stringify(call) })).json()).result, { id: 1, method, params });
  const address = (await rpc("eth_accounts", []))[7];
  await rpc("hardhat_setBalance", [address, "0x0"]);

  await page.click("#wallet");
  await shows("#account-label", "Using your wallet");
  await operate("deposit", 500);
  await shows("#message", "Deposited 500.");
  await shows("#summary", "has 1,500 of collateral and no debt.");
  const asked = await page.evaluate(() => window.asked);
  assert.ok(asked.includes("wallet_addEthereumChain") && asked.includes("eth_sendTransaction"));

  await page.evaluate(() => (window.reject = true));
  await operate("deposit", 500);
  await shows("#message.error", "Cancelled in the wallet.");
});

it("can use a contract deployed somewhere else", async () => {
  await page.addInitScript(fakeWallet, 7);
  const { contract } = await (await fetch(`${app.url}/chain.json`)).json();
  await page.goto(`${app.url}/?contract=${contract}`);
  await shows("#summary", "Connect your wallet to use this contract.");
  await page.click("#wallet");
  await operate("borrow", 750);
  await shows("#summary", "owes 750 against 1,000 of collateral.");
  assert.ok(!(await page.evaluate(() => window.asked)).includes("wallet_switchEthereumChain"));
});
