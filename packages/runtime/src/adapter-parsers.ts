// R43: version-manager CLI output parsers (pure text transformations).
import { isSafeVersion, lines } from "./adapter-shared.js";

export function parseNvmList(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(text)) {
    const match = line.match(/^(?:\*|->)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
    if (match?.[1]) rows.add(match[1]);
  }
  return [...rows];
}

/** FNM uses the same `vX` row shape as nvm, optionally with a default marker. */
export function parseFnmList(text: string): string[] {
  return parseNvmList(text);
}

/** Parse `volta list node` output into plain versions. */
export function parseVoltaList(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(text)) {
    for (const match of line.matchAll(/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g)) {
      if (match[1]) rows.add(match[1]);
    }
  }
  return [...rows];
}

/** Strip a leading `v` from a Volta image directory name. */
export function parseVersionName(name: string): string | undefined {
  const match = name.match(/^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);
  return match?.[1];
}

/** Parse `nvm root` output into an absolute directory. */
export function parseNvmRoot(text: string): string | undefined {
  for (const line of lines(text).reverse()) {
    const index = line.indexOf(":");
    if (index > 0) {
      const value = line.slice(index + 1).trim();
      if (/^[A-Za-z]:[\\/]|^\//.test(value)) return value;
    }
    if (/^[A-Za-z]:[\\/]|^\//.test(line)) return line;
  }
  return undefined;
}

/** Parse `nvm ls-remote` output into plain versions. */
export function parseNvmRemote(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(text)) {
    const match = line.match(/^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
    if (match?.[1]) rows.add(match[1]);
  }
  return [...rows];
}

/** Parse `pyenv versions --bare --skip-aliases`. */
export function parsePyenvVersions(text: string): string[] {
  return lines(text).filter(
    (line) => line !== "system" && !line.endsWith("/envs") && isSafeVersion(line),
  );
}

/** Parse `pyenv install -l`, dropping the heading and helper aliases. */
export function parsePyenvRemote(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(text)) {
    if (/^available versions:?$/i.test(line)) continue;
    if (!isSafeVersion(line)) continue;
    rows.add(line);
  }
  return [...rows];
}

/** Parse `rustup toolchain list` into toolchain names. */
export function parseRustupToolchains(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(text)) {
    const name = line.split(/\s+/)[0];
    if (name && isSafeVersion(name)) rows.add(name);
  }
  return [...rows];
}

/** Pick the concrete toolchain name for a requested version. */
export function resolveToolchain(installed: string[], version: string): string {
  return (
    installed.find((item) => item === version) ??
    installed.find((item) => item.startsWith(`${version}-`)) ??
    version
  );
}

const SDKMAN_VENDORS =
  /^\d+(?:\.\d+){0,3}-(?:tem|amzn|zulu|ibr|corretto|open|graal|nik|ms|sapmachine|ea|albba|kona)$/i;

/** Strip ANSI color from manager output before parsing tables. */
export function stripAnsi(text: string): string {
  const esc = String.fromCharCode(27);
  return text.replace(new RegExp(`${esc}\\[[0-9;]*m`, "g"), "");
}

/** Parse `sdk list java` rows into SDKMAN candidate ids. */
export function parseSdkmanRemote(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(stripAnsi(text))) {
    for (const token of line.split(/[^A-Za-z0-9._-]+/)) {
      if (SDKMAN_VENDORS.test(token)) rows.add(token);
    }
  }
  return [...rows];
}

/** Normalize installed SDKMAN candidate directory names. */
export function parseSdkmanInstalled(names: string[]): string[] {
  return names.filter((name) => name !== "current" && SDKMAN_VENDORS.test(name));
}

/** Parse `gvm listall` / `gvm list` rows into plain Go versions. */
export function parseGvmRemote(text: string): string[] {
  const rows = new Set<string>();
  for (const line of lines(stripAnsi(text))) {
    // GVM marks the default toolchain with `=>` and other rows with `->` or
    // `*`; strip every marker shape before reading the command token.
    const token = line
      .replace(/=>|->|[*]/g, " ")
      .trim()
      .split(/\s+/)[0];
    if (!token) continue;
    const name = token.startsWith("go") ? token.slice(2) : token;
    if (/^\d+\.\d+(?:\.\d+)?$/.test(name)) rows.add(name);
  }
  return [...rows];
}
