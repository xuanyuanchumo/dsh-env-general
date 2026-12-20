/**
 * `${VAR}` interpolation over a resolved value map.
 * @module dsh-env-core/interpolate
 */
import type { ResolvedValue } from "./types.js";
/**
 * Maximum size of one expanded value in UTF-16 code units.
 *
 * The per-value reference guard and depth cap do not bound the output size:
 * doubling templates (`A=${B}${B}`, `B=${C}${C}`, …) stay under both caps and
 * would otherwise expand to terabytes of string before any limit fires. The
 * cap keeps interpolation linear in the number of stored values and turns a
 * hostile chain into a deterministic `E_VALUE_INVALID` instead of an OOM.
 */
export declare const MAX_EXPANDED_CHARS: number;
/**
 * Expand `${VAR}` in every resolved value.
 *
 * Unknown names stay literal so OS templates such as `${HOME}` are not
 * destroyed; a cycle throws {@link ErrorCode.referenceCycle}. Escaped
 * `$${VAR}` is unescaped after expansion and never treated as a reference.
 * Secretness propagates through references: a plain key that inlines a secret
 * value is marked secret so every mask/export/reveal gate covers it as well.
 */
export declare function interpolateValues(values: Map<string, ResolvedValue>, windows?: boolean): void;
