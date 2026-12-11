import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// 验证单包 npm 产物：从 tarball 安装后，五层依赖必须全部由包内 bundled 依赖满足，
// 再把安装结果交给装配 E2E 启动真实 DSH 校验功能。

const root = resolve(import.meta.dirname, "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const node = process.execPath;
const version = (await readFile(join(root, "VERSION"), "utf8")).trim();
const tarball = join(root, "dist", `dsh-env-general-${version}.tgz`);

execFileSync(node, [join(root, "scripts", "build-npm-package.mjs")], {
  cwd: root,
  stdio: "inherit",
});

// 沙箱放在项目 tmp/ 下，并先写入独立的 package.json：
// 用户主目录与项目根都声明了 packageManager/devEngines，npm 会沿目录向上查找并误判环境。
// 有本地 package.json 后，npm 以沙箱自身为项目根，安装语义与真实使用者一致。
const sandboxRoot = join(root, "tmp");
await mkdir(sandboxRoot, { recursive: true });
const sandbox = await mkdtemp(join(sandboxRoot, "npm-e2e-"));
await writeFile(
  join(sandbox, "package.json"),
  `${JSON.stringify({ name: "npm-e2e-sandbox", private: true }, null, 2)}\n`,
  "utf8",
);
try {
  console.log(`sandbox=${sandbox}`);
  execFileSync(
    npm,
    [
      "install",
      tarball,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--loglevel",
      "error",
      // 真实使用场景里 DSH 宿主已提供 @deepseek-ai/* peer 依赖；空白沙箱只验证
      // 包内 bundled 依赖能否自洽安装，因此跳过 peer 自动解析。
      "--legacy-peer-deps",
    ],
    { cwd: sandbox, stdio: "inherit", shell: process.platform === "win32" },
  );

  const packageDir = join(sandbox, "node_modules", "dsh-env-general");
  await access(join(packageDir, "package.json"));
  for (const layer of ["core", "system", "runtime", "tools", "client"]) {
    const resolved = execFileSync(
      node,
      [
        "-e",
        `process.stdout.write(require.resolve("dsh-env-${layer}", { paths: [${JSON.stringify(packageDir)}] }))`,
      ],
      { encoding: "utf8" },
    );
    if (!resolved.includes(`dsh-env-${layer}`)) {
      throw new Error(`dsh-env-${layer} 未能从单包解析：${resolved}`);
    }
    console.log(`resolved dsh-env-${layer}: ${resolved}`);
  }

  execFileSync(node, [join(root, "scripts", "e2e-package.mjs"), packageDir], {
    cwd: root,
    stdio: "inherit",
  });
} finally {
  await rm(sandbox, { recursive: true, force: true }).catch(() => {});
}
