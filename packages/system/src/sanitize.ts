/** Environment variables removed before spawning child processes. */
const SECRET_NAME = /(key|secret|token|password|credential)/i;

/** Names kept even when they match the secret pattern. */
const ALLOW = new Set(["KEYBOARD", "KEY_REPEAT_DELAY"]);

/** Remove credentials from a child-process environment. */
export function sanitizeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (SECRET_NAME.test(key) && !ALLOW.has(key)) continue;
    out[key] = value;
  }
  return out;
}

/** True when a variable name looks like a credential. */
export function isSecretName(key: string): boolean {
  return SECRET_NAME.test(key) && !ALLOW.has(key);
}
