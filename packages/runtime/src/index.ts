import type { Context } from "@deepseek-ai/cordis";
import { Config, EnvRuntimeService } from "./service.js";

declare module "@deepseek-ai/cordis" {
  interface Context {
    envRuntime: EnvRuntimeService;
  }
}

export { Config, EnvRuntimeService } from "./service.js";
export type { Config as RuntimeConfig } from "./service.js";
export { download, extractArchive, sha256File } from "./download.js";
export { fetchIndex, parseIndex } from "./sources.js";
export type { IndexEntry } from "./sources.js";
export { RuntimeJobs } from "./jobs.js";
export type { RuntimeJobContext, RuntimeJobStatus, RuntimeJobView } from "./jobs.js";
export { compareVersions, parseVersion, sortVersions } from "./versions.js";
export type {
  AdapterId,
  AdapterKind,
  InstallResult,
  RuntimeDoc,
  RuntimeSpec,
  RuntimeView,
  SourceFormat,
  SourceKind,
  SourceProbe,
  SourceSpec,
  VersionInfo,
} from "./types.js";

/** Plugin name used in logs. */
export const name = "dsh-env-runtime";

/** The runtime manager writes through the engine. */
export const inject = ["envCore"];

/** Mount the runtime manager service. */
export function apply(ctx: Context, config: Config): void {
  new EnvRuntimeService(ctx, config);
}
