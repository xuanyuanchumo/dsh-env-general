import { chromium } from "file:///C:/Users/86156/.dsh/profiles/desktop/node_modules/playwright-core/index.mjs";

const url = process.argv[2];
const browser = await chromium.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(url, { waitUntil: "networkidle", timeout: 90_000 });
await page.waitForTimeout(1200);
const cont = page.getByText("继续", { exact: true });
console.log("CONT", await cont.count());
if (await cont.count()) {
  await cont.first().click();
  console.log("CLICKED");
}
await page.waitForTimeout(1000);
console.log("MASK", await page.locator(".PsI_1q_mask").count());
console.log("DIALOG", await page.locator('[role="dialog"]').count());
const text = await page.locator("body").innerText();
console.log("HAS_PREVIEW", text.includes("预览版说明"), "HAS_SELECT", text.includes("选择模型"));
await page.screenshot({
  path: "D:/Projects/TraeProjects/dsh-env-general/dist/ui-after-continue.png",
  fullPage: false,
});
await browser.close();
