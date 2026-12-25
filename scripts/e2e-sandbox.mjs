import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { runApiChecks } from "./e2e-sandbox-api.mjs";
import { runDialogChecks } from "./e2e-sandbox-dialogs.mjs";
import { runFinalizeChecks } from "./e2e-sandbox-finalize.mjs";
import { runPanelChecks } from "./e2e-sandbox-panel.mjs";
import { runRuntimeChecks } from "./e2e-sandbox-runtimes.mjs";
import {
  attachPageErrorTracking,
  check,
  checks,
  chromePath,
  createApi,
  dismissOnboarding,
  dsh,
  env,
  errors,
  freePort,
  packages,
  profile,
  profileDir,
  root,
  sandbox,
  stopServer,
  waitForUrl,
  writeProjectFixtures,
} from "./e2e-sandbox-support.mjs";

let server;
let browser;

async function main() {
  const chrome = chromePath();
  if (!chrome) throw new Error("Chrome not found; set CHROME_PATH to run the browser sandbox");
  console.log(`profile=${profile}\nsandbox=${sandbox}\nchrome=${chrome}`);

  await dsh([profile, "--from-default-profile", "web", "--dump-config"]);
  check("profile created", existsSync(profileDir), profileDir);
  await dsh(["plugin", "--profile", profile, "add", ...packages.map((path) => `link:${path}`)]);
  await writeProjectFixtures();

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
  attachPageErrorTracking(page);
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

  const api = createApi(page);
  const { ids } = await runApiChecks({ page, api });
  await runPanelChecks({ page, api });
  await runRuntimeChecks({ page, api });
  await runDialogChecks({ page, ids });
  await runFinalizeChecks({ page, api });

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
  await stopServer(server);
  await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  await rm(sandbox, { recursive: true, force: true }).catch(() => {});
}

const failed = checks.filter((item) => !item.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
