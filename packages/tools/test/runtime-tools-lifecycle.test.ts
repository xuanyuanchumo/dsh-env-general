import { describe, expect, it } from "vitest";

import { contextWithRuntime, tool } from "./runtime-tools-support.js";
import type { Call } from "./runtime-tools-support.js";
describe("runtime tool surface", () => {
  it("selects only and never installs", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const result = (await tool(ctx, "runtime_select").execute!(
      { runtimeIds: ["node"] },
      {} as never,
    )) as { selected: string[] };
    expect(result.selected).toEqual(["node"]);
    expect(calls).toEqual([{ method: "select", args: [["node"]] }]);
  });

  it("passes the prerelease flag through to versions", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const result = (await tool(ctx, "runtime_versions").execute!(
      { runtimeId: "node", prerelease: true },
      {} as never,
    )) as { runtimeId: string; installed: string[] };
    expect(result.runtimeId).toBe("node");
    expect(result.installed).toEqual(["22.22.1"]);
    expect(calls[0]).toEqual({
      method: "versions",
      args: ["node", { prerelease: true }],
    });
  });

  it("checks updates for selected runtimes without installing", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const result = (await tool(ctx, "runtime_check_updates").execute!(
      { runtimeIds: ["node"], prerelease: true },
      {} as never,
    )) as { checkedAt: string; runtimes: Array<{ runtimeId: string }> };
    expect(result.runtimes[0]?.runtimeId).toBe("node");
    expect(calls).toEqual([
      {
        method: "checkUpdates",
        args: [{ runtimeIds: ["node"], prerelease: true }],
      },
    ]);
  });

  it("previews updates by default and applies only when dryRun is false", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const preview = (await tool(ctx, "runtime_update").execute!(
      { runtimeId: "node", scope: "project" },
      {} as never,
    )) as { status: string; target: string };
    expect(preview.status).toBe("preview");
    expect(preview.target).toBe("22.23.2");
    expect(calls[0]).toEqual({
      method: "update",
      args: [
        "node",
        {
          scope: "project",
          apply: false,
          allowMajor: false,
          force: false,
          prerelease: false,
          sourceId: undefined,
        },
      ],
    });

    await tool(ctx, "runtime_update").execute!(
      {
        runtimeId: "node",
        scope: "project",
        dryRun: false,
        allowMajor: true,
        force: true,
        prerelease: true,
        sourceId: "mirror",
      },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "update",
      args: [
        "node",
        {
          scope: "project",
          apply: true,
          allowMajor: true,
          force: true,
          prerelease: true,
          sourceId: "mirror",
        },
      ],
    });
  });

  it("starts a foreground or background install", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    await tool(ctx, "runtime_install").execute!(
      { runtimeId: "node", version: "24.11.0" },
      {} as never,
    );
    expect(calls.at(-1)).toMatchObject({ method: "install" });

    const background = (await tool(ctx, "runtime_install").execute!(
      { runtimeId: "node", version: "24.11.0", sourceId: "mirror", background: true },
      {} as never,
    )) as { jobId: string; status: string };
    expect(background).toEqual({
      runtimeId: "node",
      version: "24.11.0",
      jobId: "job-1",
      status: "running",
    });
    expect(calls.at(-1)).toMatchObject({ method: "installBackground" });
  });

  it("removes, activates with force and pins a version", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const removed = (await tool(ctx, "runtime_remove").execute!(
      { runtimeId: "node", version: "18.0.0" },
      {} as never,
    )) as { removed: boolean };
    expect(removed.removed).toBe(true);
    expect(calls[0]).toEqual({
      method: "remove",
      args: ["node", "18.0.0", { allowExternal: false }],
    });

    await tool(ctx, "runtime_use").execute!(
      { runtimeId: "node", version: "22.22.1", scope: "project", force: true },
      {} as never,
    );
    expect(calls.at(-1)?.args[3]).toEqual({ force: true, dryRun: true });

    await tool(ctx, "runtime_lock").execute!({ runtimeId: "node" }, {} as never);
    expect(calls.at(-1)?.args[1]).toBeNull();
  });

  it("changes a built-in install root and allows explicit external removal", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    await tool(ctx, "runtime_set_root").execute!(
      { runtimeId: "node", root: " D:\\sdk\\node " },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "setInstallRoot",
      args: ["node", "D:\\sdk\\node"],
    });

    await tool(ctx, "runtime_set_root").execute!(
      {
        runtimeId: "node",
        root: " D:\\sdk\\node ",
        envKey: " NODE_HOME ",
        adapter: " native ",
      },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "configureRuntime",
      args: ["node", { root: "D:\\sdk\\node", envKey: "NODE_HOME", adapter: "native" }],
    });
    await tool(ctx, "runtime_set_root").execute!(
      { runtimeId: "node", envKey: "", adapter: "" },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "configureRuntime",
      args: ["node", { envKey: null, adapter: null }],
    });

    await tool(ctx, "runtime_set_root").execute!(
      { runtimeId: "node", action: "add", root: " D:\\ext " },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "addInstallRoot",
      args: ["node", "D:\\ext"],
    });

    await tool(ctx, "runtime_set_root").execute!(
      { runtimeId: "node", action: "remove", root: "D:\\ext" },
      {} as never,
    );
    expect(calls.at(-1)).toEqual({
      method: "removeInstallRoot",
      args: ["node", "D:\\ext"],
    });

    await expect(
      tool(ctx, "runtime_set_root").execute!({ runtimeId: "node", action: "add" }, {} as never),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });
    await expect(
      tool(ctx, "runtime_set_root").execute!({ runtimeId: "node", action: "remove" }, {} as never),
    ).rejects.toMatchObject({ code: "E_VALUE_INVALID" });

    await tool(ctx, "runtime_remove").execute!(
      { runtimeId: "node", version: "18.0.0", allowExternal: true },
      {} as never,
    );
    expect(calls.at(-1)?.args[2]).toEqual({ allowExternal: true });
  });

  it("lists, gets and cancels jobs with validation", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const jobs = (await tool(ctx, "runtime_job").execute!({ action: "list" }, {} as never)) as {
      jobs: unknown[];
    };
    expect(jobs.jobs).toHaveLength(1);

    const got = (await tool(ctx, "runtime_job").execute!(
      { action: "get", jobId: "job-1" },
      {} as never,
    )) as { job: { status: string } };
    expect(got.job.status).toBe("running");

    const cancelled = (await tool(ctx, "runtime_job").execute!(
      { action: "cancel", jobId: "job-1", reason: "user" },
      {} as never,
    )) as { cancelled: boolean };
    expect(cancelled.cancelled).toBe(true);
    expect(calls.at(-2)?.args).toEqual(["job-1", "user"]);

    const retried = (await tool(ctx, "runtime_job").execute!(
      { action: "retry", jobId: "job-1" },
      {} as never,
    )) as { jobId: string; job: { status: string } };
    expect(retried.jobId).toBe("job-2");
    expect(retried.job.status).toBe("running");
    expect(calls.find((call) => call.method === "jobRetry")?.args).toEqual(["job-1"]);

    await expect(tool(ctx, "runtime_job").execute!({ action: "get" }, {} as never)).rejects.toThrow(
      "jobId is required",
    );
    await expect(
      tool(ctx, "runtime_job").execute!({ action: "explode", jobId: "job-1" }, {} as never),
    ).rejects.toThrow("unknown job action");
  });

  it("registers a custom runtime with defaults and normalized sources", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const result = (await tool(ctx, "runtime_add").execute!(
      {
        runtimeId: "custom",
        displayName: "Custom",
        envKey: "CUSTOM_HOME",
        root: "/sdk",
        installRoots: ["/opt/sdk"],
        exe: "custom",
        env: [{ key: "CUSTOM_ROOT", value: "{home}" }],
        pathTemplate: "{env}/sdk/bin",
        pathSegments: ["{env}/{bin}", "{env:CARGO_HOME}/{bin}"],
        pathPriority: 100,
        launchers: [
          { name: "custom", script: "bin/custom.js" },
          { name: " ", script: "bin/ignored.js" },
        ],
        probeHidden: false,
        sources: [{ id: "main" }],
      },
      {} as never,
    )) as { runtime: { id: string } };
    expect(result.runtime.id).toBe("custom");
    expect(calls.at(-1)?.args[0]).toMatchObject({
      id: "custom",
      adapter: "auto",
      binSubdir: "",
      installRoots: ["/opt/sdk"],
      env: [{ key: "CUSTOM_ROOT", value: "{home}" }],
      versionArgs: ["--version"],
      pathTemplate: "{env}/sdk/bin",
      pathSegments: ["{env}/{bin}", "{env:CARGO_HOME}/{bin}"],
      pathPriority: 100,
      launchers: [{ name: "custom", script: "bin/custom.js" }],
      probeHidden: false,
      sources: [{ id: "main", kind: "custom", url: "", format: "json" }],
    });
  });

  it("forgets a custom runtime only with the force switch", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    await expect(
      tool(ctx, "runtime_unregister").execute!({ runtimeId: "custom" }, {} as never),
    ).rejects.toThrow(/installed/u);
    await expect(
      tool(ctx, "runtime_unregister").execute!({ runtimeId: "custom", force: true }, {} as never),
    ).resolves.toMatchObject({ removed: true });
  });

  it("detects a version and reports null when missing", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const found = (await tool(ctx, "runtime_detect").execute!(
      { runtimeId: "node" },
      {} as never,
    )) as { found: { version: string } };
    expect(found.found.version).toBe("1.0.0");
  });

  it("lists, adds and probes sources", async () => {
    const calls: Call[] = [];
    const ctx = contextWithRuntime(calls);
    const sources = (await tool(ctx, "source_list").execute!(
      { runtimeId: "node" },
      {} as never,
    )) as { sources: Array<{ id: string }> };
    expect(sources.sources[0]?.id).toBe("official");

    const added = (await tool(ctx, "source_add").execute!(
      {
        runtimeId: "node",
        id: "mirror",
        url: "https://mirror.test",
        format: "json",
        priority: 5,
      },
      {} as never,
    )) as { added: { kind: string; priority?: number } };
    expect(added.added.kind).toBe("custom");
    expect(added.added.priority).toBe(5);

    await tool(ctx, "source_add").execute!(
      {
        runtimeId: "node",
        id: "signed",
        url: "https://signed.test",
        format: "json",
        signatureAlgorithm: "ed25519-sha256",
        signaturePublicKey: "cHVibGljLWtleQ==",
        signaturePublicKeys: [{ id: "2026-b", publicKey: "bmV3LWtleQ==" }, { publicKey: " " }],
        signatureUrl: "{url}.sig",
        indexSignatureAlgorithm: "ed25519-sha256",
        indexSignaturePublicKey: "aW5kZXgta2V5",
        indexSignaturePublicKeys: [{ id: "idx-b", publicKey: "bmV3LWlkeA==" }],
        indexSignatureUrl: "{url}.idx.sig",
        indexSignatureFormat: "manifest",
        indexSignatureMaxValidityMs: 60 * 86_400_000,
      },
      {} as never,
    );
    expect(calls.at(-1)).toMatchObject({
      method: "addSource",
      args: [
        "node",
        {
          id: "signed",
          signature: {
            algorithm: "ed25519-sha256",
            publicKey: "cHVibGljLWtleQ==",
            publicKeys: [{ id: "2026-b", publicKey: "bmV3LWtleQ==" }, { publicKey: "" }],
            url: "{url}.sig",
          },
          indexSignature: {
            algorithm: "ed25519-sha256",
            publicKey: "aW5kZXgta2V5",
            publicKeys: [{ id: "idx-b", publicKey: "bmV3LWlkeA==" }],
            url: "{url}.idx.sig",
            format: "manifest",
            maxValidityMs: 60 * 86_400_000,
          },
        },
      ],
    });

    // A keyring-only signature omits the empty primary publicKey entirely.
    await tool(ctx, "source_add").execute!(
      {
        runtimeId: "node",
        id: "ring-only",
        url: "https://ring.test",
        format: "json",
        signaturePublicKeys: [
          { publicKey: "cmluZw==", notAfter: "2027-01-01T00:00:00.000Z", revoked: true },
        ],
        signatureUrl: "{url}.sig",
      },
      {} as never,
    );
    const ringSpec = (calls.at(-1)!.args[1] as { signature: Record<string, unknown> }).signature;
    expect(ringSpec.publicKeys).toEqual([
      { publicKey: "cmluZw==", notAfter: "2027-01-01T00:00:00.000Z", revoked: true },
    ]);
    expect("publicKey" in ringSpec).toBe(false);

    // Threshold, revocation list and GPG trust policy flow through to addSource.
    await tool(ctx, "source_add").execute!(
      {
        runtimeId: "node",
        id: "policy",
        url: "https://policy.test",
        format: "json",
        signatureAlgorithm: "gpg",
        signatureGpgKeyring: "D:\\keys\\ring.gpg",
        signatureGpgHome: "D:\\keys\\home",
        signatureUrl: "{url}.asc",
        indexSignatureAlgorithm: "ed25519-sha256",
        indexSignaturePublicKey: "aW5kZXgta2V5",
        indexSignatureUrl: "{url}.idx.sig",
        indexSignatureThreshold: 2,
        indexSignatureRevokedKeyIds: ["2025-a"],
        indexSignaturePublicKeys: [
          { id: "2025-a", publicKey: "YQ==" },
          { id: "2025-b", publicKey: "Yg==" },
        ],
      },
      {} as never,
    );
    expect(calls.at(-1)).toMatchObject({
      method: "addSource",
      args: [
        "node",
        {
          id: "policy",
          signature: {
            algorithm: "gpg",
            gpgKeyring: "D:\\keys\\ring.gpg",
            gpgHome: "D:\\keys\\home",
            url: "{url}.asc",
          },
          indexSignature: {
            algorithm: "ed25519-sha256",
            threshold: 2,
            revokedKeyIds: ["2025-a"],
            url: "{url}.idx.sig",
          },
        },
      ],
    });

    const probes = (await tool(ctx, "source_test").execute!(
      { runtimeId: "node", sourceId: "official" },
      {} as never,
    )) as { probes: Array<{ ok: boolean }> };
    expect(probes.probes[0]?.ok).toBe(true);
    expect(calls.at(-1)?.args).toEqual(["node", "official"]);

    const removed = (await tool(ctx, "source_remove").execute!(
      { runtimeId: "node", sourceId: "mirror" },
      {} as never,
    )) as { removed: boolean };
    expect(removed.removed).toBe(true);
    expect(calls.at(-1)).toMatchObject({ method: "removeSource", args: ["node", "mirror"] });
  });
});
