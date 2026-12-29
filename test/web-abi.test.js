import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { Interface } from "ethers";
import { artifacts } from "hardhat";

it("the page describes the contract as it is", async () => {
  const source = await readFile(new URL("../web/app.js", import.meta.url), "utf8");
  const listed = new Interface(JSON.parse(source.match(/ABI = (\[.*?\n\])/s)[1].replace(/,\s*\]$/, "]")));
  const compiled = new Interface((await artifacts.readArtifact("DeFiLending")).abi);
  for (const fragment of listed.fragments) {
    const real = fragment.type === "event" ? compiled.getEvent(fragment.name) : compiled.getFunction(fragment.name);
    assert.equal(fragment.format("full"), real?.format("full").replace(/ (pure|payable)/, ""));
  }
});
