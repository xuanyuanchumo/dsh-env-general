import { join } from "node:path";
import { check, openPanel, root } from "./e2e-sandbox-support.mjs";
export async function runPanelChecks({ page, api }) {
  const opened = await openPanel(page);
  check("panel opens", opened);
  const panel = await page.locator("body").innerText();
  check("panel title", panel.includes("环境与运行时"));
  check("default scopes rendered", panel.includes("DSH 全局"));
  if (!panel.includes("DSH 全局")) {
    await page.screenshot({ path: join(root, "dist", "e2e-sandbox-panel.png"), fullPage: false });
    console.log(`panel body: ${panel.slice(0, 1200)}`);
    console.log(
      `frames: ${page
        .frames()
        .map((frame) => frame.url())
        .join(" | ")}`,
    );
  }

  for (const tab of ["总览", "变量", "运行时", "PATH", "终端", "快照", "体检", "审计"]) {
    const button = page.getByText(tab, { exact: true }).first();
    if (await button.count()) {
      await button.click({ force: true });
      await page.waitForTimeout(500);
      const body = await page.locator("body").innerText();
      check(`tab ${tab} renders`, body.length > 200);
    } else {
      check(`tab ${tab} renders`, false, "tab not found");
    }
  }
  const terminalTab = page.getByText("终端", { exact: true }).first();
  if (await terminalTab.count()) {
    await terminalTab.click({ force: true });
    await page.waitForTimeout(1200);
    const terminalBody = await page.locator("body").innerText();
    check(
      "terminal page boundary and sections render",
      terminalBody.includes("为什么 PATH 不可注入") &&
        terminalBody.includes("宿主模型 Shell 环境") &&
        terminalBody.includes("Shell 采样") &&
        terminalBody.includes("终端启动文件"),
      terminalBody.slice(0, 240),
    );
    const launchCard = page.locator('[data-testid="terminal-launch-environment"]');
    await launchCard.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
    const launchCardText = (await launchCard.count()) ? await launchCard.innerText() : "";
    check(
      "terminal launch provenance card renders",
      launchCardText.includes("启动环境来源") && launchCardText.includes("DSH_HOME"),
      launchCardText.slice(0, 200),
    );
  } else {
    check("terminal page boundary and sections render", false, "terminal tab not found");
  }
  const variablesTabSafety = page.getByText("变量", { exact: true }).first();
  if (await variablesTabSafety.count()) {
    await variablesTabSafety.click({ force: true });
    await page
      .getByText("系统值", { exact: true })
      .first()
      .waitFor({ state: "visible", timeout: 10_000 })
      .catch(() => undefined);
    await page.waitForTimeout(300);
  }
  const osTab = page.getByText("系统值", { exact: true }).first();
  if (await osTab.count()) {
    await osTab.click({ force: true });
    // The system-values view loads OS safety/snapshot status asynchronously;
    // wait for the bar instead of sampling after a fixed delay.
    await page
      .locator('[data-testid="os-safety"]')
      .first()
      .waitFor({ state: "visible", timeout: 15_000 })
      .catch(() => undefined);
    const safetyBar = page.locator('[data-testid="os-safety"]');
    const safetyText = (await safetyBar.count()) ? await safetyBar.first().innerText() : "";
    check(
      "system values safety bar renders",
      safetyText.includes("写入安全策略") && /正常|需留意|高风险/.test(safetyText),
      safetyText.slice(0, 160),
    );
    const layers = page.locator('[data-testid="os-safety-layers"]');
    const layersText = (await layers.count()) ? await layers.first().innerText() : "";
    check(
      "system values safety bar shows hardening layers and snapshots",
      /纵深|defence/.test(layersText) && /快照|snapshots/.test(layersText),
      layersText.slice(0, 160),
    );
    const snapshotToggle = page.locator('[data-testid="os-snapshots-toggle"]');
    check(
      "system values exposes snapshot management",
      (await snapshotToggle.count()) > 0 && /快照|Snapshots/.test(await snapshotToggle.first().innerText()),
      (await snapshotToggle.count()) > 0 ? await snapshotToggle.first().innerText() : "missing",
    );
    if (await snapshotToggle.count()) {
      await snapshotToggle.first().click({ force: true });
      await page.waitForTimeout(300);
      const snapshotsPanel = page.locator('[data-testid="os-snapshots-panel"]');
      const snapshotsRefresh = page.locator('[data-testid="os-snapshots-refresh"]');
      check(
        "snapshot panel exposes refresh and preview workflow",
        (await snapshotsPanel.count()) > 0 && (await snapshotsRefresh.count()) > 0,
        (await snapshotsPanel.count()) > 0
          ? (await snapshotsPanel.first().innerText()).slice(0, 160)
          : "missing",
      );
    } else {
      check("snapshot panel exposes refresh and preview workflow", false, "toggle missing");
    }
  } else {
    check("system values safety bar renders", false, "system values tab not found");
  }
  const terminalRead = await api("env_terminal", { action: "read" });
  check(
    "env_terminal read reports PATH boundary",
    terminalRead.body.data?.action === "read" &&
      terminalRead.body.data?.hostShell?.pathInjection?.allowed === false &&
      terminalRead.body.data?.hostShell?.pathInjection?.namespace === "DSH_*" &&
      Array.isArray(terminalRead.body.data?.terminal?.shells) &&
      Array.isArray(terminalRead.body.data?.hostShell?.shellEnv?.declared),
  );
  const launchRead = terminalRead.body.data?.hostShell?.launchEnvironment;
  const launchReadKeys = Array.isArray(launchRead?.keys) ? launchRead.keys : [];
  check(
    "env_terminal read reports launch provenance without values",
    typeof launchRead?.available === "boolean" &&
      (launchRead.available !== true ||
        (launchReadKeys.some((row) => row?.key === "PATH") &&
          launchReadKeys.some((row) => row?.key === "DSH_HOME") &&
          launchReadKeys.every((row) => !("value" in row)))),
  );
  const terminalSample = await api("env_terminal", { action: "sample" });
  check(
    "env_terminal sample returns summary or disabled state",
    terminalSample.body.data?.action === "sample" && typeof terminalSample.body.data?.sampled === "boolean",
  );
  const initialSampling = terminalRead.body.data?.terminal?.sampling?.enabled === true;
  const toggled = await api("env_terminal", {
    action: "configure",
    samplingEnabled: !initialSampling,
  });
  check(
    "env_terminal configure persists sampling switch",
    toggled.body.data?.action === "configure" &&
      toggled.body.data?.updated === true &&
      toggled.body.data?.sampling?.enabled === !initialSampling,
  );
  await api("env_terminal", { action: "configure", samplingEnabled: initialSampling });
  const variablesTab = page.getByText("变量", { exact: true }).first();
  if (await variablesTab.count()) {
    await variablesTab.click({ force: true });
    await page.waitForTimeout(500);
    const osTab = page.getByText("系统值", { exact: true }).first();
    if (await osTab.count()) {
      await osTab.click({ force: true });
      await page.waitForTimeout(1500);
      const osBody = await page.locator("body").innerText();
      check(
        "os scan status renders",
        /扫描于|正在扫描系统环境|扫描失败|当前宿主未提供扫描状态/u.test(osBody),
        osBody.slice(0, 240),
      );
    } else {
      check("os scan status renders", false, "系统值 tab not found");
    }
  } else {
    check("os scan status renders", false, "变量 tab not found");
  }

  await page.getByText("总览", { exact: true }).first().click({ force: true });
  await page.waitForTimeout(1200);
  let overviewText = await page.locator("body").innerText();
  for (let attempt = 0; attempt < 10 && overviewText.includes("启动扫描中"); attempt += 1) {
    await page.waitForTimeout(500);
    overviewText = await page.locator("body").innerText();
  }
  const systemCard = /系统环境\s*→?\s*([0-9]+\/[0-9]+)/u.exec(overviewText);
  check("system env startup card", Boolean(systemCard), systemCard?.[1] ?? "card not found");
  check(
    "system env scan settled",
    !overviewText.includes("启动扫描中") && !overviewText.includes("正在扫描系统环境"),
    overviewText.slice(0, 240),
  );
  check(
    "project row offers variables",
    overviewText.includes("e2e-demo") && overviewText.includes("查看变量"),
  );
  const customizeOverview = page.getByText("自定义总览", { exact: true }).first();
  if (await customizeOverview.count()) {
    await customizeOverview.click({ force: true });
    await page.waitForTimeout(250);
    const customizeText = await page.locator("body").innerText();
    check(
      "overview customize panel opens",
      customizeText.includes("总览界面自定义") &&
        customizeText.includes("指标卡片") &&
        customizeText.includes("显示分区"),
    );
    const compactOverview = page
      .locator(".dsh-env-customize label")
      .filter({ hasText: "紧凑模式" })
      .first()
      .locator("input");
    await compactOverview.check();
    await page.waitForTimeout(200);
    check(
      "overview compact class applies",
      (await page.locator(".dsh-env-overview.dsh-env-compact").count()) === 1,
    );
    await page.getByText("恢复默认", { exact: true }).first().click({ force: true });
    await page.waitForTimeout(200);
    check(
      "overview customization resets",
      (await page.locator(".dsh-env-overview.dsh-env-compact").count()) === 0,
    );
    await page.getByText("完成", { exact: true }).first().click({ force: true });
    await page.waitForTimeout(200);
    const metricJump = page.locator(".dsh-env-metric-jump").first();
    if (await metricJump.count()) {
      await metricJump.click({ force: true });
      await page.waitForTimeout(500);
      check(
        "overview metric jump navigates",
        (await page.getByPlaceholder("筛选键或来源").count()) > 0,
      );
      await page.getByText("总览", { exact: true }).first().click({ force: true });
      await page.waitForTimeout(500);
    } else {
      check("overview metric jump navigates", false, "metric jump button missing");
    }
  } else {
    check("overview customize panel opens", false, "自定义总览 missing");
    check("overview compact class applies", false, "自定义总览 missing");
    check("overview customization resets", false, "自定义总览 missing");
  }

  const openScope = page.getByText("查看变量", { exact: true }).first();
  if (await openScope.count()) {
    await openScope.click({ force: true });
    await page.waitForTimeout(1200);
    const body = await page.locator("body").innerText();
    check("named project scope page", body.includes("项目 · e2e-demo"), body.slice(0, 160));
  } else {
    check("named project scope page", false, "查看变量 not found");
  }

  await page.getByText("总览", { exact: true }).first().click({ force: true });
  await page.waitForTimeout(1000);
  const activateButton = page.getByText("激活", { exact: true }).first();
  if (await activateButton.count()) {
    await activateButton.click({ force: true });
    await page.waitForTimeout(1000);
    const modalBody = await page.locator("body").innerText();
    check(
      "activation preview modal",
      modalBody.includes("确认激活") &&
        modalBody.includes("E2E_PROJECT_KEY") &&
        modalBody.includes("新增"),
    );
    const confirm = page.getByText("确认激活", { exact: true }).first();
    if (await confirm.count()) {
      await confirm.click({ force: true });
      await page.waitForTimeout(1500);
      const after = await page.locator("body").innerText();
      check("project activated from preview", after.includes("已激活") && after.includes("当前"));
    } else {
      check("project activated from preview", false, "confirm button missing");
    }
  } else {
    check("activation preview modal", false, "激活 not found");
    check("project activated from preview", false, "激活 not found");
  }

  const reopenScope = page.getByText("查看变量", { exact: true }).first();
  if (await reopenScope.count()) {
    // The activation result stays in a modal on some host builds; close it so
    // the overview button is not covered by the overlay when we click.
    const closeActivation = page.getByText("关闭", { exact: true }).last();
    if (await closeActivation.count()) {
      await closeActivation.click({ force: true });
      await page.waitForTimeout(300);
    }
    await reopenScope.click({ force: true });
    await page.waitForTimeout(600);
    // Activation writes a plan first; give the variables page time to mount
    // instead of sampling the shell right after the click.
    await page
      .getByText("项目 · e2e-demo", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout: 5_000 })
      .catch(() => undefined);
    await page
      .getByText("E2E_PROJECT_KEY", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout: 5_000 })
      .catch(() => undefined);
    const body = await page.locator("body").innerText();
    check(
      "named project variables after activation",
      body.includes("项目 · e2e-demo") &&
        body.includes("E2E_PROJECT_KEY") &&
        body.includes("from-marker"),
      body.slice(0, 200),
    );
  } else {
    check("named project variables after activation", false, "查看变量 not found");
  }

  const activatedEntries = await api("env_list", { scope: "project:e2e-demo" });
  check(
    "project entries applied",
    Array.isArray(activatedEntries.body.data?.entries) &&
      activatedEntries.body.data.entries.some(
        (entry) => entry.key === "E2E_PROJECT_KEY" && entry.value === "from-marker",
      ),
  );

}
