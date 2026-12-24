// R43: POSIX profile write planning, two-phase commit, verification and restore.
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { EnvError, ErrorCode } from "dsh-env-core";
import {
  dialectOf,
  posixProfilePath,
  posixProfileTargets,
  readPosix,
  renderBlockLines,
  splitBlock,
  type PosixProfileDialect,
} from "./posix-codec.js";

/** Injectable filesystem hooks for hermetic failure tests. */
export interface PosixWriteOptions {
  /** Replace the final rename; tests can make one target fail mid-commit. */
  rename?: (from: string, to: string) => Promise<void>;
  /** Resolve the real target of a symlinked profile; defaults to `realpath`. */
  realpath?: (file: string) => Promise<string>;
}

interface ProfilePlan {
  /** Candidate path callers asked for. */
  file: string;
  /** Real path actually written; differs when `file` is a symlink. */
  target: string;
  dialect: PosixProfileDialect;
  /** Content before the write; undefined when the profile did not exist yet. */
  before?: string;
  /** Permission bits to restore on the rewritten file (new files stay 0600). */
  mode?: number;
  content: string;
  tmp?: string;
}

function renderProfileText(
  text: string,
  changes: { set: Record<string, string>; unset: readonly string[] },
  dialect: PosixProfileDialect,
): string {
  const block = splitBlock(text);
  const values = { ...block.values, ...changes.set };
  for (const key of changes.unset) delete values[key];

  const before = block.lines.slice(0, block.insertAt);
  const after = block.lines.slice(block.insertAt);
  const lines = [...before];
  if (Object.keys(values).length > 0) {
    if (lines.length > 0 && lines[lines.length - 1]?.trim() !== "") lines.push("");
    lines.push(...renderBlockLines(values, dialect));
  }
  if (after.length > 0) {
    if (lines.length > 0 && lines[lines.length - 1]?.trim() !== "" && after[0]?.trim() !== "") {
      lines.push("");
    }
    lines.push(...after);
  }
  return lines.join("\n");
}

async function planProfile(
  changes: { set: Record<string, string>; unset: readonly string[] },
  file: string,
  dialect: PosixProfileDialect,
  options: PosixWriteOptions,
): Promise<ProfilePlan> {
  // R11: lstat first. A dangling symlink at `.profile` (or any candidate) must
  // be refused, not replaced by a regular file. Relying on readFile alone
  // reported ENOENT for a dangling link and then renamed over it.
  let exists = false;
  try {
    await lstat(file);
    exists = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  let before: string | undefined;
  let target = file;
  let mode: number | undefined;
  if (exists) {
    // R6: dotfiles are often symlinks. Renaming over the link would replace
    // the link itself; resolve it first so the real file keeps its link.
    const resolveReal = options.realpath ?? realpath;
    try {
      target = await resolveReal(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new EnvError(
          ErrorCode.providerFailed,
          `profile ${file} is a dangling symlink; refusing to replace the link`,
        );
      }
      throw error;
    }
    try {
      before = await readFile(target, "utf8");
      const info = await stat(target);
      if (info.isFile()) mode = info.mode & 0o777;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new EnvError(
          ErrorCode.providerFailed,
          `profile ${file} is a dangling symlink; refusing to replace the link`,
        );
      }
      throw error;
    }
  }
  return {
    file,
    target,
    dialect,
    ...(before !== undefined ? { before } : {}),
    ...(mode !== undefined ? { mode } : {}),
    content: renderProfileText(before ?? "", changes, dialect),
  };
}

async function verifyProfiles(
  plans: readonly ProfilePlan[],
  changes: { set: Record<string, string>; unset: readonly string[] },
): Promise<void> {
  for (const plan of plans) {
    const after = await readPosix(plan.target);
    for (const [key, value] of Object.entries(changes.set)) {
      if (after[key] !== value) {
        throw new EnvError(
          ErrorCode.verifyFailed,
          `profile read-back mismatch for ${key} in ${plan.file}`,
        );
      }
    }
    for (const key of changes.unset) {
      if (key in after) {
        throw new EnvError(
          ErrorCode.verifyFailed,
          `profile ${plan.file} still contains ${key} after removal`,
        );
      }
    }
  }
}

