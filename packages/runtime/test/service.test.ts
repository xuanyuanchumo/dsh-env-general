import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { keyId } from "dsh-env-core";
import { Config, EnvRuntimeService } from "../src/index.js";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("runtime service activation", () => {
  it("prepends the executable directory, not just the version root", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "dsh-env-rt-"));
    temporary.push(dataDir);
    const root = join(dataDir, "runtimes", "go");
    const versionRoot = join(root, "1.24.0");
    await mkdir(join(versionRoot, "bin"), { recursive: true });
    await writeFile(join(versionRoot, "bin", "go"), "");

    // The service reads the peer through ctx.get('envCore').
    const ctx = new Context();
    const captured: { values?: Record<string, string>; managed?: Record<string, string> } = {};
    ctx.provide("envCore", {
      ledger: async () => ({ managed: {} }),
      resolve: async () => ({ values: { [keyId("PATH")]: { value: "/usr/bin" } } }),
      planBatch: async (
        _scope: string,
        values: Record<string, string>,
        options: { managed?: Record<string, string> },
      ) => {
        captured.values = values;
        captured.managed = options.managed;
        return { id: "plan-1" };
      },
      apply: async () => ({ scope: "project", revision: 1, applied: 1, skipped: 0, diff: [] }),
    } as never);

    const config = Config({
      dataDir,
      offline: true,
      runtimes: [
        {
          id: "go",
          displayName: "Go",
          adapter: "native",
          envKey: "DSH_GO_HOME",
          root,
          binSubdir: "bin",
          exe: "go",
          versionArgs: ["version"],
          sources: [],
        },
      ],
    });
    const service = new EnvRuntimeService(ctx, config);

    await service.use("go", "1.24.0", "project");

    expect(captured.values?.DSH_GO_HOME).toBe(versionRoot);
    expect(captured.values?.PATH?.startsWith(join(versionRoot, "bin"))).toBe(true);
    expect(captured.managed).toEqual({ go: versionRoot });
  });
});
