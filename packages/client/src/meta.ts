import { readFileSync } from "node:fs";

export const PLUGIN_NAME = "dsh-env-client";

export const VERSION = (() => {
  try {
    return (
      (
        JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
          version?: string;
        }
      ).version ?? "0.0.0"
    );
  } catch {
    return "0.0.0";
  }
})();
