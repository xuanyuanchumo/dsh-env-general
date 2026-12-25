import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
export const root = resolve(import.meta.dirname, "..");
export const packages = ["core", "system", "runtime", "tools", "client"].map((name) =>
  join(root, "packages", name),
);
export const suffix = `${process.pid}-${Date.now().toString(36)}`;
export const profile = `dsh-env-e2e-${suffix}`;
export const sandbox = await mkdtemp(join(tmpdir(), "dsh-env-e2e-"));
export const env = { ...process.env, DSH_HOME: join(sandbox, "home") };
export const profileDir = join(sandbox, "home", "profiles", profile);
export const projectDir = join(sandbox, "demo-project");
export const checks = [];
export const errors = [];
export const state = { expected413Errors: 0 };
export function check(name, ok, detail = "") {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

export async function waitUntil(predicate, timeoutMs = 6_000, intervalMs = 100) {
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

export async function freePort() {
  const socket = createServer();
  await new Promise((done) => socket.listen(0, "127.0.0.1", done));
  const address = socket.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((done) => socket.close(done));
  if (!port) throw new Error("could not allocate a port");
  return port;
}

export async function dsh(args, timeout = 300_000) {
  const result = await execFileAsync("dsh", args, {
    cwd: root,
    env,
    shell: true,
    timeout,
    maxBuffer: 10 * 1024 * 1024,
  });
  return `${result.stdout}\n${result.stderr}`;
}

export function chromePath() {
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

export function waitForUrl(child, timeoutMs = 90_000) {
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

export async function stopServer(server) {
  if (!server?.pid) return;
  if (process.platform === "win32") {
    await execFileAsync("taskkill", ["/pid", String(server.pid), "/T", "/F"]).catch(() => {});
  } else {
    server.kill("SIGTERM");
  }
}
export async function dismissOnboarding(page) {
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

export async function openPanel(page) {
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
export function createApi(page) {
  return async (name, args) =>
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
    );;
}
export async function writeProjectFixtures() {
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
}
export function attachPageErrorTracking(page) {
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = `console: ${message.text()}`;
    // The intentional 413 probe below is a successful assertion, but Chrome
    // still logs the failed network request. Consume that one expected error
    // without weakening the final "no browser errors" check for real failures.
    if (state.expected413Errors > 0 && message.text().includes("413 (Payload Too Large)")) {
      state.expected413Errors -= 1;
      return;
    }
    errors.push(text);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
}
