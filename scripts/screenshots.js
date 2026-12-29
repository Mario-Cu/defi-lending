// Takes the picture of the page in the README: `node scripts/screenshots.js` (needs Chrome, see test-web).
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { start } from "./serve.js";

const folder = process.argv[2] ?? fileURLToPath(new URL("../docs/", import.meta.url));
const { server, url } = await start(0);
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1120, height: 900 }, deviceScaleFactor: 2, reducedMotion: "reduce" });
await page.goto(url);

const act = async (selector, message) => {
  await page.click(selector);
  await page.locator("#message").filter({ hasText: message }).waitFor();
};
const become = async (label) => {
  await page.selectOption("#account", { label });
  await page.locator("#summary").filter({ hasText: label }).waitFor();
};
const shoot = async (name) => {
  await page.fill("#amount", "");
  await page.evaluate(() => document.activeElement.blur());
  await page.mouse.move(0, 0);
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({ path: `${folder}/${name}-${colorScheme}.png`, fullPage: true });
  }
};

await page.locator("#summary").filter({ hasText: "Alice" }).waitFor();
await page.fill("#amount", "500");
await act("[value=deposit]", "Deposited");
await page.fill("#amount", "600");
await act("[value=borrow]", "Borrowed");
await become("Bob");
await page.fill("#amount", "250");
await act("[value=borrow]", "Borrowed");
await become("Owner");
await page.fill("[name=ltv]", "30");
await page.fill("[name=threshold]", "35");
await act("#limits button", "Limits changed");
await become("Keeper");
await shoot("keeper");

await browser.close();
server.close();