async function restorePlan(
  plan: ProfilePlan,
  renameFile: (from: string, to: string) => Promise<void>,
): Promise<void> {
  if (plan.before === undefined) {
    await rm(plan.target, { force: true });
    return;
  }
  const tmp = `${plan.target}.dsh-env-restore-${randomUUID().slice(0, 8)}.tmp`;
  try {
    const mode = plan.mode ?? 0o600;
    await writeFile(tmp, plan.before, { mode });
    await chmod(tmp, mode);
    await renameFile(tmp, plan.target);
  } finally {
    try {
      await rm(tmp, { force: true });
    } catch {
      // Best-effort cleanup of the restore temp file.
    }
  }
}

async function restoreCommitted(
  committed: readonly ProfilePlan[],
  renameFile: (from: string, to: string) => Promise<void>,
): Promise<string[]> {
  const failures: string[] = [];
  for (const plan of [...committed].reverse()) {
    try {
      await restorePlan(plan, renameFile);
    } catch (error) {
      failures.push(`${plan.file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failures;
}

/**
 * Two-phase commit for one or more profiles (R4).
 *
 * Phase 1 writes every new content to a private temp file next to its target;
 * nothing visible changes until all temp files exist. Phase 2 renames each
 * temp file over its target. A failure in phase 2 or in the read-back check
 * restores every already-committed file from the captured original content, so
 * a multi-file write never leaves half of the startup files updated.
 */
async function commitProfiles(
  plans: readonly ProfilePlan[],
  changes: { set: Record<string, string>; unset: readonly string[] },
  options: PosixWriteOptions,
): Promise<void> {
  const renameFile = options.rename ?? rename;
  try {
    for (const plan of plans) {
      await mkdir(dirname(plan.target), { recursive: true });
      const tmp = `${plan.target}.dsh-env-${randomUUID().slice(0, 8)}.tmp`;
      const mode = plan.mode ?? 0o600;
      await writeFile(tmp, plan.content, { mode });
      await chmod(tmp, mode);
      plan.tmp = tmp;
    }
  } catch (error) {
    for (const plan of plans) {
      if (plan.tmp) {
        try {
          await rm(plan.tmp, { force: true });
        } catch {
          // Best-effort cleanup of uncommitted temp files.
        }
      }
    }
    throw error;
  }

  const committed: ProfilePlan[] = [];
  try {
    for (const plan of plans) {
      await renameFile(plan.tmp!, plan.target);
      plan.tmp = undefined;
      committed.push(plan);
    }
  } catch (error) {
    for (const plan of plans) {
      if (plan.tmp) {
        try {
          await rm(plan.tmp, { force: true });
        } catch {
          // Best-effort cleanup of uncommitted temp files.
        }
      }
    }
    const failures = await restoreCommitted(committed, renameFile);
    const detail = error instanceof Error ? error.message : String(error);
    if (failures.length > 0) {
      throw new EnvError(
        ErrorCode.providerFailed,
        `profile write failed (${detail}); restore also failed for ${failures.join("; ")}`,
        { cause: error },
      );
    }
    throw error;
  }

  try {
    await verifyProfiles(plans, changes);
  } catch (error) {
    const failures = await restoreCommitted(committed, renameFile);
    const detail = error instanceof Error ? error.message : String(error);
    if (failures.length > 0) {
      throw new EnvError(
        ErrorCode.providerFailed,
        `${detail}; restore also failed for ${failures.join("; ")}`,
        { cause: error },
      );
    }
    throw error;
  }
}

/** Merge set/unset operations into the managed block and rewrite the profile. */
export async function writePosix(
  changes: {
    set: Record<string, string>;
    unset: readonly string[];
  },
  file = posixProfilePath(),
  options: PosixWriteOptions = {},
): Promise<void> {
  const plan = await planProfile(changes, file, dialectOf(file), options);
  await commitProfiles([plan], changes, options);
}

/** Read the managed blocks of every profile that exists for this home. */
export async function readPosixProfiles(home = homedir()): Promise<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const target of await posixProfileTargets(home)) {
    Object.assign(values, await readPosix(target.file));
  }
  return values;
}

/**
 * Write one consistent managed block to every existing startup file: `.profile`
 * plus the bash/zsh/fish files the user already has. The commit is two-phase
 * (all temp files, then all renames, restore on failure), and a failed
 * read-back throws so the system service can restore the scope as well.
 */
export async function writePosixProfiles(
  changes: {
    set: Record<string, string>;
    unset: readonly string[];
  },
  home = homedir(),
  options: PosixWriteOptions = {},
): Promise<void> {
  const plans: ProfilePlan[] = [];
  for (const target of await posixProfileTargets(home)) {
    plans.push(await planProfile(changes, target.file, target.dialect, options));
  }
  await commitProfiles(plans, changes, options);
}
