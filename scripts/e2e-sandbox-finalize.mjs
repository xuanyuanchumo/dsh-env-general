import { join } from "node:path";
import { check, errors, root } from "./e2e-sandbox-support.mjs";
export async function runFinalizeChecks({ page, api }) {
  await page.getByText("体检", { exact: true }).first().click({ force: true });
  await page.waitForTimeout(400);
  const diagSearch = page.getByPlaceholder("搜索诊断信息 / 代码 / 键").first();
  if (await diagSearch.count()) {
    await diagSearch.fill("zzzz-no-such-diagnostic");
    await page.waitForTimeout(250);
    const emptyText = await page.locator("body").innerText();
    check(
      "diagnostics search empty state",
      emptyText.includes("没有匹配的诊断项。") || emptyText.includes("当前作用域没有诊断项。"),
    );
  } else {
    check("diagnostics search empty state", false, "diagnostics search missing");
  }
  const diagClear = page.getByText("清空筛选", { exact: true }).first();
  if ((await diagSearch.count()) && (await diagClear.count())) {
    await diagClear.click({ force: true });
    await page.waitForTimeout(150);
    check(
      "diagnostics filter clear control",
      (await diagSearch.inputValue()) === "" && (await diagClear.count()) === 0,
    );
  } else {
    check("diagnostics filter clear control", false, "diagnostics clear control missing");
  }
  await page.getByText("快照", { exact: true }).first().click({ force: true });
  await page.waitForTimeout(400);
  const snapshotBody = await page.locator("body").innerText();
  check(
    "snapshot scope filter renders",
    snapshotBody.includes("当前作用域") &&
      (await page.locator('[aria-label="按作用域筛选快照"]').count()) === 1,
  );

  const snapshotTab = page.getByRole("tab", { name: "快照", exact: true }).first();
  if (await snapshotTab.count()) {
    await snapshotTab.focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(350);
    const selected = await page
      .getByRole("tab", { name: "体检", exact: true })
      .first()
      .getAttribute("aria-selected");
    const selectedText = await page.locator("body").innerText();
    check("tab keyboard navigation", selected === "true" && selectedText.includes("环境体检"));
  } else {
    check("tab keyboard navigation", false, "snapshot tab missing");
  }

  const varsTabEnd = page.getByRole("tab", { name: "变量", exact: true }).first();
  if (await varsTabEnd.count()) {
    await varsTabEnd.click({ force: true });
    await page.waitForTimeout(450);
    const ownedMode = page.getByText("本作用域", { exact: true }).first();
    if (await ownedMode.count()) {
      await ownedMode.click({ force: true });
      await page.waitForTimeout(300);
    }
    const varFilter = page.locator('input[aria-label="筛选变量"]').first();
    if (await varFilter.count()) {
      await varFilter.fill("PATH");
      await page.waitForTimeout(150);
      const clearButton = page.getByText("清空筛选", { exact: true }).first();
      const hadClear = (await clearButton.count()) > 0;
      if (hadClear) await clearButton.click({ force: true });
      await page.waitForTimeout(150);
      check(
        "variable filter clear control",
        hadClear && (await varFilter.inputValue()) === "",
      );
    } else {
      check("variable filter clear control", false, "variable filter missing");
    }
    const osMode = page.getByText("系统值", { exact: true }).first();
    if (await osMode.count()) {
      await osMode.click({ force: true });
      // The filter input exists in the toolbar before the system inventory
      // finishes loading; wait for the loaded panel so the empty-state check
      // is not sampled against the loading placeholder.
      await page
        .locator('[data-testid="os-safety"]')
        .first()
        .waitFor({ state: "visible", timeout: 15_000 })
        .catch(() => undefined);
      await page.waitForTimeout(200);
      const osFilter = page.getByPlaceholder("筛选键或域").first();
      if (await osFilter.count()) {
        await osFilter.fill("zzzz-no-such-system-variable");
        await page
          .getByText("没有匹配的系统变量。", { exact: true })
          .first()
          .waitFor({ state: "visible", timeout: 5_000 })
          .catch(() => undefined);
        const osText = await page.locator("body").innerText();
        const osClear = page.getByText("清空筛选", { exact: true }).last();
        const hasClear = (await osClear.count()) > 0;
        if (hasClear) await osClear.click({ force: true });
        await page.waitForTimeout(200);
        check(
          "system environment filter empty state",
          osText.includes("没有匹配的系统变量。") &&
            hasClear &&
            (await osFilter.inputValue()) === "",
        );
      } else {
        check("system environment filter empty state", false, "os filter missing");
      }
    } else {
      check("system environment filter empty state", false, "system mode missing");
    }
  } else {
    check("variable filter clear control", false, "variables tab missing");
    check("system environment filter empty state", false, "variables tab missing");
  }

  const language = page.getByText("EN", { exact: true }).first();
  if (await language.count()) {
    await language.click({ force: true });
    await page.waitForTimeout(800);
    const body = await page.locator("body").innerText();
    check(
      "english locale renders",
      body.includes("Environment & runtimes") &&
        body.includes("Variables") &&
        body.includes("Runtimes") &&
        !body.includes("环境与运行时"),
    );
  }

  await page.screenshot({ path: join(root, "dist", "e2e-sandbox.png"), fullPage: false });
  check("no browser errors", errors.length === 0, errors.slice(0, 3).join(" | "));

  const audit = await api("env_journal", { scope: "project", format: "csv", limit: 20 });
  check("audit CSV", audit.body.data?.csv?.startsWith("seq,ts,op,scope"));
  const unset = await api("env_unset", {
    scope: "project",
    keys: ["DSH_ENV_E2E", "DSH_ENV_E2E_POLL"],
    dryRun: false,
  });
  check("env_unset applied", unset.status === 200);
}
