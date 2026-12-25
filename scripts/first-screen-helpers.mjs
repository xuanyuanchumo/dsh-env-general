import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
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

export async function freePort() {
  const socket = createServer();
  await new Promise((done) => socket.listen(0, "127.0.0.1", done));
  const address = socket.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((done) => socket.close(done));
  if (!port) throw new Error("could not allocate a port");
  return port;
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

export function envDoc(prefix, count) {
  return Array.from(
    { length: count },
    (_, index) => `${prefix}_${String(index).padStart(4, "0")}=value-${index}`,
  ).join("\n");
}

export async function tool(page, name, args) {
  return page.evaluate(
    async ({ name, args }) => {
      const response = await fetch("/api/dsh-env/tool", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ name, args }),
      });
      const body = await response.json().catch(() => ({}));
      const data = body?.data ?? {};
      return {
        status: response.status,
        ok: body?.ok === true,
        count: typeof data.count === "number" ? data.count : null,
        applied: typeof data.applied === "number" ? data.applied : null,
        total: typeof data.total === "number" ? data.total : null,
        error: body?.error?.message ?? null,
      };
    },
    { name, args },
  );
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

export async function enterPanel(page) {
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
  const opener = page
    .locator("button:visible")
    .filter({ hasText: /^环境(与运行时)?$/u })
    .first();
  await opener.waitFor({ state: "visible", timeout: 20_000 });
}

export async function loadHost(page, url) {
  await page.goto(url, { waitUntil: "networkidle", timeout: 90_000 });
  await page.waitForTimeout(400);
  await enterPanel(page);
}

export async function measure(page, root) {
  const responses = [];
  const onResponse = (response) => {
    if (!response.url().includes("/api/dsh-env/overview")) return;
    response
      .text()
      .then((body) => {
        let fields = null;
        try {
          const parsed = JSON.parse(body);
          const data = parsed?.data && typeof parsed.data === "object" ? parsed.data : parsed;
          fields = Object.fromEntries(
            [
              "entries",
              "effective",
              "scopes",
              "runtimes",
              "snapshots",
              "diagnostics",
              "journal",
              "projects",
              "warnings",
            ].map((key) => [key, Buffer.byteLength(JSON.stringify(data?.[key] ?? null))]),
          );
        } catch {
          fields = null;
        }
        responses.push({
          url: response.url(),
          status: response.status(),
          bytes: Buffer.byteLength(body),
          etag: response.headers()["etag"] ?? null,
          fields,
        });
      })
      .catch(() => {});
  };
  page.on("response", onResponse);
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`browser console: ${message.text()}`);
  });
  page.on("pageerror", (error) => console.log(`browser pageerror: ${error.message}`));

  const opener = page
    .locator("button:visible")
    .filter({ hasText: /^环境(与运行时)?$/u })
    .first();
  await opener.waitFor({ state: "visible", timeout: 20_000 });
  const armed = await page.evaluate(() => {
    // Record every click and the exact DOM moment the summary metrics appear.
    // The host sidebar sometimes ignores the first click (a hidden copy of the
    // row matches), so a single-click measurement is not reliable; using the
    // last click plus a MutationObserver keeps retries out of the sample.
    window.__dshFirstScreen = { clicks: [], visibleAt: 0 };
    const state = window.__dshFirstScreen;
    document.addEventListener(
      "click",
      () => {
        state.clicks.push(performance.now());
      },
      { capture: true },
    );
    const observer = new MutationObserver(() => {
      if (document.querySelectorAll(".dsh-env-metric-value").length >= 4) {
        state.visibleAt = performance.now();
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return true;
  });
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await opener.click({ force: true });
    await page.waitForTimeout(300);
    if (await page.evaluate(() => Boolean(window.__dshFirstScreen?.visibleAt))) break;
  }
  try {
    await page.waitForFunction(
      () => document.querySelectorAll(".dsh-env-metric-value").length >= 4,
      undefined,
      { timeout: 30_000 },
    );
  } catch (error) {
    console.log(`panel body: ${(await page.locator("body").innerText()).slice(0, 1200)}`);
    await page.screenshot({ path: join(root, "dist", "first-screen-failure.png") });
    throw error;
  }
  const summary = await page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const state = window.__dshFirstScreen;
    const clicks = state?.clicks ?? [];
    return {
      clickAt: clicks.length > 0 ? clicks[clicks.length - 1] : 0,
      visibleAt: state?.visibleAt ?? performance.now(),
      hint: document.querySelectorAll(".dsh-env-metric-hint")[0]?.textContent?.trim() ?? "",
    };
  });
  const clickAt = summary.clickAt;
  const summaryVisibleMs = summary.visibleAt - clickAt;

  await page.waitForFunction(
    () =>
      document.querySelectorAll(".dsh-env-metric-hint")[0]?.textContent?.trim() ===
      "当前作用域跨层合并",
    undefined,
    { timeout: 30_000 },
  );
  const full = await page.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return performance.now();
  });
  const fullVisibleMs = full - clickAt;

  await page.waitForTimeout(250);
  page.off("response", onResponse);
  const resources = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter((entry) => entry.name.includes("/api/dsh-env/overview"))
      .map((entry) => ({
        url: entry.name,
        duration: entry.duration,
        encodedBodySize: entry.encodedBodySize,
        transferSize: entry.transferSize,
      })),
  );
  return { armed, clickAt, summaryVisibleMs, fullVisibleMs, responses, resources };
}

export async function verifyPagination(page) {
  const variables = page
    .locator("button:visible")
    .filter({ hasText: /^变量$/u })
    .first();
  await variables.click({ force: true });
  await page.waitForTimeout(500);
  let body = await page.locator("body").innerText();
  const initial = /已显示 (\d+) \/ (\d+) 条/u.exec(body);
  if (!initial) throw new Error("variables page did not show the paged banner");
  if (Number(initial[1]) !== 500 || Number(initial[2]) !== 2_000) {
    throw new Error(`unexpected first page: ${initial[0]}`);
  }
  let afterMore = null;
  const more = page.getByRole("button", { name: "加载更多" }).first();
  if (await more.count()) {
    await more.click({ force: true });
    await page.waitForFunction(
      () => /已显示 1000 \/ 2000 条/u.test(document.body.innerText),
      undefined,
      { timeout: 30_000 },
    );
    afterMore =
      /已显示 (\d+) \/ (\d+) 条/u.exec(await page.locator("body").innerText())?.[0] ?? null;
  }
  const effective = page
    .locator("button:visible")
    .filter({ hasText: /^生效值/u })
    .first();
  await effective.click({ force: true });
  await page.waitForFunction(
    () =>
      document.body.innerText.includes("来源链") &&
      !document.body.innerText.includes("合并视图按需加载"),
    undefined,
    { timeout: 60_000 },
  );
  body = await page.locator("body").innerText();
  return {
    first: initial[0],
    afterMore,
    effectiveLoaded: body.includes("来源链"),
  };
}
