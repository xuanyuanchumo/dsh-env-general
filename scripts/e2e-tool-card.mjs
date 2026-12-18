#!/usr/bin/env node
/**
 * Real-host tool-card E2E.
 *
 * The test drives a genuine DSH web session with a mock OpenAI-compatible
 * provider. The provider asks the model-facing `env_os` tool to read the
 * project scope; the host then emits `tool.call.toolview`, which the client
 * plugin must render as a compact, value-free card.
 *
 * This is intentionally separate from `e2e-sandbox.mjs`: that script exercises
 * the HTTP API with a local token, while this one crosses the model -> tool
 * runtime -> toolview slot path and therefore catches lossless-JSON and
 * presentation-registration regressions that HTTP tests cannot see.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createPortProbe } from "node:net";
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
const profile = `dsh-env-card-${suffix}`;
const sandbox = await mkdtemp(join(tmpdir(), "dsh-env-card-"));
const home = join(sandbox, "home");
const env = { ...process.env, DSH_HOME: home, MOCK_API_KEY: "test" };
const checks = [];
const errors = [];
let web;
let mock;
let browser;

function check(name, ok, detail = "") {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

async function freePort() {
  const socket = createPortProbe();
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
  return [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]
    .filter(Boolean)
    .find((path) => existsSync(path));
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

async function stopChild(child) {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    await execFileAsync("taskkill", ["/pid", String(child.pid), "/T", "/F"]).catch(() => {});
  } else {
    child.kill("SIGTERM");
  }
}

function messageText(message) {
  if (typeof message?.content === "string") return message.content;
  if (!Array.isArray(message?.content)) return "";
  return message.content
    .map((block) => (typeof block?.text === "string" ? block.text : ""))
    .join(" ");
}

/**
 * Minimal OpenAI-compatible SSE server. It distinguishes DSH's session-title
 * request from the real turn, asks `env_os` once, and then answers after the
 * host sends the tool result back.
 */
