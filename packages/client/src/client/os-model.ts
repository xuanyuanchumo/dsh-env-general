import type { AnyRecord } from "./types.js";

/** Human label for one OS environment domain. */
export function osDomainLabel(id: string): string {
  if (id === "process") return "进程";
  if (id === "user") return "用户";
  if (id === "sys") return "系统";
  if (id === "volatile") return "会话";
  if (id === "shell") return "Shell";
  // An unknown future domain keeps its wire id instead of masquerading as Shell.
  return id || "域";
}

/** Values-free scan projection carried by an `env_os` result. */
export interface EnvOsCardScan {
  state: string;
  finishedAt?: string;
  stale: boolean;
  refreshing: boolean;
  available: number;
  total: number;
  entries: number;
  error?: string;
}

/** One domain pill on the compact `env_os` card. */
export interface EnvOsCardDomain {
  id: string;
  available: boolean;
  count: number;
  writable: boolean;
  source?: string;
  reason?: string;
}

/** Counts derived from the durable tool result, never from raw values. */
export interface EnvOsCardCounts {
  values: number;
  domains: number;
  available: number;
  same: number;
  differs: number;
  osOnly: number;
  pluginOnly: number;
  changes: number;
  applied: number;
  duplicates: number;
}

/**
 * Presentation model for one `env_os` call. It accepts the Host's stage props
 * structurally, tolerates partial arguments, and never reads or renders a
 * variable value; malformed result text leaves `malformed` set so the view can
 * fall back to a plain text row instead of inventing a card.
 */
export interface EnvOsCardView {
  phase: "preparing" | "start" | "result";
  action: "read" | "import";
  scope: string;
  platform: string;
  domains: EnvOsCardDomain[];
  counts: EnvOsCardCounts;
  scan?: EnvOsCardScan;
  planId: string;
  error: string;
  raw: string;
  malformed: boolean;
}

function asRecord(value: unknown): AnyRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as AnyRecord)
    : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function positiveNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
}

function parsedObject(value: string): AnyRecord | undefined {
  if (!value.trimStart().startsWith("{")) return undefined;
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return undefined;
  }
}

function argumentsOf(block: AnyRecord): AnyRecord | undefined {
  if (typeof block.argsRaw === "string") return parsedObject(block.argsRaw);
  const call = asRecord(block.call);
  return typeof call?.argsRaw === "string" ? parsedObject(call.argsRaw) : undefined;
}

/** Read one string argument from either the legacy raw text or the host's lazy view. */
function argumentText(block: AnyRecord, key: string): string {
  const call = asRecord(block.call);
  for (const source of [block.args, call?.args]) {
    const args = asRecord(source);
    const read = args?.text;
    if (typeof read !== "function") continue;
    try {
      const value = read.call(args, key);
      if (typeof value === "string") return value;
    } catch {
      // A host-side lazy reader must never make the card fail to render.
    }
  }
  return text(argumentsOf(block)?.[key]);
}

function textBlocks(block: AnyRecord): string[] {
  if (!Array.isArray(block.content)) return [];
  const out: string[] = [];
  for (const item of block.content) {
    const content = asRecord(item);
    if (content?.type === "text" && typeof content.text === "string") out.push(content.text);
  }
  return out;
}

function payloadOf(block: AnyRecord): AnyRecord | undefined {
  for (const textBlock of textBlocks(block)) {
    const parsed = parsedObject(textBlock);
    if (parsed) return parsed;
  }
  return undefined;
}

function isEnvOsPayload(payload: AnyRecord): boolean {
  return (
    "platform" in payload ||
    "domains" in payload ||
    "scan" in payload ||
    "summary" in payload ||
    "rows" in payload ||
    "planId" in payload ||
    "applied" in payload ||
    "diff" in payload
  );
}

