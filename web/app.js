import { BrowserProvider, Contract, JsonRpcSigner, getAddress, isAddress } from "./vendor/ethers.js";

// Checked against the compiled contract in test/web-abi.test.js
export const ABI = [
  "function deposit(uint256 amount)",
  "function withdraw(uint256 amount)",
  "function borrow(uint256 amount)",
  "function repay(uint256 amount)",
  "function liquidate(address user)",
  "function setRiskParameters(uint256 newLtv, uint256 newThreshold, uint256 newPenalty)",
  "function owner() view returns (address)",
  "function positionOf(address user) view returns (uint256 collateral, uint256 debt, uint8 status, uint256 maxBorrowable)",
  "function isLiquidatable(address user) view returns (bool liquidatable, uint256 limitUsed)",
  "function protocolStats() view returns (uint256 collateral, uint256 debt, uint256 utilization)",
  "function riskParameters() view returns (uint256 ltv, uint256 threshold, uint256 penalty)",
  "event CollateralDeposited(address indexed user, uint256 amount, uint256 newCollateral)",
];
const TEST_ACCOUNTS = ["Owner", "Alice", "Bob", "Keeper"];
const LIQUIDATED = 2n;

const $ = (id) => document.getElementById(id);
const element = (tag, properties = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
};
const number = (value) => value.toLocaleString("en");
const percent = (basisPoints) => `${Number(basisPoints) / 100}%`;

let lending; // The contract, seen from the current account
let me; // Address of the current account
let names = new Map(); // Address -> name of the test account
let limits;

const nameOf = (address) => names.get(address) ?? `${address.slice(0, 6)}…${address.slice(-4)}`;

// --- Drawing ---------------------------------------------------------------------------

/** The whole bar is the collateral and the filled part is the debt. */
function drawBar(bar, { collateral, debt }, large = false) {
  bar.className = `bar${large ? " large" : ""}${collateral === 0n ? " empty" : ""}`;
  if (collateral === 0n) return bar.replaceChildren();
  if (!bar.querySelector(".owed")) {
    bar.replaceChildren(
      element("div", { className: "owed" }),
      element("div", { className: "limit borrow" }),
      element("div", { className: "limit liquidation" }),
    );
  }
  const [owed, borrow, liquidation] = bar.children;
  owed.style.width = `${(Number(debt) / Number(collateral)) * 100}%`;
  for (const [limit, share, text] of [
    [borrow, limits.ltv, "Can borrow up to"],
    [liquidation, limits.threshold, "Liquidated above"],
  ]) {
    limit.style.left = percent(share);
    limit.classList.toggle("flip-right", limit === borrow && share < 5000n);
    limit.classList.toggle("flip-left", limit === liquidation && share > 5000n);
    if (large) limit.replaceChildren(element("span", { className: "tag", textContent: `${text} ${number((collateral * share) / 10000n)}` }));
  }
}

function summary({ collateral, debt, status }, { liquidatable }) {
  const who = nameOf(me);
  if (collateral === 0n && status === 0n) return `${who} has not taken part yet.`;
  if (liquidatable) return `${who} owes ${number(debt)} against ${number(collateral)} of collateral, and can be liquidated.`;
  if (debt > 0n) return `${who} owes ${number(debt)} against ${number(collateral)} of collateral.`;
  if (status === LIQUIDATED) return `${who} was liquidated and keeps ${number(collateral)} of collateral.`;
  return `${who} has ${number(collateral)} of collateral and no debt.`;
}

async function everyone() {
  const addresses = new Set([me]);
  try {
    for (const { args } of await lending.queryFilter("CollateralDeposited", 0)) addresses.add(args.user);
  } catch {
    // Some public nodes refuse to search the whole chain: show only the current account
  }
  return Promise.all([...addresses].map(async (address) => {
    const [position, check] = await Promise.all([lending.positionOf(address), lending.isLiquidatable(address)]);
    return { address, ...position.toObject(), ...check.toObject() };
  }));
}

function drawPerson(person) {
  const { address, collateral, debt, liquidatable, limitUsed } = person;
  const bar = element("div");
  drawBar(bar, person);
  const state = debt === 0n ? "No debt" : liquidatable ? "Over the liquidation limit" : `${percent(limitUsed)} of the liquidation limit`;
  const item = element("li", {},
    element("div", { className: "who" }, element("b", { textContent: nameOf(address) }), element("span", { textContent: `${number(debt)} owed, ${number(collateral)} of collateral` })),
    bar,
    element("div", { className: liquidatable ? "over" : "", textContent: state }),
  );
  if (liquidatable && address !== me) {
    item.append(element("button", {
      className: "liquidate",
      textContent: `Liquidate ${nameOf(address)}`,
      onclick: () => run(() => lending.liquidate(address), `${nameOf(address)}'s debt is closed. ${nameOf(me)} took the collateral.`),
    }));
  }
  return item;
}

async function refresh() {
  const [position, check, stats, risk, owner] = await Promise.all([
    lending.positionOf(me), lending.isLiquidatable(me), lending.protocolStats(), lending.riskParameters(), lending.owner(),
  ]);
  limits = risk;
  $("summary").textContent = summary(position, check);
  drawBar($("my-bar"), position, true);

  const people = (await everyone()).filter(({ status }) => status !== 0n);
  $("everyone").replaceChildren(...people.map(drawPerson));
  $("totals").textContent = people.length === 0
    ? "Nobody has deposited yet. The first deposit comes with 1,000 units to try it out."
    : `${number(stats.debt)} borrowed against ${number(stats.collateral)} of collateral.`;

  const isOwner = owner === me;
  $("limits").querySelector("fieldset").disabled = !isOwner;
  $("limits-note").textContent = isOwner
    ? "They apply to open positions too. The price is fixed, so lowering them is the only way to make a position liquidatable."
    : `Only the owner${names.has(owner) ? "" : `, ${nameOf(owner)},`} can change them.`;
  for (const name of ["ltv", "threshold", "penalty"]) $("limits").elements[name].value = Number(risk[name]) / 100;
}