async function startMock() {
  const port = await freePort();
  const state = { toolCalls: 0, titleRequests: 0, completions: 0 };
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (request.method === "GET" && request.url?.endsWith("/models")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ object: "list", data: [{ id: "mock-tool", object: "model" }] }),
      );
      return;
    }
    let payload = {};
    try {
      payload = JSON.parse(body);
    } catch {
      // A malformed body still gets a valid SSE response so the host reports
      // the protocol issue instead of hanging.
    }
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    const title = messages.some((message) =>
      messageText(message).includes("Create a concise title"),
    );
    const hasToolResult = messages.some((message) => message.role === "tool");
    if (title) state.titleRequests += 1;
    else if (hasToolResult) state.completions += 1;
    else state.toolCalls += 1;

    const base = {
      id: `chatcmpl-${state.toolCalls + state.completions + state.titleRequests}`,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "mock-tool",
    };
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const send = (delta, finish) => {
      response.write(
        `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );
    };
    if (title) {
      send({ role: "assistant", content: "系统环境检查" }, null);
      send({}, "stop");
    } else if (hasToolResult) {
      send({ role: "assistant", content: "已读取系统环境变量状态。" }, null);
      send({}, "stop");
    } else {
      send(
        {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call_mock_env_os",
              type: "function",
              function: { name: "env_os", arguments: '{"action":"read","scope":"project"}' },
            },
          ],
        },
        null,
      );
      send({}, "tool_calls");
    }
    response.write("data: [DONE]\n\n");
    response.end();
  });
  await new Promise((done) => server.listen(port, "127.0.0.1", done));
  mock = { child: { pid: undefined }, close: () => new Promise((done) => server.close(done)) };
  return { port, state };
}

async function dismissOnboarding(page) {
  const onboarding = page.getByText(/开始使用|预览版说明/).first();
  for (let attempt = 0; attempt < 12 && !(await onboarding.count()); attempt += 1) {
    await page.waitForTimeout(200);
  }
  if (!(await onboarding.count())) return;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const proceed = page.getByRole("button", { name: /继续|开始使用|知道了/ }).first();
    if (!(await proceed.count())) break;
    try {
      await proceed.waitFor({ state: "visible", timeout: 2_000 });
      if (!(await proceed.isEnabled())) {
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

async function main() {
  const chrome = chromePath();
  if (!chrome) throw new Error("Chrome not found; set CHROME_PATH to run the card E2E");
  console.log(`profile=${profile}\nsandbox=${sandbox}\nchrome=${chrome}`);

  await dsh([profile, "--from-default-profile", "web", "--dump-config"]);
  const profileDir = join(home, "profiles", profile);
  check("profile created", existsSync(profileDir), profileDir);
  await dsh(["plugin", "--profile", profile, "add", ...packages.map((path) => `link:${path}`)]);

  const mockServer = await startMock();
  const patch = join(profileDir, "cordis.patch.yml");
  await writeFile(
    patch,
    `- id: agent-default-model
  config:
    provider: mock
    model: mock-tool
- insert:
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
    - id: llm-pi-ai-mock
      name: '@deepseek-ai/dsh-llm-pi-ai/provider'
      config:
        provider: mock
        displayName: Mock Tool Provider
        apiKeyEnv: MOCK_API_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:${mockServer.port}/v1
        models:
          - id: mock-tool
            name: Mock Tool Model
`,
    "utf8",
  );

  const port = await freePort();
  web = spawn("dsh", [profile, "--no-open", "--port", String(port)], {
    cwd: root,
    env,
    shell: true,
  });
  const { url } = await waitForUrl(web);

  browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  await page.goto(url, { waitUntil: "networkidle", timeout: 90_000 });
  await dismissOnboarding(page);

  const composer = page.locator("[contenteditable=true]").first();
  await composer.waitFor({ state: "visible", timeout: 20_000 });
  await composer.click();
  await composer.fill("请调用 env_os 读取系统环境变量状态");
  await composer.press("Enter");

  // A completed turn folds both its outer duration row and the inner process
  // group. Expand both with the host's own controls, then assert the card that
  // a user actually sees rather than a hidden DOM copy.
  const turn = page.locator('button[data-turn-process="1"]').first();
  await turn.waitFor({ state: "visible", timeout: 60_000 });
  if ((await turn.getAttribute("aria-expanded")) !== "true") {
    await turn.click();
    await page.waitForTimeout(400);
  }
  check("turn process expanded", (await turn.getAttribute("aria-expanded")) === "true");

  const group = page
    .locator("div[data-step-process]:has(.dsh-env-toolview) button[data-process-activity]")
    .first();
  await group.waitFor({ state: "visible", timeout: 30_000 });
  if ((await group.getAttribute("aria-expanded")) !== "true") {
    await group.click();
    await page.waitForTimeout(400);
  }
  check("tool process group expanded", (await group.getAttribute("aria-expanded")) === "true");

  const card = page.locator('.dsh-env-toolview[data-tool="env_os"]').first();
  await card.waitFor({ state: "visible", timeout: 30_000 });
  check("toolview rendered", await card.isVisible());
  check("toolview result phase", (await card.getAttribute("data-phase")) === "result");
  check(
    "toolview accessible group",
    (await card.getAttribute("role")) === "group" &&
      (await card.getAttribute("aria-label")) === "系统环境",
  );

  const title = (await card.locator(".dsh-env-toolview-title").innerText()).trim();
  const badges = await card
    .locator(".dsh-env-badge")
    .evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? "").trim()));
  const domains = await card
    .locator(".dsh-env-toolview-domains .dsh-env-badge")
    .evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? "").trim()));
  const meta = await card
    .locator(".dsh-env-toolview-meta-item")
    .evaluateAll((nodes) => nodes.map((node) => (node.textContent ?? "").trim()));
  const html = await card.evaluate((node) => node.outerHTML);

  check("card title", title === "系统环境", title);
  check("action badge", badges.includes("读取"), badges.join(" | "));
  check("scope badge", badges.includes("项目"), badges.join(" | "));
  check(
    "domain rows",
    domains.length >= 2 &&
      domains.some((text) => /^Shell \d+$/u.test(text)) &&
      domains.every((text) => /\d+$/u.test(text)),
    domains.join(" | "),
  );
  check(
    "read summary",
    meta.some((text) => text.includes("各域") && text.includes("项")),
    meta.join(" | "),
  );
  check(
    "scan metadata",
    meta.some((text) => /\d+\/\d+ 域/u.test(text)),
    meta.join(" | "),
  );
  check(
    "no raw values in card",
    !/C:\\Users|D:\\|HKCU\\Environment/u.test(html.replace(/title="[^"]*"/gu, "")),
    "card shows counts and labels only",
  );
  check(
    "mock tool call issued",
    mockServer.state.toolCalls === 1,
    `calls=${mockServer.state.toolCalls}`,
  );
  check(
    "mock final completion issued",
    mockServer.state.completions === 1,
    `completions=${mockServer.state.completions}`,
  );
  const body = await page.locator("body").innerText();
  check("assistant final text", body.includes("已读取系统环境变量状态"));
  check("no browser errors", errors.length === 0, errors.slice(0, 3).join(" | "));

  await page.screenshot({ path: join(root, "dist", "e2e-tool-card.png"), fullPage: false });
  await writeFile(
    join(root, "dist", "e2e-tool-card.json"),
    `${JSON.stringify(
      {
        profile,
        url: url.replace(/token=[^&]+/u, "token=redacted"),
        card: { title, badges, domains, meta },
        mock: mockServer.state,
        checks,
        errors,
      },
      null,
      2,
    )}\n`,
  );
}

try {
  await main();
} catch (error) {
  check("card E2E run", false, error.message);
  console.error(error);
  if (errors.length > 0) console.error("browser errors:\n" + errors.join("\n"));
} finally {
  if (browser) await browser.close().catch(() => {});
  await stopChild(web);
  await mock?.close().catch(() => {});
  await rm(sandbox, { recursive: true, force: true }).catch(() => {});
}

const failed = checks.filter((item) => !item.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