function domainsOf(payload: AnyRecord | undefined): EnvOsCardDomain[] {
  if (!Array.isArray(payload?.domains)) return [];
  const out: EnvOsCardDomain[] = [];
  const seen = new Set<string>();
  for (const item of payload.domains) {
    const row = asRecord(item);
    const id = text(row?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      available: row?.available === true,
      count: count(row?.count),
      writable: row?.writable === true,
      ...(text(row?.source) ? { source: text(row?.source) } : {}),
      ...(text(row?.reason) ? { reason: text(row?.reason) } : {}),
    });
  }
  return out;
}

function summaryCount(summary: AnyRecord | undefined, key: string): number {
  return count(summary?.[key]);
}

function scanOf(payload: AnyRecord | undefined): EnvOsCardScan | undefined {
  const row = asRecord(payload?.scan);
  const state = text(row?.state);
  if (!state) return undefined;
  return {
    state,
    ...(text(row?.finishedAt) ? { finishedAt: text(row?.finishedAt) } : {}),
    stale: row?.stale === true,
    refreshing: row?.refreshing === true,
    available: count(row?.available),
    total: count(row?.total),
    entries: count(row?.entries),
    ...(text(row?.error) ? { error: text(row?.error) } : {}),
  };
}

/** True while the server reports that a background scan still needs polling. */
export function osScanPending(scan: unknown): boolean {
  const row = asRecord(scan);
  if (!row) return false;
  return (
    row.state === "idle" ||
    row.state === "scanning" ||
    row.stale === true ||
    row.refreshing === true
  );
}

/** Build the compact card model from one toolview owner's stage props. */
export function envOsCardModel(props: unknown): EnvOsCardView {
  const root = asRecord(props) ?? {};
  const block = asRecord(root.block) ?? {};
  const phase =
    root.phase === "preparing" || root.phase === "start" || root.phase === "result"
      ? root.phase
      : block.kind === "tool-result"
        ? "result"
        : block.phase === "start"
          ? "start"
          : "preparing";
  const parsed = phase === "result" ? payloadOf(block) : undefined;
  const payload = parsed && isEnvOsPayload(parsed) ? parsed : undefined;
  const summary = asRecord(payload?.summary);
  const diff = Array.isArray(payload?.diff) ? payload.diff : [];
  const domains = domainsOf(payload);
  const values = domains.reduce((total, domain) => total + domain.count, 0);
  const available = domains.filter((domain) => domain.available).length;
  const isError = block.isError === true;
  const errorRow = asRecord(block.error);
  // Keep raw text only when it is the fallback, never alongside a parsed
  // result: the JSON may still contain a value the card deliberately omits.
  const raw = payload === undefined ? textBlocks(block).join("\n") : "";
  const error =
    text(errorRow?.reason) ||
    text(errorRow?.code) ||
    text(errorRow?.name) ||
    (isError ? (raw.split("\n", 1)[0] ?? "") : "");
  const action =
    argumentText(block, "action") === "import" ||
    payload?.planId !== undefined ||
    count(payload?.applied) > 0 ||
    diff.length > 0
      ? "import"
      : "read";

  return {
    phase,
    action,
    scope: text(payload?.scope) || argumentText(block, "scope") || "user",
    platform: text(payload?.platform),
    domains,
    counts: {
      values,
      domains: domains.length,
      available,
      same: summaryCount(summary, "same"),
      differs: summaryCount(summary, "differs"),
      osOnly: summaryCount(summary, "os-only"),
      pluginOnly: summaryCount(summary, "plugin-only"),
      changes: positiveNumber(payload?.count) || count(payload?.applied) || diff.length,
      applied: count(payload?.applied),
      duplicates: Array.isArray(payload?.osDuplicates) ? payload.osDuplicates.length : 0,
    },
    ...(scanOf(payload) ? { scan: scanOf(payload) } : {}),
    planId: text(payload?.planId),
    error,
    raw,
    malformed: phase === "result" && payload === undefined && !isError,
  };
}
