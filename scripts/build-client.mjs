import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageDir = resolve(root, "packages/client");
const bundlePath = resolve(packageDir, "lib/client-bundle/dsh-env-client.bundle.js");
const targetPath = resolve(packageDir, "client.js");
const bin = (name) => (process.platform === "win32" ? `${name}.cmd` : name);

execFileSync(bin("vite"), ["build", "--config", "vite.client.config.mjs"], {
  cwd: packageDir,
  stdio: "inherit",
  shell: process.platform === "win32",
});

const bundle = readFileSync(bundlePath, "utf8").trim();
const output = `/* 由 src/client 下的模块打包生成，请勿直接编辑。 */
(() => {
${bundle}

window.__ModuleLoader__.load({
  id: "dsh-env-client",
  factory(require) {
    const React = require("react");
    return __DSH_ENV_CLIENT_BUNDLE__.createClient(React);
  },
});
})();
`;

writeFileSync(targetPath, output, "utf8");
execFileSync(bin("vp"), ["fmt", "client.js"], {
  cwd: packageDir,
  stdio: "inherit",
  shell: process.platform === "win32",
});
console.log(`client bundle written: ${targetPath}`);
