import { describe, expect, it } from "vitest";
import { installVersionTags } from "../src/client/runtime-install-model.js";

describe("install candidate tags", () => {
  it("labels LTS codenames, LTS flags, non-default channels and prereleases", () => {
    expect(installVersionTags({ version: "24.11.0", lts: "Jod", channel: "latest" })).toEqual([
      { label: "LTS Jod", active: true },
    ]);
    expect(installVersionTags({ version: "25.0.0", lts: false, channel: "nightly" })).toEqual([
      { label: "nightly" },
    ]);
    expect(installVersionTags({ version: "26.0.0-rc.1", lts: true })).toEqual([
      { label: "LTS", active: true },
      { label: "预发布" },
    ]);
    expect(installVersionTags({ version: "22.0.0" })).toEqual([]);
  });
});
