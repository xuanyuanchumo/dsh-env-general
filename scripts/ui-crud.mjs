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
await page.waitForTimeout(1200);
const cont = page.getByText("继续", { exact: true });
if (await cont.count()) await cont.first().click();
else await page.keyboard.press("Escape");
await page.waitForTimeout(700);
await page
  .getByText(/^环境(与运行时)?$/u)
  .first()
  .click();
await page.waitForTimeout(1200);
await page.getByText("变量", { exact: true }).first().click();
await page.waitForTimeout(500);
await page.getByText("新增", { exact: true }).first().click();
await page.waitForTimeout(300);
await page.getByPlaceholder("例如 NODE_OPTIONS").fill("DSH_ENV_SMOKE");
await page.getByPlaceholder("支持空格与多行；不会执行其中的命令").fill("hello-from-panel");
await page.getByText("生成变更计划", { exact: true }).click();
await page.waitForTimeout(800);
const planText = await page.locator("body").innerText();
console.log("PLAN_MODAL", planText.includes("应用变更"));
await page.getByText("应用变更", { exact: true }).click();
await page.waitForTimeout(1200);
const body = await page.locator("body").innerText();
console.log(
  "HAS_ROW",
  body.includes("DSH_ENV_SMOKE"),
  "HAS_VALUE",
  body.includes("hello-from-panel"),
);
console.log("HAS_TOAST", body.includes("变更已写入"));
console.log("ERRORS", errors.slice(0, 10));
await page.screenshot({
  path: "D:/Projects/TraeProjects/dsh-env-general/dist/ui-variables.png",
  fullPage: false,
});
await browser.close();
