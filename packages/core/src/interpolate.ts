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
  const expandOne = (current: string): string => {
    let output = current;
    let guard = 0;
    while (true) {
      const match = REFERENCE.exec(output);
      if (!match) return output;
      const name = match[1]!;
      const id = keyId(name, windows);
      const found = values.get(id);
      if (!found) {
        // Unknown references stay literal: PATH templates often name
        // process variables the model does not own.
        return output;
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
      output =
        output.slice(0, match.index) + replacement + output.slice(match.index + match[0].length);
    }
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
  for (const [key, item] of values) {
    const escaped = item.value.replaceAll("$${", `${ESCAPE}{`);
    values.set(key, {
      ...item,
      value: expand(escaped, values, windows).replaceAll(`${ESCAPE}{`, "${"),
    });
  }
}
