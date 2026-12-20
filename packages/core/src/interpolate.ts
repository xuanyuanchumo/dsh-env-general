/**
 * `${VAR}` interpolation over a resolved value map.
 * @module dsh-env-core/interpolate
 */

import { EnvError, ErrorCode } from "./errors.js";
import { keyId } from "./path.js";
import type { ResolvedValue } from "./types.js";

const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/;
const ESCAPE = "\u0000";
/** Maximum references resolved in one value and maximum nesting depth. */
const MAX_EXPANSION_STEPS = 64;

interface Expanded {
  value: string;
  /** True when any referenced value carried secret material, directly or transitively. */
  secret: boolean;
}

function expand(text: string, values: Map<string, ResolvedValue>, windows: boolean): Expanded {
  const stack: string[] = [];
  // Expansion is a pure function of the raw snapshot, so one reference reached
  // from several values expands once. The cache also carries the secret taint
  // of the referenced chain, keeping the lookup order-independent.
  const memo = new Map<string, Expanded>();
  const expandOne = (input: string, depth: number): Expanded => {
    // Escapes are neutralized on every entry, including recursive expansion of
    // a referenced value, so `$${X}` stays literal even when another value
    // inlines it through a `${VAR}` chain. Escaped references never taint.
    let output = input.replaceAll("$${", `${ESCAPE}{`);
    // Search resumes after each resolved or skipped reference. An unknown name
    // must not hide known references that follow it: `%A%;${UNKNOWN};${B}`
    // still has to expand B and leave only UNKNOWN literal.
    let offset = 0;
    let guard = 0;
    let secret = false;
    while (offset < output.length) {
      const match = REFERENCE.exec(output.slice(offset));
      if (!match) return { value: output, secret };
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
      if (guard > MAX_EXPANSION_STEPS) {
        throw new EnvError(ErrorCode.referenceCycle, "reference expansion exceeded 64 steps");
      }
      // The per-value guard above only bounds breadth. A long acyclic chain
      // (A -> B -> C -> …) would recurse once per link and end in a raw
      // RangeError; bound the nesting depth before consulting the memo so the
      // outcome is deterministic regardless of map iteration order.
      if (depth >= MAX_EXPANSION_STEPS) {
        throw new EnvError(ErrorCode.referenceCycle, "reference expansion exceeded 64 steps");
      }
      let nested = memo.get(id);
      if (!nested) {
        stack.push(id);
        nested = expandOne(found.value, depth + 1);
        stack.pop();
        memo.set(id, nested);
      }
      if (found.secret || nested.secret) secret = true;
      output = output.slice(0, start) + nested.value + output.slice(start + match[0].length);
      offset = start + nested.value.length;
    }
    return { value: output, secret };
  };
  return expandOne(text, 0);
}

/**
 * Expand `${VAR}` in every resolved value.
 *
 * Unknown names stay literal so OS templates such as `${HOME}` are not
 * destroyed; a cycle throws {@link ErrorCode.referenceCycle}. Escaped
 * `$${VAR}` is unescaped after expansion and never treated as a reference.
 * Secretness propagates through references: a plain key that inlines a secret
 * value is marked secret so every mask/export/reveal gate covers it as well.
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
    const expanded = expand(item.value, raw, windows);
    values.set(key, {
      ...item,
      value: expanded.value.replaceAll(`${ESCAPE}{`, "${"),
      secret: item.secret || expanded.secret,
    });
  }
}
