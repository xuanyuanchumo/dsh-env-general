/**
 * `${VAR}` interpolation over a resolved value map.
 * @module dsh-env-core/interpolate
 */

import { EnvError, ErrorCode } from "./errors.js";
import { keyId } from "./path.js";
import type { ResolvedValue } from "./types.js";

const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/;
const ESCAPE = "\u0000";

function expand(text: string, values: Map<string, ResolvedValue>, windows: boolean): string {
  const stack: string[] = [];
  const expandOne = (input: string): string => {
    // Escapes are neutralized on every entry, including recursive expansion of
    // a referenced value, so `$${X}` stays literal even when another value
    // inlines it through a `${VAR}` chain.
    let output = input.replaceAll("$${", `${ESCAPE}{`);
    // Search resumes after each resolved or skipped reference. An unknown name
    // must not hide known references that follow it: `%A%;${UNKNOWN};${B}`
    // still has to expand B and leave only UNKNOWN literal.
    let offset = 0;
    let guard = 0;
    while (offset < output.length) {
      const match = REFERENCE.exec(output.slice(offset));
      if (!match) return output;
      const start = offset + (match.index ?? 0);
      const name = match[1]!;
      const id = keyId(name, windows);
      const found = values.get(id);
      if (!found) {
        // Unknown references stay literal: PATH templates often name
        // process variables the model does not own.
        offset = start + match[0].length;
        continue;
      }
      if (stack.includes(id)) {
        throw new EnvError(
          ErrorCode.referenceCycle,
          `circular reference: ${[...stack, id].join(" -> ")}`,
        );
      }
      guard += 1;
      if (guard > 64) {
        throw new EnvError(ErrorCode.referenceCycle, "reference expansion exceeded 64 steps");
      }
      stack.push(id);
      const replacement = expandOne(found.value);
      stack.pop();
      output = output.slice(0, start) + replacement + output.slice(start + match[0].length);
      offset = start + replacement.length;
    }
    return output;
  };
  return expandOne(text);
}

/**
 * Expand `${VAR}` in every resolved value.
 *
 * Unknown names stay literal so OS templates such as `${HOME}` are not
 * destroyed; a cycle throws {@link ErrorCode.referenceCycle}. Escaped
 * `$${VAR}` is unescaped after expansion and never treated as a reference.
 */
export function interpolateValues(
  values: Map<string, ResolvedValue>,
  windows = process.platform === "win32",
): void {
  // Expansion reads a snapshot of the raw layer output. Reading the map being
  // rewritten made results depend on iteration order: an earlier entry inlined
  // a raw escaped value, a later entry inlined an already-expanded one, and the
  // two disagreed. With the snapshot, expansion is a pure function of the
  // merged layers and every entry sees the same references.
  const raw = new Map(values);
  for (const [key, item] of raw) {
    values.set(key, {
      ...item,
      value: expand(item.value, raw, windows).replaceAll(`${ESCAPE}{`, "${"),
    });
  }
}
