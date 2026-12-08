import { Service, type Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { EnvError, ErrorCode } from "dsh-env-core";
import { readPosix, writePosix } from "./posix.js";
import { sanitizeEnv } from "./sanitize.js";
import { readWindows, writeWindows } from "./windows.js";

/** Plugin configuration for system providers. */
export interface Config {
  /** Allow writes to the machine-wide scope. */
  allowSystemWrite: boolean;
  /** Reconcile PATH while writing. */
  pathLedger: boolean;
  /** Strip credentials from child-process environments. */
  sanitizeEnv: boolean;
}

/** Schemastery schema of {@link Config}. */
export const Config: Schema<Config> = Schema.object({
  allowSystemWrite: Schema.boolean().default(false),
  pathLedger: Schema.boolean().default(true),
  sanitizeEnv: Schema.boolean().default(true),
});

/** Write request accepted by the provider. */
export interface SystemWrite {
  set: Record<string, string>;
  unset: readonly string[];
}

/** Injectable OS adapters, primarily for hermetic tests. */
export interface EnvSystemDeps {
  platform?: NodeJS.Platform;
  readWindows?: (scope: "user" | "sys") => Promise<Record<string, string>>;
  writeWindows?: (scope: "user" | "sys", changes: SystemWrite) => Promise<void>;
  readPosix?: () => Promise<Record<string, string>>;
  writePosix?: (changes: SystemWrite) => Promise<void>;
}

/** System provider API exposed as `ctx.envSystem`. */
export class EnvSystemService extends Service {
  readonly config: Config;
  private readonly deps: Required<EnvSystemDeps>;

  constructor(ctx: Context, config: Config, deps: EnvSystemDeps = {}) {
    super(ctx, "envSystem");
    this.config = config;
    this.deps = {
      platform: deps.platform ?? process.platform,
      readWindows: deps.readWindows ?? readWindows,
      writeWindows: deps.writeWindows ?? writeWindows,
      readPosix: deps.readPosix ?? readPosix,
      writePosix: deps.writePosix ?? writePosix,
    };
  }

  /** Platform and supported scopes. */
  capabilities(): { platform: NodeJS.Platform; reads: string[]; writes: string[] } {
    const windows = this.deps.platform === "win32";
    return {
      platform: this.deps.platform,
      reads: windows ? ["user", "sys"] : ["user"],
      writes: windows ? (this.config.allowSystemWrite ? ["user", "sys"] : ["user"]) : ["user"],
    };
  }

  /** Read one OS scope. */
  async read(scope: "user" | "sys"): Promise<Record<string, string>> {
    if (this.deps.platform === "win32") return this.deps.readWindows(scope);
    if (scope === "sys") {
      throw new EnvError(
        ErrorCode.scopeNotWritable,
        "system scope is not supported on this platform",
      );
    }
    return this.deps.readPosix();
  }

  /** Apply changes to one OS scope and verify them. */
  async write(scope: "user" | "sys", changes: SystemWrite): Promise<void> {
    if (scope === "sys" && !this.config.allowSystemWrite) {
      throw new EnvError(
        ErrorCode.scopeNotWritable,
        "system scope is disabled; set allowSystemWrite to true and run with elevation",
      );
    }
    if (this.deps.platform === "win32") {
      await this.deps.writeWindows(scope, changes);
      return;
    }
    if (scope === "sys") {
      throw new EnvError(
        ErrorCode.scopeNotWritable,
        "system scope is not supported on this platform",
      );
    }
    await this.deps.writePosix(changes);
  }

  /** Sanitized copy of the current process environment. */
  childEnv(): NodeJS.ProcessEnv {
    return this.config.sanitizeEnv ? sanitizeEnv() : { ...process.env };
  }
}
