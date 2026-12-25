import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import {
  chromePath,
  envDoc,
  freePort,
  loadHost,
  measure,
  tool,
  verifyPagination,
  waitForUrl,
} from "./first-screen-helpers.mjs";
const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const packages = ["core", "system", "runtime", "tools", "client"].map((name) =>
  join(root, "packages", name),
);
const suffix = `${process.pid}-${Date.now().toString(36)}`;
const profileName = `dsh-env-first-${suffix}`;
const sandbox = await mkdtemp(join(tmpdir(), "dsh-env-first-"));
const env = { ...process.env, DSH_HOME: join(sandbox, "home") };
const profileDir = join(sandbox, "home", "profiles", profileName);
const samples = [];
const seedScopes = ["project", "dshGlobal", "profile", "session"];
const entryCount = 2_000;
let server;
let browser;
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
async function stopServer() {
  if (!server?.pid) return;
  if (process.platform === "win32") {
    await execFileAsync("taskkill", ["/pid", String(server.pid), "/T", "/F"]).catch(() => {});
  } else {
    server.kill("SIGTERM");
  }
  server = undefined;
}
async function main() {
  const chrome = chromePath();
  if (!chrome) throw new Error("Chrome not found; set CHROME_PATH to run the browser test");
  console.log(`profile=${profileName}\nsandbox=${sandbox}\nchrome=${chrome}`);

  await dsh([profileName, "--from-default-profile", "web", "--dump-config"]);
  await dsh(["plugin", "--profile", profileName, "add", ...packages.map((path) => `link:${path}`)]);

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
  server = spawn("dsh", [profileName, "--no-open", "--port", String(port)], {
    cwd: root,
    env,
    shell: true,
  });
  const { url } = await waitForUrl(server);
  console.log(`url=${url.replace(/token=[^&]+/u, "token=redacted")}`);

  browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-gpu",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
    ],
  });
  console.log(`chromeVersion=${browser.version()}`);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  await loadHost(page, url);

  const seeded = [];
  for (const scope of seedScopes) {
    const prefix = `DSH_FS_${scope.replace(/[^a-z0-9]/giu, "_").toUpperCase()}`;
    const result = await tool(page, "env_import", {
      scope,
      content: envDoc(prefix, entryCount),
      dryRun: false,
    });
    seeded.push({ scope, ...result });
    console.log(
      `seed ${scope}: ${result.ok ? "ok" : "fail"} count=${result.count ?? "?"} error=${result.error ?? "-"}`,
    );
  }
  const counted = [];
  for (const scope of seedScopes) {
    const result = await tool(page, "env_list", { scope, limit: 0 });
    counted.push({ scope, total: result.total, ok: result.ok });
  }
  const expectedTotal = counted.reduce((sum, row) => sum + (row.total ?? 0), 0);
  console.log(`expected scopes total=${expectedTotal}`);
  if (expectedTotal < entryCount) throw new Error("seed did not produce the expected entries");

  await page.screenshot({ path: join(root, "dist", "first-screen-seeded.png"), fullPage: false });

  for (let index = 0; index < 5; index += 1) {
    await loadHost(page, url);
    const result = await measure(page, root);
    const summaryResponses = result.responses.filter((row) => row.url.includes("mode=summary"));
    const fullResponses = result.responses.filter((row) => !row.url.includes("mode=summary"));
    const summaryResource = result.resources.find((row) => row.url.includes("mode=summary"));
    const fullResource = result.resources.find((row) => !row.url.includes("mode=summary"));
    const sample = {
      sample: index + 1,
      armed: result.armed,
      summaryVisibleMs: result.summaryVisibleMs,
      fullVisibleMs: result.fullVisibleMs,
      summaryStatus: summaryResponses[0]?.status ?? null,
      summaryBytes: summaryResponses[0]?.bytes ?? null,
      summaryEtag: summaryResponses[0]?.etag ?? null,
      summaryFetchMs: summaryResource?.duration ?? null,
      fullStatus: fullResponses[0]?.status ?? null,
      fullBytes: fullResponses[0]?.bytes ?? null,
      fullEtag: fullResponses[0]?.etag ?? null,
      fullFetchMs: fullResource?.duration ?? null,
      fullFields: fullResponses[0]?.fields ?? null,
      summaryFields: summaryResponses[0]?.fields ?? null,
    };
    samples.push(sample);
    console.log(
      `run ${sample.sample}: summary=${sample.summaryVisibleMs.toFixed(1)}ms ` +
        `full=${sample.fullVisibleMs.toFixed(1)}ms ` +
        `summaryBytes=${sample.summaryBytes ?? "?"} fullBytes=${sample.fullBytes ?? "?"} ` +
        `fetch=${sample.summaryFetchMs?.toFixed?.(1) ?? "?"}/${sample.fullFetchMs?.toFixed?.(1) ?? "?"}ms`,
    );
  }

  await page.screenshot({ path: join(root, "dist", "first-screen.png"), fullPage: false });
  const pagination = await verifyPagination(page);
  console.log(
    `pagination: ${pagination.first}; afterMore=${pagination.afterMore ?? "n/a"}; ` +
      `effectiveLoaded=${pagination.effectiveLoaded}`,
  );

  const sorted = (values) =>
    values.filter((value) => typeof value === "number").sort((a, b) => a - b);
  const median = (values) => {
    const rows = sorted(values);
    if (!rows.length) return null;
    return rows[Math.floor(rows.length / 2)];
  };
  const result = {
    measuredAt: new Date().toISOString(),
    platform: process.platform,
    node: process.version,
    chrome: browser.version(),
    viewport: { width: 1440, height: 900 },
    headless: true,
    slotsPerScope: entryCount,
    seeded,
    counted,
    expectedTotal,
    errors,
    pagination,
    samples,
    median: {
      summaryVisibleMs: median(samples.map((row) => row.summaryVisibleMs)),
      fullVisibleMs: median(samples.map((row) => row.fullVisibleMs)),
      summaryBytes: median(samples.map((row) => row.summaryBytes)),
      fullBytes: median(samples.map((row) => row.fullBytes)),
    },
  };
  await writeFile(join(root, "dist", "first-screen.json"), `${JSON.stringify(result, null, 2)}\n`);
  console.log(
    `median summary=${result.median.summaryVisibleMs?.toFixed(1)}ms full=${result.median.fullVisibleMs?.toFixed(1)}ms`,
  );
  console.log(`errors=${errors.length}`);
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  await stopServer();
  await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  await rm(sandbox, { recursive: true, force: true }).catch(() => {});
}
