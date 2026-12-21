#!/usr/bin/env node
/**
 * Keep exactly one public npm entry point: dsh-env-general.
 *
 * The five implementation layers remain workspace packages so their boundaries
 * stay testable, but they are private and must never be packed or published on
 * their own. This check fails before CI reaches npm when that invariant drifts.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const packagesDir = join(root, "packages");
const layers = ["client", "core", "runtime", "system", "tools"];
const version = readFileSync(join(root, "VERSION"), "utf8").trim();

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

const manifests = [];
for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const path = join(packagesDir, entry.name, "package.json");
  try {
    manifests.push({ dir: entry.name, manifest: readJson(path) });
  } catch {
    // A package directory without a manifest is not a publishable package.
  }
}

const publicPackages = manifests.filter(({ manifest }) => manifest.private !== true);
if (publicPackages.length !== 1 || publicPackages[0]?.manifest.name !== "dsh-env-general") {
  const names = publicPackages.map(({ manifest }) => manifest.name).join(", ") || "(none)";
  throw new Error(`公开发布面必须只有 dsh-env-general，当前为：${names}`);
}

for (const layer of layers) {
  const found = manifests.find(({ manifest }) => manifest.name === `dsh-env-${layer}`);
  if (!found) throw new Error(`缺少实现层 dsh-env-${layer}`);
  if (found.manifest.private !== true) {
    throw new Error(`实现层 dsh-env-${layer} 必须标记为 private`);
  }
}

const bundle = publicPackages[0].manifest;
if (bundle.dsh?.bundle?.patch !== "./cordis.patch.yml") {
  throw new Error("dsh-env-general 必须声明 dsh.bundle.patch");
}
for (const layer of layers) {
  if (!(bundle.dependencies ?? {})[`dsh-env-${layer}`]) {
    throw new Error(`dsh-env-general 缺少工作区依赖 dsh-env-${layer}`);
  }
}

// The workspace root is also the update-compatible GitHub entry. It must stay a
// private facade over the committed self-contained github-package/ output so a
// market update that drops `#path:/github-package` still installs a DSH bundle.
const rootManifest = readJson(join(root, "package.json"));
if (rootManifest.name !== "dsh-env-general") {
  throw new Error(`仓库根门面包名必须是 dsh-env-general，当前为 ${String(rootManifest.name)}`);
}
if (rootManifest.private !== true) {
  throw new Error("仓库根门面必须保持 private，避免绕过单包发布流程");
}
if (rootManifest.version !== version) {
  throw new Error(`仓库根门面版本 ${String(rootManifest.version)} != VERSION ${version}`);
}
if (rootManifest.dsh?.bundle?.patch !== "./github-package/cordis.patch.yml") {
  throw new Error("仓库根门面必须声明 dsh.bundle.patch=./github-package/cordis.patch.yml");
}
if (!existsSync(join(root, "github-package", "cordis.patch.yml"))) {
  throw new Error("缺少 github-package/cordis.patch.yml，请先运行 pnpm package:github");
}
for (const layer of layers) {
  const name = `dsh-env-${layer}`;
  if (rootManifest.dependencies?.[name] !== `file:github-package/vendor/${name}`) {
    throw new Error(`仓库根门面依赖 ${name} 必须指向 file:github-package/vendor/${name}`);
  }
}
if (JSON.stringify(rootManifest.dependencies ?? {}).includes("workspace:")) {
  throw new Error("仓库根门面依赖不得含 workspace: 协议");
}

const publish = readFileSync(join(root, ".github", "workflows", "publish.yml"), "utf8");
if (!publish.includes("pnpm package:npm")) {
  throw new Error("publish.yml 必须通过 pnpm package:npm 构建唯一公开包");
}
if (publish.includes("order=\"dsh-env-core")) {
  throw new Error("publish.yml 仍在按六包顺序发布");
}

const release = readFileSync(join(root, ".github", "workflows", "release.yml"), "utf8");
if (release.includes("( cd \"packages/$pkg\"")) {
  throw new Error("release.yml 仍在附加五个实现层 tarball");
}

console.log("publish surface: dsh-env-general");
console.log("root facade: private git-installable bundle over github-package/");
console.log(`private implementation layers: ${layers.map((layer) => `dsh-env-${layer}`).join(", ")}`);
console.log("publish workflows: single package only");