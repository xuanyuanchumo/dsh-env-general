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
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
await page.keyboard.press("Escape");
await page.waitForTimeout(700);
await page
  .getByText(/^环境(与运行时)?$/u)
  .first()
  .click();
await page.waitForTimeout(2000);

const cases = [
  ["总览", "运行时概览"],
  ["变量", "新增"],
  ["运行时", "运行时与版本"],
  ["快照", "快照与回滚"],
  ["体检", "环境体检"],
];
for (const [label, expect] of cases) {
  await page.locator(".dsh-env-tab", { hasText: label }).click();
  await page.waitForTimeout(700);
  const text = await page.locator(".dsh-env-scroll").innerText();
  console.log(
    label,
    text.includes(expect),
    `ACTIVE=${await page.locator(".dsh-env-tab.active").innerText()}`,
  );
  if (label === "总览") {
    await page.screenshot({
      path: "D:/Projects/TraeProjects/dsh-env-general/dist/ui-panel.png",
      fullPage: false,
    });
  }
  if (label === "变量") {
    await page.locator(".dsh-env-segment button", { hasText: "生效值" }).click();
    await page.waitForTimeout(700);
    const effective = await page.locator(".dsh-env-scroll").innerText();
    console.log(
      "生效值",
      effective.includes("FOO") &&
        effective.includes("profile") &&
        effective.includes("TOKEN") &&
        effective.includes("****"),
    );
    await page.screenshot({
      path: "D:/Projects/TraeProjects/dsh-env-general/dist/ui-effective.png",
      fullPage: false,
    });
    await page.locator("tr", { hasText: "FOO" }).getByRole("button", { name: "覆盖" }).click();
    await page.waitForTimeout(500);
    const dialog = await page.getByRole("dialog").innerText();
    console.log("覆盖弹窗", dialog.includes("覆盖 FOO") && dialog.includes("不会改动上层"));
    await page.getByRole("dialog").getByRole("button", { name: "关闭" }).click();
    await page.waitForTimeout(300);
  }
  if (label === "运行时") {
    await page.screenshot({
      path: "D:/Projects/TraeProjects/dsh-env-general/dist/ui-runtimes.png",
      fullPage: false,
    });
  }
}
console.log("ERRORS", errors.slice(0, 10));
await browser.close();
