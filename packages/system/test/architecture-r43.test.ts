import { describe, expect, it } from "vitest";
import { EnvSystemService } from "../src/service.js";
import { SYSTEM_SERVICE_DELEGATES } from "../src/system-service-facade.js";
import * as snapshot from "../src/snapshot.js";
import * as snapshotCodec from "../src/snapshot-codec.js";
import * as snapshotStore from "../src/snapshot-store.js";
import * as snapshotTypes from "../src/snapshot-types.js";
import * as posix from "../src/posix.js";
import * as posixCodec from "../src/posix-codec.js";
import * as posixProfiles from "../src/posix-profiles.js";

describe("R43 system service facade and module boundaries", () => {
  it("installs every declared delegate on EnvSystemService.prototype", () => {
    const prototype = EnvSystemService.prototype as Record<string, unknown>;
    for (const [moduleAlias, entries] of Object.entries(SYSTEM_SERVICE_DELEGATES)) {
      for (const [name, fnName] of entries) {
        expect(typeof prototype[name], `${moduleAlias}.${fnName}`).toBe("function");
      }
    }
  });

  it("keeps snapshot and POSIX facades bound to their split modules", () => {
    expect(snapshot.parseOsSnapshot).toBe(snapshotCodec.parseOsSnapshot);
    expect(snapshot.loadOrCreateSnapshotKey).toBe(snapshotCodec.loadOrCreateSnapshotKey);
    expect(snapshot.writeOsSnapshot).toBe(snapshotStore.writeOsSnapshot);
    expect(snapshot.readOsSnapshot).toBe(snapshotStore.readOsSnapshot);
    expect(snapshot.planOsRestore).toBe(snapshotStore.planOsRestore);
    expect(snapshot.redactSnapshotBefore).toBe(snapshotTypes.redactSnapshotBefore);
    expect(posix.readPosix).toBe(posixCodec.readPosix);
    expect(posix.posixProfilePath).toBe(posixCodec.posixProfilePath);
    expect(posix.writePosix).toBe(posixProfiles.writePosix);
    expect(posix.writePosixProfiles).toBe(posixProfiles.writePosixProfiles);
  });
});
