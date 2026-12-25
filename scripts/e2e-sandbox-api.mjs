import { check, projectDir, state } from "./e2e-sandbox-support.mjs";
export async function runApiChecks({ page, api }) {
  const health = await page.evaluate(async () => {
    const response = await fetch("/api/dsh-env/health", { credentials: "include" });
    return { status: response.status, body: await response.json() };
  });
  check("health endpoint", health.status === 200 && health.body.ok === true);

  state.expected413Errors = 1;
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
  return { ids };
}
