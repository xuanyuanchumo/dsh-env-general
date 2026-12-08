import { describe, expect, it } from "vitest";
import { isSecretName, sanitizeEnv } from "../src/sanitize.js";

describe("sanitizeEnv", () => {
  it("drops credential-like names", () => {
    const env = sanitizeEnv({ PATH: "/bin", API_KEY: "x", GITHUB_TOKEN: "y", SAFE: "z" });
    expect(env.PATH).toBe("/bin");
    expect(env.SAFE).toBe("z");
    expect(env.API_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  it("identifies secret names", () => {
    expect(isSecretName("DB_PASSWORD")).toBe(true);
    expect(isSecretName("PATH")).toBe(false);
  });
});
