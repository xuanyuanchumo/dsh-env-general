/** Display tag for one remote install candidate row. */
export interface InstallVersionTag {
  label: string;
  active?: boolean;
}

/** Minimal row shape used for candidate badges. */
export interface InstallVersionRow {
  version?: unknown;
  lts?: unknown;
  channel?: unknown;
}

/**
 * Candidate badges: LTS codename or flag, non-default release channels and a
 * pre-release marker. Mirrors the versions table badges while keeping the
 * install modal free of remote-row shape assumptions.
 */
export function installVersionTags(row: InstallVersionRow): InstallVersionTag[] {
  const tags: InstallVersionTag[] = [];
  if (row.lts) {
    tags.push({
      label: typeof row.lts === "string" ? `LTS ${row.lts}` : "LTS",
      active: true,
    });
  }
  const channel = typeof row.channel === "string" ? row.channel.trim() : "";
  if (channel && channel.toLowerCase() !== "latest") tags.push({ label: channel });
  const version = typeof row.version === "string" ? row.version : "";
  if (version.includes("-")) tags.push({ label: "预发布" });
  return tags;
}
