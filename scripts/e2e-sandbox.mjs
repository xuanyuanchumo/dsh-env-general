import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright-core";

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const packages = ["core", "system", "runtime", "tools", "client"].map((name) =>
  join(root, "packages", name),
);
const suffix = `${process.pid}-${Date.now().toString(36)}`;
const profile = `dsh-env-e2e-${suffix}`;
const sandbox = await mkdtemp(join(tmpdir(), "dsh-env-e2e-"));
const env = { ...process.env, DSH_HOME: join(sandbox, "home") };
const profileDir = join(sandbox, "home", "profiles", profile);
const projectDir = join(sandbox, "demo-project");
const checks = [];
const errors = [];
let expected413Errors = 0;
let server;
let browser;

function check(name, ok, detail = "") {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

async function waitUntil(predicate, timeoutMs = 6_000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await predicate()) return true;
    } catch {
      // The page can be mid-render while a panel swaps payloads; retry.
    }
    await new Promise((done) => setTimeout(done, intervalMs));
  }
  try {
    return Boolean(await predicate());
  } catch {
    return false;
  }
}

async function freePort() {
  const socket = createServer();
  await new Promise((done) => socket.listen(0, "127.0.0.1", done));
  const address = socket.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((done) => socket.close(done));
  if (!port) throw new Error("could not allocate a port");
  return port;
}

async function dsh(args, timeout = 300_000) {
  const result = await execFileAsync("dsh", args, {
    cwd: root,
    env,
    shell: true,
    timeout,
    maxBuffer: 10 * 1024 * 1024,
  });
  return `${result.stdout}\n${result.stderr}`;
}

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  return candidates.find((path) => existsSync(path));
}

