import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// 产出可通过 npm 安装的单包 dsh-env-general：
// 五层实现以 bundledDependencies 的形式内联在 tarball 的 node_modules 中，
// 因此 package.json 里不再出现任何 file: 依赖，registry 安装也能解析。

const root = resolve(import.meta.dirname, "..");
const outDir = join(root, "dist");
const staging = join(outDir, "npm-package");
const layers = ["core", "system", "runtime", "tools", "client"];
const names = layers.map((layer) => `dsh-env-${layer}`);
const version = (await readFile(join(root, "VERSION"), "utf8")).trim();
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

await rm(staging, { recursive: true, force: true });
await mkdir(join(staging, "node_modules"), { recursive: true });
await mkdir(outDir, { recursive: true });

for (const file of ["cordis.patch.yml", "README.md", "LICENSE"]) {
  await cp(join(root, "packages", "bundle", file), join(staging, file));
}

const bundleManifest = await readJson(join(root, "packages", "bundle", "package.json"));
if (bundleManifest.private === true) {
  throw new Error("公开发布包 dsh-env-general 不能标记为 private");
}
bundleManifest.version = version;
bundleManifest.dependencies = Object.fromEntries(names.map((name) => [name, version]));
bundleManifest.bundledDependencies = names;
await writeJson(join(staging, "package.json"), bundleManifest);

for (const layer of layers) {
  const source = join(root, "packages", layer);
  const target = join(staging, "node_modules", `dsh-env-${layer}`);
  await mkdir(target, { recursive: true });

  const manifest = await readJson(join(source, "package.json"));
  if (manifest.private !== true) {
    throw new Error(`实现层 ${manifest.name} 必须标记为 private，避免绕过单包直接发布`);
  }
  manifest.version = version;
  // 嵌套清单仅用于运行时解析；去掉 private 以免部分 npm 版本把 bundled
  // 依赖当成不可安装的私有包。源码清单仍保留 private 作为发布围栏。
  delete manifest.private;
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    if (dependency.startsWith("dsh-env-")) {
      manifest.dependencies[dependency] = version;
    }
  }
  await writeJson(join(target, "package.json"), manifest);

  await cp(join(source, "lib"), join(target, "lib"), { recursive: true });
  await cp(join(source, "README.md"), join(target, "README.md"));
  if (layer === "client") {
    await cp(join(source, "client.js"), join(target, "client.js"));
    await cp(join(source, "locale"), join(target, "locale"), { recursive: true });
    await cp(join(source, "icon.svg"), join(target, "icon.svg"));
  }
}

const [packed] = JSON.parse(
  execFileSync(npm, ["pack", "--pack-destination", outDir, "--json"], {
    cwd: staging,
    encoding: "utf8",
    shell: process.platform === "win32",
  }),
);

const included = new Set(packed.files.map((file) => file.path.replaceAll("\\", "/")));
const required = [
  "package.json",
  "cordis.patch.yml",
  "LICENSE",
  "README.md",
  ...names.flatMap((name) => [
    `node_modules/${name}/package.json`,
    `node_modules/${name}/lib/index.js`,
  ]),
  "node_modules/dsh-env-client/client.js",
  "node_modules/dsh-env-client/locale/zh.json",
];
const missing = required.filter((file) => !included.has(file));
if (missing.length > 0) {
  throw new Error(`单包产物缺少文件：${missing.join(", ")}`);
}

const manifest = await readJson(join(staging, "package.json"));
if (Object.values(manifest.dependencies).some((range) => String(range).includes(":"))) {
  throw new Error("单包依赖仍含非 registry 版本号");
}

console.log(
  `npm package ready: dist/${packed.filename} (${packed.files.length} files, ${Math.round(packed.size / 1024)} KiB)`,
);
console.log(`bundled: ${names.join(", ")}`);
