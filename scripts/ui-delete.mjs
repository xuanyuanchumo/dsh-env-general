import { chromium } from "file:///C:/Users/86156/.dsh/profiles/desktop/node_modules/playwright-core/index.mjs";

const browser = await chromium.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
await page.goto(process.argv[2], { waitUntil: "networkidle", timeout: 90_000 });
await page.waitForTimeout(900);
const cont = page.getByText("继续", { exact: true });
if (await cont.count()) await cont.first().click();
else await page.keyboard.press("Escape");
await page.waitForTimeout(600);
await page
  .getByText(/^环境(与运行时)?$/u)
  .first()
  .click();
await page.waitForTimeout(1000);
await page.getByText("变量", { exact: true }).first().click();
await page.waitForTimeout(400);
await page.getByText("删除", { exact: true }).first().click();
await page.waitForTimeout(300);
await page.getByText("生成删除计划", { exact: true }).click();
await page.waitForTimeout(700);
console.log("PLAN", (await page.locator("body").innerText()).includes("应用变更"));
await page.getByText("应用变更", { exact: true }).click();
await page.waitForTimeout(1000);
const body = await page.locator("body").innerText();
console.log("REMOVED", !body.includes("DSH_ENV_SMOKE"), "TOAST", body.includes("变更已写入"));
console.log("ERRORS", errors);
await browser.close();
