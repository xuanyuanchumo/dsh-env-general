// R43: public snapshot facade re-exporting types, codec and persistence modules.
export {
  DEFAULT_SNAPSHOT_KEEP,
  LEGACY_OS_SNAPSHOT_VERSION,
  MAX_SNAPSHOT_BYTES,
  MAX_SNAPSHOT_KEEP,
  MAX_SNAPSHOT_KEY_BYTES,
  OS_SNAPSHOT_DIR,
  OS_SNAPSHOT_KEY_FILE,
  OS_SNAPSHOT_VERSION,
  redactSnapshotBefore,
  snapshotDir,
  snapshotFileName,
  snapshotKeyPath,
  type OsRestorePlan,
  type OsSnapshotChanges,
  type OsSnapshotInput,
  type OsSnapshotMeta,
  type OsSnapshotOptions,
  type OsSnapshotRecord,
  type OsSnapshotScope,
} from "./snapshot-types.js";
export { loadOrCreateSnapshotKey, parseOsSnapshot } from "./snapshot-codec.js";
export {
  listOsSnapshots,
  migrateLegacySnapshots,
  planOsRestore,
  pruneOsSnapshots,
  readLatestOsSnapshot,
  readOsSnapshot,
  writeOsSnapshot,
} from "./snapshot-store.js";
