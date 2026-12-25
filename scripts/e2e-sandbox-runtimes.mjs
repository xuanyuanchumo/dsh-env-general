import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { check, sandbox, waitUntil } from "./e2e-sandbox-support.mjs";
export async function runRuntimeChecks({ page, api }) {
  const runtimeTab = page.getByText("运行时", { exact: true }).first();
  if (await runtimeTab.count()) await runtimeTab.click({ force: true });
  await page.waitForTimeout(200);
  const updateButton = page.getByText("检查更新", { exact: true }).first();
  if (await updateButton.count()) {
    await updateButton.click({ force: true });
    await waitUntil(
      async () => {
        const text = await page.locator("body").innerText();
        return text.includes("更新检查") && text.includes("检查失败");
      },
      12_000,
    );
    const body = await page.locator("body").innerText();
    let badgeAction = false;
    const failedBadge = page.getByText("检查失败", { exact: true }).first();
    if (await failedBadge.count()) {
      await failedBadge.click({ force: true });
      await waitUntil(
        async () => (await page.locator("body").innerText()).includes("版本源"),
        3_000,
      );
      const modalBody = await page.locator("body").innerText();
      badgeAction = modalBody.includes("版本源");
      if (badgeAction) await page.getByText("关闭", { exact: true }).first().click({ force: true });
    }
    check(
      "batch update check",
      body.includes("更新检查") && body.includes("检查失败") && badgeAction,
      badgeAction ? "report and badge action shown" : "report or badge action missing",
    );
  }
  // The panel paints the summary payload first (no runtime rows) and swaps in
  // the full payload after the backend probes every runtime family. The card
  // list can also remount during the swap, so sample until cards and version
  // panels agree instead of reading both counts at one instant.
  let runtimeCardCount = 0;
  let versionPanelCount = 0;
  await waitUntil(async () => {
    runtimeCardCount = await page.locator(".dsh-env-runtime").count();
    versionPanelCount = await page.locator(".dsh-env-runtime-version-panel").count();
    return runtimeCardCount > 0 && versionPanelCount === runtimeCardCount;
  }, 15_000);
  check(
    "runtime cards render dedicated version panels",
    runtimeCardCount > 0 && versionPanelCount === runtimeCardCount,
    `cards=${runtimeCardCount} panels=${versionPanelCount}`,
  );
  const firstVersionPanel = await page
    .locator(".dsh-env-runtime-version-panel")
    .first()
    .innerText()
    .catch(() => "");
  check(
    "runtime version panel highlights current version and action",
    firstVersionPanel.includes("当前版本") && firstVersionPanel.includes("使用版本"),
    firstVersionPanel.slice(0, 120),
  );
  const runtimeBody = await page.locator("body").innerText();
  check(
    "runtime page states the no-admin user scope path",
    runtimeBody.includes("安装与切换无需管理员权限") &&
      runtimeBody.includes("改用用户作用域（无需管理员）"),
    runtimeBody.slice(0, 200),
  );
  const firstVersionChip = page.locator(".dsh-env-version-chip").first();
  if (await firstVersionChip.count()) {
    await firstVersionChip.click({ force: true });
    await page.waitForTimeout(300);
    const useBody = await page.locator("body").innerText();
    check(
      "version chip opens the version switcher",
      useBody.includes("目标作用域") &&
        useBody.includes("Home 变量") &&
        useBody.includes("选择已安装版本"),
      useBody.slice(0, 200),
    );
    const cancelUse = page.getByText("取消", { exact: true }).last();
    if (await cancelUse.count()) await cancelUse.click({ force: true });
    await page.waitForTimeout(200);
  } else {
    check("version chip opens the version switcher", false, "no installed version chip");
  }
  const runtimeSearch = page.getByPlaceholder("搜索 id / 名称 / 适配器").first();
  if (await runtimeSearch.count()) {
    await runtimeSearch.fill("rust");
    await page.waitForTimeout(250);
    const filtered = await page.locator(".dsh-env-runtime").count();
    check("runtime search filters", filtered === 1, `rows=${filtered}`);
    await runtimeSearch.fill("");
  }
  const rootButtons = page
    .locator(".dsh-env-runtime button")
    .filter({ hasText: /^安装根$/u });
  const rootButtonCount = await rootButtons.count();
  check(
    "built-in families expose install root",
    rootButtonCount >= 9,
    `buttons=${rootButtonCount}`,
  );
  if (rootButtonCount > 0) {
    await rootButtons.first().click({ force: true });
    await page.waitForTimeout(300);
    const modalText = await page.locator("body").innerText();
    check(
      "install root modal covers adapter, env key and scan roots",
      modalText.includes("安装根与环境 ·") &&
        modalText.includes("安装方式") &&
        modalText.includes("Home 环境变量") &&
        modalText.includes("默认变量：NODE_HOME") &&
        modalText.includes("改用用户作用域（无需管理员）") &&
        modalText.includes("附加只读扫描根"),
    );
    check(
      "install root modal shows effective and builtin roots",
      modalText.includes("当前生效根：") && modalText.includes("内置安装/下载回退根："),
    );
    const scanRoot = join(sandbox, "scan-root");
    await mkdir(scanRoot, { recursive: true });
    const scanInput = page.locator('input[placeholder*="other-jdks"]').first();
    if (await scanInput.count()) {
      await scanInput.fill(scanRoot);
      await page.getByRole("button", { name: "添加", exact: true }).first().click({ force: true });
      await waitUntil(
        async () => {
          const text = await page.locator("body").innerText();
          return text.includes("安装根与环境 ·") && text.includes(scanRoot);
        },
        4_000,
      );
      const afterAdd = await page.locator("body").innerText();
      const afterList = await api("runtime_list", {});
      const afterNode = (afterList.body.data?.runtimes || []).find((row) => row.id === "node");
      check(
        "scan root adds without closing modal",
        afterAdd.includes("安装根与环境 ·") && afterAdd.includes(scanRoot),
      );
      check(
        "scan root persisted",
        (afterNode?.extraRoots || []).some(
          (item) => String(item).toLowerCase() === scanRoot.toLowerCase(),
        ),
        JSON.stringify(afterNode?.extraRoots || []),
      );
      const removeRoot = page
        .locator(".dsh-env-chip")
        .filter({ hasText: scanRoot })
        .locator("button")
        .first();
      if (await removeRoot.count()) {
        await removeRoot.click({ force: true });
        await page.waitForTimeout(700);
        const afterRemove = await page.locator("body").innerText();
        const clearedList = await api("runtime_list", {});
        const clearedNode = (clearedList.body.data?.runtimes || []).find(
          (row) => row.id === "node",
        );
        check(
          "scan root removes without closing modal",
          afterRemove.includes("安装根与环境 ·") &&
            (await page.locator(".dsh-env-chip").filter({ hasText: scanRoot }).count()) === 0,
        );
        check(
          "scan root removed from config",
          !(clearedNode?.extraRoots || []).some(
            (item) => String(item).toLowerCase() === scanRoot.toLowerCase(),
          ),
          JSON.stringify(clearedNode?.extraRoots || []),
        );
      } else {
        check("scan root removes without closing modal", false, "remove button missing");
        check("scan root removed from config", false, "remove button missing");
      }
    } else {
      check("scan root adds without closing modal", false, "scan root input missing");
      check("scan root persisted", false, "scan root input missing");
      check("scan root removes without closing modal", false, "scan root input missing");
      check("scan root removed from config", false, "scan root input missing");
    }
    const envInput = page.getByPlaceholder("NODE_HOME").first();
    if (await envInput.count()) {
      await envInput.fill("NODEJS_HOME");
      await page.getByText("保存配置", { exact: true }).first().click({ force: true });
      await page.waitForTimeout(1000);
      const changed = await api("runtime_list", {});
      const changedNode = (changed.body.data?.runtimes || []).find((row) => row.id === "node");
      check(
        "node home env key override saves",
        changedNode?.envKey === "NODEJS_HOME" &&
          changedNode?.envKeyOverride === "NODEJS_HOME" &&
          changedNode?.defaultEnvKey === "NODE_HOME",
        `envKey=${changedNode?.envKey}`,
      );
      await page
        .locator(".dsh-env-runtime button")
        .filter({ hasText: /^安装根$/u })
        .first()
        .click({ force: true });
      await page.waitForTimeout(400);
      const restoreDefault = page.getByText("改用 NODE_HOME", { exact: true }).first();
      if (await restoreDefault.count()) {
        await restoreDefault.click({ force: true });
        await page.getByText("保存配置", { exact: true }).first().click({ force: true });
        await page.waitForTimeout(900);
        const restored = await api("runtime_list", {});
        const restoredNode = (restored.body.data?.runtimes || []).find(
          (row) => row.id === "node",
        );
        check(
          "node home env key restores default NODE_HOME",
          restoredNode?.envKey === "NODE_HOME" &&
            restoredNode?.defaultEnvKey === "NODE_HOME" &&
            !restoredNode?.envKeyOverride,
          `envKey=${restoredNode?.envKey}`,
        );
      } else {
        await page.getByText("取消", { exact: true }).first().click({ force: true });
        check(
          "node home env key restores default NODE_HOME",
          false,
          "改用 NODE_HOME missing after override",
        );
      }
    } else {
      await page.getByText("取消", { exact: true }).first().click({ force: true });
      check("node home env key override saves", false, "NODE_HOME input missing");
      check("node home env key restores default NODE_HOME", false, "skipped");
    }
  } else {
    check("install root modal covers adapter, env key and scan roots", false, "no install root buttons");
    check("node home env key override saves", false, "no install root buttons");
    check("node home env key restores default NODE_HOME", false, "no install root buttons");
  }
  const customizeRuntime = page.getByText("自定义界面", { exact: true }).first();
  if (await customizeRuntime.count()) {
    let customizeOpened = false;
    for (let attempt = 0; attempt < 3 && !customizeOpened; attempt += 1) {
      await customizeRuntime.click({ force: true });
      await waitUntil(
        async () => (await page.locator("body").innerText()).includes("运行时界面自定义"),
        2_000,
      );
      customizeOpened = (await page.locator("body").innerText()).includes("运行时界面自定义");
    }
    const customizeBody = await page.locator("body").innerText();
    check(
      "runtime customize panel opens",
      customizeBody.includes("运行时界面自定义") &&
        customizeBody.includes("卡片显示与顺序") &&
        customizeBody.includes("列表视图"),
    );
    await page.getByText("列表视图", { exact: true }).first().click({ force: true });
    await waitUntil(
      async () => (await page.locator(".dsh-env-runtime-list").count()) === 1,
      3_000,
    );
    check(
      "runtime list layout applies",
      (await page.locator(".dsh-env-runtime-list").count()) === 1,
    );
    const compactRuntime = page
      .locator(".dsh-env-customize label")
      .filter({ hasText: "紧凑模式" })
      .first()
      .locator("input");
    await compactRuntime.check();
    await waitUntil(
      async () => (await page.locator(".dsh-env-runtime-list.dsh-env-compact").count()) === 1,
      3_000,
    );
    check(
      "runtime compact class applies",
      (await page.locator(".dsh-env-runtime-list.dsh-env-compact").count()) === 1,
    );
    await page.getByText("总览", { exact: true }).first().click({ force: true });
    await page.waitForTimeout(400);
    await page.getByText("运行时", { exact: true }).first().click({ force: true });
    await waitUntil(
      async () => (await page.locator(".dsh-env-runtime-list.dsh-env-compact").count()) === 1,
      4_000,
    );
    check(
      "runtime preferences survive tab switches",
      (await page.locator(".dsh-env-runtime-list.dsh-env-compact").count()) === 1,
    );
    if (!(await page.locator(".dsh-env-customize").count())) {
      await page.getByText("自定义界面", { exact: true }).first().click({ force: true });
      await waitUntil(
        async () => (await page.locator(".dsh-env-customize").count()) === 1,
        3_000,
      );
    }
    await page.getByText("恢复默认", { exact: true }).first().click({ force: true });
    await waitUntil(
      async () =>
        (await page.locator(".dsh-env-runtime-grid").count()) === 1 &&
        (await page.locator(".dsh-env-runtime-list").count()) === 0,
      3_000,
    );
    check(
      "runtime customization resets to cards",
      (await page.locator(".dsh-env-runtime-grid").count()) === 1 &&
        (await page.locator(".dsh-env-runtime-list").count()) === 0,
    );
  } else {
    check("runtime customize panel opens", false, "自定义界面 missing");
    check("runtime list layout applies", false, "自定义界面 missing");
    check("runtime compact class applies", false, "自定义界面 missing");
    check("runtime preferences survive tab switches", false, "自定义界面 missing");
    check("runtime customization resets to cards", false, "自定义界面 missing");
  }
}
