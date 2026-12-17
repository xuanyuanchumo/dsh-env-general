import { chromium } from "file:///C:/Users/86156/.dsh/profiles/desktop/node_modules/playwright-core/index.mjs";

const url = process.argv[2];
const browser = await chromium.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push("console: " + message.text());
});
page.on("pageerror", (error) => errors.push("pageerror: " + error.message));
await page.goto(url, { waitUntil: "networkidle", timeout: 90_000 });
await page.waitForTimeout(1500);
const cont = page.getByText("继续", { exact: true });
if (await cont.count()) await cont.first().click();
else await page.keyboard.press("Escape");
await page.waitForTimeout(700);
await page
  .getByText(/^环境(与运行时)?$/u)
  .first()
  .click();
await page.waitForTimeout(2500);
const body = await page.locator("body").innerText();
console.log("HAS_PANEL", body.includes("环境与运行时"), "HAS_SCOPES", body.includes("DSH 全局"));
console.log("BODY", body.slice(-1600));
console.log("ERRORS", errors.slice(0, 10));
await page.screenshot({
  path: "D:/Projects/TraeProjects/dsh-env-general/dist/ui-panel.png",
  fullPage: false,
});
await browser.close();
