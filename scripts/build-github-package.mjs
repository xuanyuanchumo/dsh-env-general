import { access, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const output = join(root, "github-package");
const packages = ["core", "system", "runtime", "tools", "client"];
const names = packages.map((name) => `dsh-env-${name}`);

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

for (const name of packages) {
  const source = join(root, "packages", name);
  const target = join(output, "vendor", `dsh-env-${name}`);
  await mkdir(join(target, "code"), { recursive: true });
  await cp(join(source, "lib"), join(target, "code"), { recursive: true });

  if (name === "client") {
    await cp(join(source, "client.js"), join(target, "client.js"));
    await cp(join(source, "locale"), join(target, "locale"), { recursive: true });
    if (await cp(join(source, "icon.svg"), join(target, "icon.svg")).catch(() => false)) {
      // icon is optional in older builds
    }
  }

  const manifest = await readJson(join(source, "package.json"));
  manifest.main = "code/index.js";
  manifest.types = "code/index.d.ts";
  manifest.exports = Object.fromEntries(
    Object.entries(manifest.exports).map(([key, value]) => {
      if (key === ".") {
        return [
          key,
          {
            types: "./code/index.d.ts",
            default: "./code/index.js",
          },
        ];
      }
      if (key === "./client") return [key, "./client.js"];
      if (key === "./icon") return [key, "./icon.svg"];
      return [key, value];
    }),
  );
  manifest.files = name === "client" ? ["code", "client.js", "icon.svg", "locale"] : ["code"];
  delete manifest.scripts;
  delete manifest.devDependencies;
  manifest.dependencies = Object.fromEntries(
    Object.entries(manifest.dependencies ?? {}).map(([dependency, range]) => [
      dependency,
      range.startsWith("workspace:") ? `file:../${dependency}` : range,
    ]),
  );
  if (Object.keys(manifest.dependencies).length === 0) delete manifest.dependencies;
  await writeJson(join(target, "package.json"), manifest);
}

const bundle = await readJson(join(root, "packages", "bundle", "package.json"));
bundle.name = "dsh-env-general";
bundle.dependencies = Object.fromEntries(names.map((name) => [name, `file:vendor/${name}`]));
bundle.files = ["cordis.patch.yml", "README.md", "LICENSE", "vendor"];
delete bundle.scripts;
delete bundle.devDependencies;
await writeJson(join(output, "package.json"), bundle);

await cp(join(root, "packages", "bundle", "cordis.patch.yml"), join(output, "cordis.patch.yml"));
await cp(join(root, "packages", "bundle", "LICENSE"), join(output, "LICENSE"));

const readme = `# dsh-env-general（GitHub 直装包）

这是从仓库构建出的单包分发包，五层实现已内联在 \`vendor/\`，无需 npm registry，也无需 pnpm workspace。

## 安装

DSH 桌面端与网页端共用 profile 机制，安装到桌面 profile：

\`\`\`bash
dsh plugin --profile desktop add github:xuanyuanchumo/dsh-env-general#path:/github-package
\`\`\`

安装到独立 Web profile（profile 不存在时先用 web 模板创建，否则只有 bare profile，启动后没有 Web 服务）：

\`\`\`bash
dsh my-web --from-default-profile web --dump-config
dsh plugin --profile my-web add github:xuanyuanchumo/dsh-env-general#path:/github-package
dsh my-web --no-open
\`\`\`

安装后重启 DSH。桌面端在左侧边栏点击「环境」；网页端从启动日志中的 URL 打开后同样点击「环境」。

仓库根也是同一个 bundle 的兼容门面（用于更新目标丢失 \`path:\` 选择器时仍能安装）：

\`\`\`bash
dsh plugin --profile desktop add github:xuanyuanchumo/dsh-env-general
\`\`\`

## 说明

- 安装源是 GitHub 仓库的 \`github-package\` 子目录；仓库根门面委托给同一份 \`github-package/vendor\`。
- 包名 \`dsh-env-general\`，声明 \`dsh.bundle.patch\`，装配 core / system / runtime / tools / client 五层。
- 不包含 prepare 构建步骤，安装时不需要允许 git 构建脚本。
- 本地包由 \`pnpm package:github\` 生成；源码仍是仓库 \`packages/\`。
`;
await writeFile(join(output, "README.md"), readme);

for (const name of names) {
  const manifest = await readJson(join(output, "vendor", name, "package.json"));
  if (manifest.name !== name) throw new Error(`vendor 包名不匹配：${manifest.name} != ${name}`);
  if (manifest.main !== "code/index.js") throw new Error(`${name} 的 main 未指向 code/index.js`);
  await access(join(output, "vendor", name, "code", "index.js"));
  for (const [dependency, range] of Object.entries(manifest.dependencies ?? {})) {
    if (!String(range).startsWith("file:../")) {
      throw new Error(`${name} 仍含非本地依赖 ${dependency}=${range}`);
    }
  }
}

const rootManifest = await readJson(join(output, "package.json"));
if (rootManifest.name !== "dsh-env-general") throw new Error("直装包根名称必须是 dsh-env-general");
if (rootManifest.dsh?.bundle?.patch !== "./cordis.patch.yml") {
  throw new Error("直装包未声明 dsh.bundle.patch");
}
for (const name of names) {
  if (rootManifest.dependencies?.[name] !== `file:vendor/${name}`) {
    throw new Error(`根包未内联依赖 ${name}`);
  }
}
if (JSON.stringify(rootManifest).includes("workspace:")) {
  throw new Error("直装包仍含 workspace 协议依赖");
}
await access(join(output, "cordis.patch.yml"));
await access(join(output, "LICENSE"));

// The workspace root is the update-compatible GitHub entry. Validate that it
// delegates to this generated output instead of drifting into a root package
// without a DSH bundle (which dshmarket's update target used to install).
const workspaceManifest = await readJson(join(root, "package.json"));
const workspaceVersion = (await readFile(join(root, "VERSION"), "utf8")).trim();
if (workspaceManifest.name !== "dsh-env-general") {
  throw new Error("仓库根门面名称必须是 dsh-env-general");
}
if (workspaceManifest.private !== true) {
  throw new Error("仓库根门面必须保持 private");
}
if (workspaceManifest.version !== workspaceVersion) {
  throw new Error(`仓库根门面版本 ${String(workspaceManifest.version)} != VERSION ${workspaceVersion}`);
}
if (workspaceManifest.dsh?.bundle?.patch !== "./github-package/cordis.patch.yml") {
  throw new Error("仓库根门面 dsh.bundle.patch 未指向 ./github-package/cordis.patch.yml");
}
for (const name of names) {
  if (workspaceManifest.dependencies?.[name] !== `file:github-package/vendor/${name}`) {
    throw new Error(`仓库根门面未内联依赖 ${name}`);
  }
}
if (JSON.stringify(workspaceManifest.dependencies ?? {}).includes("workspace:")) {
  throw new Error("仓库根门面依赖仍含 workspace: 协议");
}
await access(join(root, "github-package", "cordis.patch.yml"));

console.log(`github package written to ${output}`);
console.log(
  `install: dsh plugin --profile desktop add github:xuanyuanchumo/dsh-env-general#path:/github-package`,
);
