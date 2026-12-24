// R43: POSIX profile facade re-exporting codec and write pipeline modules.
export {
  POSIX_PROFILE_CANDIDATES,
  posixProfilePath,
  posixProfileTargets,
  readPosix,
  type PosixProfileDialect,
  type PosixProfileTarget,
} from "./posix-codec.js";
export {
  readPosixProfiles,
  writePosix,
  writePosixProfiles,
  type PosixWriteOptions,
} from "./posix-profiles.js";