// --- Acting ----------------------------------------------------------------------------

function say(text, isError = false) {
  $("message").textContent = text;
  $("message").classList.toggle("error", isError);
}

function explain(error) {
  if (error.code === "ACTION_REJECTED") return "Cancelled in the wallet.";
  return `${error.reason ?? error.shortMessage ?? error.message}.`;
}

async function run(send, success) {
  const buttons = [...document.querySelectorAll("button, select")].filter((control) => !control.disabled);
  buttons.forEach((button) => (button.disabled = true));
  say("Waiting for the transaction…");
  try {
    await (await send()).wait();
    await refresh();
    say(success);
  } catch (error) {
    say(explain(error), true);
  } finally {
    buttons.forEach((button) => (button.disabled = false));
  }
}

$("operations").addEventListener("submit", (event) => {
  event.preventDefault();
  const operation = event.submitter.value;
  const text = $("amount").value.trim();
  if (!/^\d+$/.test(text) || BigInt(text) === 0n) return say("Write a whole number above zero.", true);
  const amount = BigInt(text);
  const done = { deposit: "Deposited", withdraw: "Withdrew", borrow: "Borrowed", repay: "Repaid" }[operation];
  run(() => lending[operation](amount), operation === "repay" ? "Repaid." : `${done} ${number(amount)}.`);
});

$("limits").addEventListener("submit", (event) => {
  event.preventDefault();
  const values = ["ltv", "threshold", "penalty"].map((name) => event.target.elements[name].value.trim());
  if (!values.every((value) => /^\d{1,3}(\.\d{1,2})?$/.test(value))) return say("Write the limits as percentages, such as 75 or 82.5.", true);
  run(() => lending.setRiskParameters(...values.map((value) => Math.round(Number(value) * 100))), "Limits changed.");
});

// --- Connecting ------------------------------------------------------------------------

async function use(ethereum, address, contract) {
  me = getAddress(address);
  lending = new Contract(contract, ABI, new JsonRpcSigner(new BrowserProvider(ethereum), me));
  $("contract").textContent = contract;
  await refresh();
}

/** The chain that `npm start` runs, with its unlocked test accounts. */
const localChain = {
  async request({ method, params = [] }) {
    const response = await fetch("rpc", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const { result, error } = await response.json();
    if (error) throw Object.assign(new Error(error.message), error);
    return result;
  },
};

async function connectWallet(contract, chainId) {
  const wallet = window.ethereum;
  let [account] = await wallet.request({ method: "eth_requestAccounts" });
  if (chainId) {
    const id = `0x${chainId.toString(16)}`;
    try {
      await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: id }] });
    } catch (error) {
      if (error.code !== 4902) throw error; // 4902: the wallet does not know this chain
      await wallet.request({
        method: "wallet_addEthereumChain",
        params: [{ chainId: id, chainName: "DeFi lending (local)", rpcUrls: [new URL("rpc", location.href).href], nativeCurrency: { name: "Test ether", symbol: "ETH", decimals: 18 } }],
      });
    }
    await giveGas(account);
  }
  wallet.on?.("accountsChanged", async ([next]) => {
    if (!next) return location.reload();
    if (chainId) await giveGas(next);
    await use(wallet, next, contract);
  });
  wallet.on?.("chainChanged", () => location.reload());
  await use(wallet, account, contract);
  $("account").hidden = true;
  $("wallet").hidden = true;
  $("account-label").textContent = "Using your wallet";
}

/** Transactions cost gas, and a wallet arrives at the local chain with nothing. */
async function giveGas(address) {
  if (BigInt(await localChain.request({ method: "eth_getBalance", params: [address, "latest"] })) > 0n) return;
  await localChain.request({ method: "hardhat_setBalance", params: [address, "0x8ac7230489e80000"] }); // 10 ETH
}

async function main() {
  const own = new URLSearchParams(location.search).get("contract");
  if (own !== null && !isAddress(own)) throw new Error("The address after ?contract= is not valid");
  const chain = own ? { contract: own } : await (await fetch("chain.json")).json();

  $("wallet").hidden = !window.ethereum;
  $("wallet").onclick = () => connectWallet(chain.contract, chain.chainId).catch((error) => say(explain(error), true));

  if (own) {
    $("account").hidden = true;
    $("account-label").textContent = "";
    $("summary").textContent = window.ethereum ? "Connect your wallet to use this contract." : "Install MetaMask to use this contract.";
    return;
  }

  const accounts = (await localChain.request({ method: "eth_accounts" })).slice(0, TEST_ACCOUNTS.length).map(getAddress);
  names = new Map(accounts.map((address, i) => [address, TEST_ACCOUNTS[i]]));
  $("account").replaceChildren(...accounts.map((address) => element("option", { value: address, textContent: nameOf(address) })));
  $("account").value = accounts[1];
  $("account").onchange = () => {
    say("");
    use(localChain, $("account").value, chain.contract).catch((error) => say(explain(error), true));
  };
  await use(localChain, accounts[1], chain.contract);
}

main().catch((error) => {
  $("summary").textContent = "The page could not reach the contract.";
  say(explain(error), true);
});
