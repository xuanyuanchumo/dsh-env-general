import { execFile, spawn } from "node:child_process";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const gitTarget = process.argv[2] === "--git" ? process.argv[3] : undefined;
const useTarball = process.argv[2] === "--tgz";
const version = (await readFile(join(root, "VERSION"), "utf8")).trim();
const packageDir = useTarball
  ? join(root, "dist", `dsh-env-general-${version}.tgz`)
  : process.argv[2] && !gitTarget
    ? resolve(process.argv[2])
    : join(root, "github-package");
const manifest = gitTarget
  ? { version }
  : useTarball
    ? { version }
    : JSON.parse(await readFile(join(packageDir, "package.json"), "utf8"));
const installTarget = gitTarget ?? `file:${packageDir.replaceAll("\\", "/")}`;
const profile = `dsh-env-pkg-${process.pid}-${Date.now().toString(36)}`;
const sandbox = await mkdtemp(join(tmpdir(), "dsh-env-package-"));
const env = { ...process.env, DSH_HOME: join(sandbox, "home") };
let child;
const checks = [];

function check(name, ok, detail = "") {
  checks.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

const dshBin = process.env.DSH_BIN;
const dshIsNodeScript = Boolean(dshBin && /\.[cm]?js$/iu.test(dshBin));
const dshLabel = dshBin
  ? `${dshBin} (${dshIsNodeScript ? `node ${process.version}` : "command"})`
  : "dsh (PATH)";

// DSH_BIN accepts either a Node entry script (run with this process's node)
// or a CLI executable/wrapper such as the desktop bundle's dsh.cmd. Both the
// one-shot CLI calls and the long-running web server must use the same host.
function dshInvocation(args) {
  if (!dshBin) return ["dsh", args, true];
  if (dshIsNodeScript) return [process.execPath, [dshBin, ...args], false];
  // Quote command paths so spaces in the installation directory survive the
  // shell hop on Windows.
  return [process.platform === "win32" ? `"${dshBin}"` : dshBin, args, true];
}

async function dsh(args, timeout = 300_000) {
  const [file, argv, shell] = dshInvocation(args);
  const result = await execFileAsync(file, argv, {
    cwd: root,
    env,
    shell,
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
  return `${result.stdout}\n${result.stderr}`;
}

function waitForUrl(timeoutMs = 90_000) {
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
      resolveUrl({ url: match[1], base: new URL(match[1]).origin, output });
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
  if (!child?.pid) return;
  if (process.platform === "win32") {
    await execFileAsync("taskkill", ["/pid", String(child.pid), "/T", "/F"]).catch(() => {});
  } else {
    child.kill("SIGTERM");
  }
  child = undefined;
}

try {
  console.log(`dsh=${dshLabel}\nprofile=${profile}\ntarget=${installTarget}\nsandbox=${sandbox}`);
  await dsh(["--profile", profile, "--from-default-profile", "web", "--dump-config"], 180_000);
  await dsh(["plugin", "--profile", profile, "add", installTarget], 300_000);
  check("package installs into a fresh profile", true);
  const [serverFile, serverArgs, serverShell] = dshInvocation([
    "--profile",
    profile,
    "--no-open",
    "--port",
    "0",
  ]);
  child = spawn(serverFile, serverArgs, {
    cwd: root,
    env,
    shell: serverShell,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const { url, base } = await waitForUrl();
  check("web server starts from the packaged plugin", Boolean(url));

  const health = await fetch(`${base}/api/dsh-env/health`).then((response) => response.json());
  check(
    "health reports the packaged version",
    health?.ok === true && health?.data?.version === manifest.version,
    `${health?.data?.name}@${health?.data?.version}`,
  );

  const panel = await fetch(url);
  const html = await panel.text();
  console.log(`panel response: ${panel.status}, ${html.length} bytes`);

  const cookies = panel.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
  const overview = await fetch(`${base}/api/dsh-env/overview?mode=summary`, {
    headers: cookies ? { cookie: cookies } : {},
  }).then((response) => response.json());
  check(
    "overview exposes the six scopes",
    overview?.ok === true && overview?.data?.scopes?.length === 6,
    `${overview?.data?.scopes?.length ?? 0} scopes`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.stack : error);
  check("package smoke test completed", false);
} finally {
  await stopServer();
  await rm(sandbox, { recursive: true, force: true }).catch(() => {});
}

const passed = checks.filter((row) => row.ok).length;
console.log(`\n${passed}/${checks.length} checks passed`);
if (passed !== checks.length) process.exit(1);
