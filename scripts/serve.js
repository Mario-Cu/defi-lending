// Local chain, contract and web page in one process: `npm start`.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import hre from "hardhat";

const TYPES = { html: "text/html; charset=utf-8", css: "text/css", js: "text/javascript", svg: "image/svg+xml", woff2: "font/woff2" };
const web = (name) => fileURLToPath(new URL(`../web/${name}`, import.meta.url));
const dependency = (name) => fileURLToPath(new URL(`../node_modules/${name}`, import.meta.url));

// The only files that can be requested
const FILES = {
  "/": web("index.html"),
  "/style.css": web("style.css"),
  "/app.js": web("app.js"),
  "/favicon.svg": web("favicon.svg"),
  "/vendor/ethers.js": dependency("ethers/dist/ethers.min.js"),
  "/vendor/font.woff2": dependency("@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-standard-normal.woff2"),
};

async function body(request) {
  let text = "";
  for await (const chunk of request) text += chunk;
  return JSON.parse(text);
}

async function answer(provider, { id = null, method, params }) {
  try {
    return { jsonrpc: "2.0", id, result: await provider.request({ method, params }) };
  } catch (error) {
    return { jsonrpc: "2.0", id, error: { code: error.code ?? -32603, message: error.message, data: error.data } };
  }
}

export async function start(port = 8000) {
  await hre.tasks.getTask("build").run({ quiet: true });
  const { ethers, provider } = await hre.network.create();
  const lending = await ethers.deployContract("DeFiLending");
  const chain = JSON.stringify({
    contract: await lending.getAddress(),
    chainId: Number((await ethers.provider.getNetwork()).chainId),
  });

  const server = createServer(async (request, response) => {
    const send = (status, type, content) => response.writeHead(status, { "content-type": type }).end(content);
    try {
      const { pathname } = new URL(request.url, "http://localhost");
      if (pathname === "/rpc" && request.method === "POST") {
        const calls = await body(request);
        const answers = Array.isArray(calls)
          ? await Promise.all(calls.map((call) => answer(provider, call)))
          : await answer(provider, calls);
        return send(200, "application/json", JSON.stringify(answers));
      }
      if (pathname === "/chain.json") return send(200, "application/json", chain);
      const file = Object.hasOwn(FILES, pathname) ? FILES[pathname] : undefined;
      if (!file) return send(404, "text/plain", "Not found");
      return send(200, TYPES[file.split(".").pop()], await readFile(file));
    } catch (error) {
      return send(400, "text/plain", error.message);
    }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  return { server, url: `http://localhost:${server.address().port}` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url } = await start(Number(process.env.PORT ?? 8000));
  console.log(`Open ${url}\nThe chain lives in this process: stop it with Ctrl+C and everything is gone.`);
}
