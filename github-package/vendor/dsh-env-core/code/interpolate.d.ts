/**
 * `${VAR}` interpolation over a resolved value map.
 * @module dsh-env-core/interpolate
 */
import type { ResolvedValue } from "./types.js";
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