function waitForUrl(child, timeoutMs = 90_000) {
  return new Promise((resolveUrl, reject) => {
    let output = "";
    const timer = setTimeout(
      () => reject(new Error(`server did not start:\n${output}`)),
      timeoutMs,
    );
    const onData = (chunk) => {
      output += String(chunk);
      const match = output.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/u);
      if (!match?.[1]) return;
      clearTimeout(timer);
      resolveUrl({ url: match[1], output });
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited ${code}:\n${output}`));
    });
  });
}

async function stopServer() {
  if (!server?.pid) return;
  if (process.platform === "win32") {
    await execFileAsync("taskkill", ["/pid", String(server.pid), "/T", "/F"]).catch(() => {});
  } else {
    server.kill("SIGTERM");
  }
  server = undefined;
}

async function dismissOnboarding(page) {
  const onboarding = page.getByText(/开始使用|预览版说明/).first();
  for (let attempt = 0; attempt < 12 && !(await onboarding.count()); attempt += 1) {
    await page.waitForTimeout(200);
  }
  if (!(await onboarding.count())) return;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const proceed = page.getByRole("button", { name: /继续|开始使用|知道了/ }).first();
    if (!(await proceed.count())) break;
    try {
      await proceed.waitFor({ state: "visible", timeout: 2_000 });
      if (!(await proceed.isEnabled())) {
        // Some onboarding steps keep "继续" disabled until a choice is made.
        // Escape closes the modal without waiting for a 30 s click timeout.
        await page.keyboard.press("Escape");
        break;
      }
      await proceed.click({ timeout: 5_000 });
    } catch {
      await page.keyboard.press("Escape");
      break;
    }
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(500);
}

async function openPanel(page) {
  // The sidebar row and the collapsed rail can both carry this label; a
  // force-click on the first match may hit a hidden copy and leave the panel
  // unopened. Restrict the locator to visible buttons.
  const opener = page
    .locator("button:visible")
    .filter({ hasText: /^环境(与运行时)?$/u })
    .first();
  await opener.waitFor({ state: "visible", timeout: 20_000 });
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if ((await page.locator("body").innerText()).includes("DSH 全局")) return true;
    await opener.click({ force: true });
    await page.waitForTimeout(700);
  }
  return (await page.locator("body").innerText()).includes("DSH 全局");
}

async function main() {
  const chrome = chromePath();
  if (!chrome) throw new Error("Chrome not found; set CHROME_PATH to run the browser sandbox");
  console.log(`profile=${profile}\nsandbox=${sandbox}\nchrome=${chrome}`);

  await dsh([profile, "--from-default-profile", "web", "--dump-config"]);
  check("profile created", existsSync(profileDir), profileDir);
  await dsh(["plugin", "--profile", profile, "add", ...packages.map((path) => `link:${path}`)]);

  await mkdir(projectDir, { recursive: true });
  await writeFile(
    join(projectDir, ".dshenv.toml"),
    '[project]\nname = "e2e-demo"\n[env]\nE2E_PROJECT_KEY = "from-marker"\n',
    "utf8",
  );
  await writeFile(join(projectDir, ".nvmrc"), "20.11.1\n", "utf8");
  await writeFile(join(projectDir, ".ruby-version"), "ruby-3.3.2\n", "utf8");
  await writeFile(join(projectDir, "mise.toml"), '[tools]\npython = "3.12.2"\n', "utf8");
  await writeFile(
    join(projectDir, "package.json"),
    JSON.stringify({ volta: { node: "22.0.0" }, packageManager: "pnpm@9.15.4" }),
    "utf8",
  );

  const patch = join(profileDir, "cordis.patch.yml");
  await writeFile(
    patch,
    `- insert:
    - id: dsh-env-core
      name: dsh-env-core
      config: { storageBackend: json, allowSystemWrite: false }
    - id: dsh-env-system
      name: dsh-env-system
      config: { allowSystemWrite: false, pathLedger: true, sanitizeEnv: true }
    - id: dsh-env-runtime
      name: dsh-env-runtime
      config: { defaultMirror: official, offline: true }
    - id: dsh-env-tools
      name: dsh-env-tools
      config: { dryRunByDefault: true, revealRequiresApproval: true, defaultScope: project, allowSystemWrite: false }
    - id: dsh-env-client
      name: dsh-env-client
      config: { enabled: true, maxBodyBytes: 262144, timeoutMs: 60000 }
`,
  );

  const port = await freePort();
  server = spawn("dsh", [profile, "--no-open", "--port", String(port)], {
    cwd: root,
    env,
    shell: true,
  });
  const { url } = await waitForUrl(server);

  browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = `console: ${message.text()}`;
    // The intentional 413 probe below is a successful assertion, but Chrome
    // still logs the failed network request. Consume that one expected error
    // without weakening the final "no browser errors" check for real failures.
    if (expected413Errors > 0 && message.text().includes("413 (Payload Too Large)")) {
      expected413Errors -= 1;
      return;
    }
    errors.push(text);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  await page.goto(url, { waitUntil: "networkidle", timeout: 90_000 });
  await dismissOnboarding(page);
  for (let index = 0; index < 5; index += 1) {
    const more = page.getByRole("button", { name: /^继续$/ }).first();
    if (!(await more.count())) break;
    try {
      await more.waitFor({ state: "visible", timeout: 2_000 });
      if (!(await more.isEnabled())) {
        await page.keyboard.press("Escape");
        break;
      }
      await more.click({ timeout: 5_000 });
    } catch {
      await page.keyboard.press("Escape");
      break;
    }
    await page.waitForTimeout(300);
  }

  const api = async (name, args) =>
    page.evaluate(
      async ({ name, args }) => {
        const response = await fetch("/api/dsh-env/tool", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ name, args }),
        });
        return { status: response.status, body: await response.json() };
      },
      { name, args },
    );

  const health = await page.evaluate(async () => {
    const response = await fetch("/api/dsh-env/health", { credentials: "include" });
    return { status: response.status, body: await response.json() };
  });
  check("health endpoint", health.status === 200 && health.body.ok === true);

  expected413Errors = 1;
  const oversize = await page.evaluate(async () => {
    const response = await fetch("/api/dsh-env/tool", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "env_list",
        args: { scope: "user", padding: "x".repeat(300000) },
      }),
    });
    return {
      status: response.status,
      body: await response.json(),
    };
  });
  await page.waitForTimeout(100);
  check(
    "oversized panel body returns 413",
    oversize.status === 413 && oversize.body?.error?.code === "E_TOO_LARGE",
  );

  const machine = await page.evaluate(async () => {
    const response = await fetch("/api/dsh-env/machine", { credentials: "include" });
    return { status: response.status, body: await response.json() };
  });
  check(
    "machine elevation guidance",
    machine.status === 200 &&
      machine.body.ok === true &&
      machine.body.data.mode === "cli" &&
      machine.body.data.canRelaunch === false &&
      !machine.body.data.command,
    `${machine.body.data?.mode} canRelaunch=${machine.body.data?.canRelaunch}`,
  );

  const events = await page.evaluate(async () => {
    const controller = new AbortController();
    const response = await fetch("/api/dsh-env/events", {
      credentials: "include",
      signal: controller.signal,
    });
    const reader = response.body.getReader();
    const first = await reader.read();
    await reader.cancel();
    controller.abort();
    return {
      status: response.status,
      contentType: response.headers.get("content-type") || "",
      first: new TextDecoder().decode(first.value),
    };
  });
  check(
    "SSE change stream opens",
    events.status === 200 &&
      events.contentType.includes("text/event-stream") &&
      /event: ready|retry:/u.test(events.first),
    events.contentType,
  );

  // Hosts without EventSource use the JSON long poll instead; it must answer
  // only after a shared document moves, not on a fixed interval.
  await page.evaluate(() => {
    window.__dshEnvPoll = fetch("/api/dsh-env/changes?cursor=0&timeoutMs=3000").then((response) =>
      response.json(),
    );
  });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const write = await api("env_set", {
    scope: "project",
    key: "DSH_ENV_E2E_POLL",
    value: "1",
    dryRun: false,
  });
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  const longPoll = await page.evaluate(async () => ({
    body: await window.__dshEnvPoll,
  }));
  check(
    "long-poll change endpoint",
    write.body?.ok === true && longPoll.body?.data?.changed === true,
    JSON.stringify({ write: write.body?.data, data: longPoll.body?.data }),
  );

  const overview = await page.evaluate(async () => {
    const response = await fetch("/api/dsh-env/overview?scope=project", { credentials: "include" });
    return { status: response.status, body: await response.json() };
  });
  check("overview endpoint", overview.status === 200 && overview.body.ok === true);
  check("six scopes", overview.body.data.scopes.length === 6);
  const runtimeRows = overview.body.data.runtimes;
  check("runtime families present", runtimeRows.length >= 3, String(runtimeRows.length));

  const set = await api("env_set", {
    scope: "project",
    key: "DSH_ENV_E2E",
    value: "sandbox-only",
    dryRun: false,
  });
  check("env_set applied", set.status === 200 && set.body.data.applied === 1);
  const read = await api("env_get", { scope: "project", key: "DSH_ENV_E2E" });
  check("env_get round-trip", read.body.data?.value === "sandbox-only");

  const osRead = await page.evaluate(async () => {
    const response = await fetch("/api/dsh-env/os?scope=project", { credentials: "include" });
    return { status: response.status, body: await response.json() };
  });
  const osDomains = osRead.body.data?.domains ?? [];
  check(
    "os inventory endpoint",
    osRead.status === 200 &&
      osRead.body.ok === true &&
      Array.isArray(osDomains) &&
      osDomains.some((row) => row.id === "user" && row.available) &&
      Array.isArray(osRead.body.data?.rows),
    JSON.stringify({
      domains: osDomains.map((row) => `${row.id}:${row.available}`),
      warnings: osRead.body.data?.warnings ?? [],
    }),
  );
  const osSafety = await api("env_os", { action: "safety" });
  check(
    "env_os safety reports the write guard",
    osSafety.status === 200 &&
      osSafety.body.data?.guard === "strict" &&
      Array.isArray(osSafety.body.data?.protectedKeys) &&
      osSafety.body.data.protectedKeys.length > 0 &&
      Array.isArray(osSafety.body.data?.paths) &&
      ["ok", "warn", "high"].includes(osSafety.body.data?.risk) &&
      osSafety.body.data?.hardening?.valueTypeWhitelist === true &&
      osSafety.body.data?.hardening?.hijackOrder === true &&
      osSafety.body.data?.hardening?.linkDetection === true &&
      osSafety.body.data?.hardening?.snapshots === true &&
      osSafety.body.data?.hardening?.snapshotEncryption === true &&
      osSafety.body.data?.hardening?.snapshotRestore === true &&
      osSafety.body.data?.hardening?.scopeLock === true &&
      Array.isArray(osSafety.body.data?.snapshots),
    JSON.stringify(osSafety.body.data ?? osSafety.body.error),
  );
  const osSnapshots = await api("env_os", { action: "snapshots" });
  check(
    "env_os snapshots lists values-free metadata",
    osSnapshots.status === 200 && Array.isArray(osSnapshots.body.data?.snapshots),
    JSON.stringify(osSnapshots.body.data ?? osSnapshots.body.error),
  );
  const importable = (osRead.body.data?.rows ?? []).find(
    (row) =>
      row.status === "os-only" &&
      String(row.key).length <= 24 &&
      !/(key|secret|token|password|credential)/iu.test(String(row.key)) &&
      !/[\r\n]/u.test(String(row.os?.value ?? "")) &&
      String(row.os?.value ?? "").length <= 120,
  );
  if (importable) {
    const osImport = await api("env_os", {
      action: "import",
      scope: "project",
      keys: [importable.key],
      dryRun: true,
    });
    check(
      "os import stages a plan",
      osImport.status === 200 && typeof osImport.body.data?.planId === "string",
      JSON.stringify(osImport.body.data ?? osImport.body.error),
    );
  } else {
    check("os import stages a plan", true, "no plain os-only key in this environment");
  }

  const ids = runtimeRows.map((row) => row.id);

  const bound = await api("env_project", {
    action: "bind",
    name: "e2e-demo",
    origin: projectDir,
    globs: [],
  });
  check("project bound", bound.body.data?.project?.id === "project:e2e-demo");

  const preview = await api("env_project", { action: "preview", cwd: projectDir });
  check(
    "project preview is read-only",
    preview.body.data?.found === true &&
      preview.body.data?.scope === "project:e2e-demo" &&
      preview.body.data?.active === false &&
      Array.isArray(preview.body.data?.set) &&
      preview.body.data.set[0]?.key === "E2E_PROJECT_KEY" &&
      preview.body.data.set[0]?.action === "add",
    JSON.stringify(preview.body.data?.set ?? null),
  );
  const currentAfterPreview = await api("env_project", { action: "current" });
  check(
    "preview does not activate",
    currentAfterPreview.body.data?.active === undefined,
    JSON.stringify(currentAfterPreview.body.data ?? null),
  );

  const selection = await api("runtime_select", { runtimeIds: ids.slice(0, 2) });
  check("runtime_select records choice", selection.body.data?.selected?.length === 2);
  const jobs = overview.body.data.jobs;
  check("selection starts no install job", jobs.length === 0);
  const restore = await api("runtime_select", { runtimeIds: ids });
  check("runtime selection restored", restore.body.data?.selected?.length === ids.length);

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
  const selectButton = page.getByText("自选配置", { exact: true }).first();
  if (await selectButton.count()) {
    await selectButton.click({ force: true });
    await waitUntil(
      async () => {
        const text = await page.locator("body").innerText();
        return text.includes("自选运行环境") && (await page.locator('input[type="checkbox"]').count()) >= ids.length;
      },
      4_000,
    );
    const body = await page.locator("body").innerText();
    const boxes = await page.locator('input[type="checkbox"]').count();
    check("runtime select modal", body.includes("自选运行环境") && boxes >= ids.length);
    const selectSearch = page.getByPlaceholder("搜索运行时").first();
    if (await selectSearch.count()) {
      await selectSearch.fill("zzzz-no-runtime");
      await page.waitForTimeout(120);
      const emptyShown = (await page.locator("body").innerText()).includes("没有匹配的运行时");
      await selectSearch.press("Escape");
      await page.waitForTimeout(120);
      check(
        "runtime select search escape",
        emptyShown && (await selectSearch.inputValue()) === "",
      );
      await page.getByText("清空", { exact: true }).first().click({ force: true });
      await waitUntil(
        async () =>
          (await page
            .locator('.dsh-env-select-row input[type="checkbox"]:checked')
            .count()) === 0,
        2_000,
      );
      const afterClear = await page
        .locator('.dsh-env-select-row input[type="checkbox"]:checked')
        .count();
      await page.getByText("全选", { exact: true }).first().click({ force: true });
      await waitUntil(
        async () => {
          const total = await page.locator('.dsh-env-select-row input[type="checkbox"]').count();
          const checked = await page
            .locator('.dsh-env-select-row input[type="checkbox"]:checked')
            .count();
          return total > 0 && checked === total;
        },
        2_000,
      );
      const totalRows = await page.locator('.dsh-env-select-row input[type="checkbox"]').count();
      const checkedRows = await page
        .locator('.dsh-env-select-row input[type="checkbox"]:checked')
        .count();
      check(
        "runtime select all clear",
        afterClear === 0 && totalRows > 0 && checkedRows === totalRows,
      );
    } else {
      check("runtime select search escape", false, "search input missing");
      check("runtime select all clear", false, "search input missing");
    }
    await page.getByText("取消", { exact: true }).first().click({ force: true });
  }
  const addRuntime = page.getByText("新增自定义", { exact: true }).first();
  if (await addRuntime.count()) {
    await addRuntime.click({ force: true });
    await page.waitForTimeout(300);
    const body = await page.locator("body").innerText();
    const inputs = await page.locator(".dsh-env-input").count();
    check("custom runtime modal", body.includes("新增自定义运行时") && inputs >= 8);
    await page.getByText("取消", { exact: true }).first().click({ force: true });
  }
  const sourceButton = page.getByText("源", { exact: true }).first();
  if (await sourceButton.count()) {
    await sourceButton.click({ force: true });
    await page.waitForTimeout(300);
    const body = await page.locator("body").innerText();
    check(
      "version sources modal",
      body.includes("版本源") &&
        body.includes("新增或覆盖用户源") &&
        body.includes("导入用户源") &&
        body.includes("导出用户源") &&
        body.includes("归档签名公钥（可选）") &&
        body.includes("索引签名公钥（可选）") &&
        body.includes("索引签名地址模板（可选）") &&
        body.includes("索引签名格式") &&
        body.includes("manifest · JSON 清单") &&
        body.includes("归档签名附加公钥（轮换，可选）") &&
        body.includes("索引签名附加公钥（轮换，可选）") &&
        body.includes("添加公钥"),
    );
    // Switching the index signature to manifest reveals the validity-cap input.
    const manifestSelect = page.locator('select:has(option[value="manifest"])').first();
    if (await manifestSelect.count()) {
      await manifestSelect.selectOption("manifest");
      await page.waitForTimeout(200);
      const manifestBody = await page.locator("body").innerText();
      check(
        "index manifest validity cap field",
        manifestBody.includes("清单最长有效期（天，默认 30，0 为不限）"),
      );
    }
    // Adding a rotation key reveals the revocation checkbox and expiry hint.
    const addKeyButton = page.getByText("添加公钥", { exact: true }).first();
    if (await addKeyButton.count()) {
      await addKeyButton.click({ force: true });
      await page.waitForTimeout(200);
      const keyBody = await page.locator("body").innerText();
      check(
        "keyring revocation and expiry fields",
        keyBody.includes("已吊销") &&
          keyBody.includes("任一未吊销且未过期的公钥验签通过即可；含主公钥最多 8 把。"),
      );
    }
    // v0.9.16: threshold, offline revocation list and archive algorithm fields.
    const policyBody = await page.locator("body").innerText();
    check(
      "threshold and revocation-list policy fields",
      policyBody.includes("归档签名阈值（M-of-N，1-8，默认 1）") &&
        policyBody.includes("归档签名吊销列表（密钥 id，逗号分隔）") &&
        policyBody.includes("离线吊销列表：列出的密钥 id 永不验签，无需逐把标记 revoked。") &&
        policyBody.includes("归档签名算法"),
    );
    // Choosing the GPG archive algorithm reveals the keyring trust-root input.
    const gpgSelect = page.locator('select:has(option[value="gpg"])').first();
    if (await gpgSelect.count()) {
      await gpgSelect.selectOption("gpg");
      await page.waitForTimeout(200);
      const gpgBody = await page.locator("body").innerText();
      check(
        "gpg keyring trust-root field",
        gpgBody.includes("GPG 仅用于归档分离签名；缺少 gpg 或 keyring 时失败关闭。"),
      );
      await gpgSelect.selectOption("ed25519-sha256");
      await page.waitForTimeout(150);
    }
    await page.getByText("关闭", { exact: true }).first().click({ force: true });
  }
  const importButton = page.getByText("导入项目版本", { exact: true }).first();
  if (await importButton.count()) {
    await importButton.click({ force: true });
    await page.waitForTimeout(800);
    const body = await page.locator("body").innerText();
    check(
      "runtime import modal",
      body.includes("从项目版本文件导入") &&
        body.includes(".nvmrc") &&
        body.includes("node") &&
        body.includes("需安装") &&
        body.includes("ruby") &&
        body.includes("无此族") &&
        body.includes("mise.toml") &&
        body.includes("package.json") &&
        body.includes("pnpm"),
      body.slice(0, 200),
    );
    await page.getByText("关闭", { exact: true }).last().click({ force: true });
  } else {
    check("runtime import modal", false, "导入项目版本 not found");
  }

  const lockButton = page.getByText("锁文件", { exact: true }).first();
  if (await lockButton.count()) {
    await lockButton.click({ force: true });
    await page.waitForTimeout(300);
    const body = await page.locator("body").innerText();
    check(
      "runtime lockfile modal",
      body.includes("运行时锁文件") &&
        body.includes("预览导出") &&
        body.includes("写入锁文件") &&
        body.includes("严格校验"),
      body.slice(0, 200),
    );
    await page.getByText("预览导出", { exact: true }).first().click({ force: true });
    await page.waitForTimeout(800);
    const previewBody = await page.locator("body").innerText();
    check(
      "runtime lockfile preview",
      previewBody.includes("预览完成") || previewBody.includes("尚未写入"),
      previewBody.slice(0, 240),
    );
    await page.getByText("关闭", { exact: true }).last().click({ force: true });
  } else {
    check("runtime lockfile modal", false, "锁文件 not found");
  }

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

  const result = {
    profile,
    url: url.replace(/token=[^&]+/u, "token=redacted"),
    checks,
    errors,
  };
  await writeFile(join(root, "dist", "e2e-sandbox.json"), `${JSON.stringify(result, null, 2)}\n`);
}

try {
  await main();
} catch (error) {
  check("sandbox run", false, error.message);
  console.error(error);
  if (errors.length > 0) console.error("browser errors:\n" + errors.join("\n"));
} finally {
  if (browser) await browser.close().catch(() => {});
  await stopServer();
  await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  await rm(sandbox, { recursive: true, force: true }).catch(() => {});
}

const failed = checks.filter((item) => !item.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
