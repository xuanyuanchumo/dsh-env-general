import { describe, expect, it } from "vitest";
import { Context } from "@deepseek-ai/cordis";
import { EnvService, MemoryStateStore, type Config } from "../src/index.js";

const config: Config = {
  storageBackend: "json",
  defaultProjectFile: ".dshenv.toml",
  planTtlMs: 600_000,
  maxSnapshots: 10,
  journalLimit: 100,
};

function service(): EnvService {
  return new EnvService(new Context(), config, { store: new MemoryStateStore() });
}

describe("layer-by-layer provenance", () => {
  it("marks the winning and shadowed scalar layers", async () => {
    const core = service();
    await core.apply((await core.planSet("user", "FOO", "one")).id);
    await core.apply((await core.planSet("project", "FOO", "two")).id);
    const detail = await core.get("FOO", "project");
    expect(detail.value).toBe("two");
    const user = detail.layers.find((row) => row.scope === "user");
    const project = detail.layers.find((row) => row.scope === "project");
    expect(user).toMatchObject({
      present: true,
      value: "one",
      state: "shadowed",
      strategy: "replace",
    });
    expect(project).toMatchObject({ present: true, value: "two", state: "winner" });
    expect(detail.layers.map((row) => row.scope)).toEqual(["sys", "user", "dshGlobal", "project"]);
  });

  it("reports PATH layers as composed instead of one winner", async () => {
    const core = service();
    await core.apply(
      (await core.planSet("user", "PATH", "/user/bin", { kind: "path", strategy: "prepend" })).id,
    );
    await core.apply(
      (await core.planSet("project", "PATH", "/project/bin", { kind: "path", strategy: "append" }))
        .id,
    );
    const detail = await core.get("PATH", "project");
    expect(detail.layers.filter((row) => row.state === "composed")).toHaveLength(2);
    expect(detail.value).toContain("/project/bin");
    expect(detail.value).toContain("/user/bin");
  });

  it("drops lower PATH layers from provenance after a replace", async () => {
    const core = service();
    await core.apply(
      (await core.planSet("user", "PATH", "/user/bin", { kind: "path", strategy: "prepend" })).id,
    );
    await core.apply(
      (await core.planSet("project", "PATH", "/project/bin", { kind: "path", strategy: "replace" }))
        .id,
    );
    const detail = await core.get("PATH", "project");
    expect(detail.value).toBe("/project/bin");
    expect(detail.sources).toEqual(["project"]);
    expect(detail.layers.find((row) => row.scope === "user")).toMatchObject({
      state: "shadowed",
    });
    expect(detail.layers.find((row) => row.scope === "project")).toMatchObject({
      state: "winner",
      strategy: "replace",
    });
  });

  it("masks a secret in every layer unless reveal is requested", async () => {
    const core = service();
    await core.apply((await core.planSet("user", "TOKEN", "s3cret", { kind: "secret" })).id);
    const masked = await core.get("TOKEN", "user");
    expect(masked.masked).toBe(true);
    expect(masked.value).toBeUndefined();
    const layer = masked.layers.find((row) => row.scope === "user");
    expect(layer).toMatchObject({ masked: true, value: "****" });

    const revealed = await core.get("TOKEN", "user", { reveal: true });
    expect(revealed.value).toBe("s3cret");
    expect(revealed.layers.find((row) => row.scope === "user")).toMatchObject({
      masked: false,
      value: "s3cret",
    });
  });

  it("marks a mask tombstone and the layers below it", async () => {
    const core = service();
    await core.apply((await core.planSet("user", "FLAG", "1")).id);
    await core.apply((await core.planSet("project", "FLAG", "", { strategy: "mask" })).id);
    const detail = await core.get("FLAG", "project");
    expect(detail.hidden).toBe(true);
    expect(detail.maskedBy).toEqual(["project"]);
    expect(detail.layers.find((row) => row.scope === "user")).toMatchObject({
      state: "shadowed",
    });
    expect(detail.layers.find((row) => row.scope === "project")).toMatchObject({
      state: "masked",
      strategy: "mask",
    });
  });
});
