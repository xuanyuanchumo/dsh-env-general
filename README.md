# dsh-env-general

[![GitHub](https://img.shields.io/badge/GitHub-xuanyuanchumo-181717?logo=github)](https://github.com/xuanyuanchumo)
[![Repository](https://img.shields.io/badge/repository-dsh--env--general-4f7cff?logo=git)](https://github.com/xuanyuanchumo/dsh-env-general)
[![npm](https://img.shields.io/npm/v/dsh-env-general?logo=npm)](https://www.npmjs.com/package/dsh-env-general)

DeepSeek Harness（DSH）的统一环境与运行时管理器。用一个插件管理六层作用域的环境变量，以及 Node、npm、pnpm、Python、Java、Maven、Go、Rust 等运行时的版本安装与切换。

> 当前状态：**v0.9.50 宿主 lossless JSON 边界与真实工具卡片 E2E**。在 v0.9.49 卡片基础上，工具输出在边界统一归一化为宿主可接受的 lossless JSON：省略对象 `undefined`、数组洞补 `null`、`Date` 转 ISO，并拒绝 `NaN`/`bigint`/非 plain object/循环引用；修复真实 `0.3.0-rc.1` 会话中 `env_os` 返回 `INVALID_TOOL_OUTPUT` 的缺陷。新增真实 Web 会话卡片 E2E，展开宿主双层折叠后断言 `env_os` 卡片可见、只显示计数且无原始值泄漏。随后补齐 Linux CI 的跨平台断言与 Windows 宿主桥接注入测试（905 个测试 / 69 文件），六个包通过 `pnpm gate`（+ 五包覆盖率阈值，43 个工具）；沙箱 52/52、Web 卡片 17/17、真机只读 17/17；打包装配在 `0.2.3-alpha.4` 与 `0.3.0-rc.1` 各 4/4，npm 单包 4/4。实现边界见 [实现说明](./docs/implementation/00-实现说明.md)，修复回执见 [审计报告 §106](./docs/audit/00-需求-设计-实现一致性审计与优化建议.md)。

## 解决什么问题

DSH 的 profile、项目与会话各自有环境需求，但环境变量和运行时版本分散在系统设置、shell 配置、`nvm`/`pyenv`/`sdkman` 等工具里：

- 同一个项目换机器就要重装一遍运行时。
- 改一个 `JAVA_HOME` 会污染全局。
- PATH 被多个工具反复追加，无法判断哪一段是谁写的。
- 密钥容易进日志、进子进程环境。

本项目把这些统一到一个可审计、可回滚、可分层覆盖的模型里。

## 设计要点

| 主题     | 结论                                                                                                                                                                                        |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 作用域   | 六层：`sys` → `user` → `dshGlobal` → `profile` → `session` → `project`                                                                                                                      |
| 写入模型 | 工具只产出 plan 与 diff，确认后才由 Provider 落盘                                                                                                                                           |
| 存储     | `ctx.storage` KV + 原子写文档层，默认 JSON，无原生依赖                                                                                                                                      |
| 系统写入 | Windows 注册表 / POSIX shell rc，带 PATH 账本与快照回滚；机器级写入默认关闭，仅面板在管理员进程中显式开启 |
| 运行时   | 适配器模式：native / nvm / sdkman / pyenv / gvm / rustup，统一 `list / install / remove / use / detect`；一个主安装根加多个只读附加根、每版本安装路径可见，切换写 home + 辅助变量 + PATH，PATH 分段探测、版本识别与冲突标记、读回校验与自动回滚 |
| 密钥     | `ref` 值只存 vault refId，明文由 `ctx.credentials` 在写入/导出/显示时短暂解析                                                                                                               |
| 前端     | 左侧边栏「环境与运行时」入口；同源回环 API，只转发已注册工具；PATH 页签可勾选探测来源                                                                                                               |
| 测试     | 905 个单元/集成测试 + 五包覆盖率阈值；真实 Chrome 首屏基准 + 沙箱 E2E + 真实 Web 工具卡片 E2E + 真机只读校验 + 打包产物装配                                                                                                                        |
| 版本     | 根目录 `VERSION` 单一来源，`pnpm version:check` 校验全部包                                                                                                                                  |
| 技术栈   | Vite+ 单链 + Node 24 + TypeScript 7 + Vitest 5                                                                                                                                              |

## 文档

- [文档索引](./docs/README.md)
- [需求分析](./docs/requirements/dsh-env-general-需求分析.md)
- [总体设计](./docs/design/00-总体设计.md) ｜ [详细设计](./docs/design/01-详细设计.md)
- [插件开发规范](./docs/design/02-插件开发规范.md)
- [打包发布与装配](./docs/design/03-打包发布与装配.md)
- [技术栈与工具链](./docs/design/04-技术栈与工具链.md)
- [数据与存储设计](./docs/design/05-数据与存储设计.md)
- [接口契约](./docs/design/06-接口契约.md)
- [测试与验收](./docs/design/07-测试与验收.md) ｜ [实施计划](./docs/design/08-实施计划.md)
- [实现说明（v0.9.50）](./docs/implementation/00-实现说明.md)
- [一致性审计与优化建议](./docs/audit/00-需求-设计-实现一致性审计与优化建议.md)
- 参考项目研究：[XuanSysEnv 研究](./docs/research/00-项目研究总览.md)

## 包结构

```
packages/
├── core/      dsh-env-core     纯引擎：作用域、合并、计划、诊断、存储
├── system/    dsh-env-system   系统读写：注册表、shell rc、环境清洗
├── runtime/   dsh-env-runtime  运行时：适配器、版本源、下载校验与可选 Ed25519 签名、解包、激活
├── tools/     dsh-env-tools    43 个工具（环境 18 / 运行时 21 / 版本源 4）
├── client/    dsh-env-client   Web 面板、左侧边栏入口与回环 HTTP 桥
└── bundle/    dsh-env-general  组合包与 cordis.patch.yml
```

## 环境要求

| 项         | 版本                            |
| ---------- | ------------------------------- |
| DSH 桌面版 | `>=0.2.3-alpha.2 <0.3.0` 或 `>=0.3.0-rc.1 <0.4.0`（0.3.x 向前兼容；0.4 需重新审计） |
| Node       | `>=24.11.0`（宿主内置 24.22.3） |
| pnpm       | 11.x（宿主随包 11.28.5）        |
| TypeScript | 7.0.x                           |
| Vite+      | 1.9.x                           |

## 开发命令

```bash
pnpm install
pnpm engine:check     # Node >=24.11.0；gate 首步也会执行
pnpm -r run check     # 每个包格式 + Lint + 类型
pnpm -r run test      # 905 个测试
pnpm test:coverage    # 905 个测试 + 分包含覆盖率阈值
pnpm eol:check        # 校验 LF；.bat/.cmd 允许 CRLF
pnpm docs:check       # 对照覆盖率和测试数，校验文档硬数字
pnpm -r run build     # vp pack + tsc 声明
pnpm package:github   # 生成可直装的 github-package/（需先 build）
pnpm e2e:sandbox      # 临时 DSH_HOME/profile + 真实 Chrome 冒烟
pnpm e2e:tool-card    # 真实 DSH Web 会话 + mock provider 的 env_os 卡片 E2E
pnpm e2e:package      # 临时 DSH_HOME 装配 github-package 并启动 Web
pnpm e2e:dsh-package  # 用 dsh plugin add 安装单包 tarball（走 pnpm）并启动 Web
pnpm e2e:first-screen # 真实 Chrome 首屏基准（4 作用域×2000 条）
pnpm verify:real      # 真机只读：注册表、shell profile、运行时探测
pnpm verify           # gate + 沙箱 E2E + 工具卡片 E2E + 首屏基准 + 真机校验
pnpm version:check    # 校验 VERSION 与六个 package.json 一致
pnpm --filter dsh-env-general pack --pack-destination dist
```

## 仓库约定

- 代码、文档与配置统一使用 LF；Windows 专用 `.bat`/`.cmd` 以 CRLF 检出。规则由根目录 `.gitattributes` 固化，`pnpm eol:check`（以及 `pnpm gate`）会检查索引与工作区行尾。
- 面板右上角「反馈」可复制版本、平台、作用域与界面语言诊断，并打开预填的 GitHub Issue；诊断不包含变量值或密钥。

版本发布只改根目录 `VERSION`，再执行 `pnpm version:sync`；`gate` 会先跑 `version:check`。

单包构建在包目录执行 `pnpm exec vp pack`。

## 安装

桌面端与网页端共用 profile 机制。组合包版本为 `0.9.16`，推荐直接安装：

```bash
# 桌面端
dsh plugin --profile desktop add dsh-env-general

# 网页端（已有 web profile）
dsh plugin --profile web add dsh-env-general
dsh web
```

从 0.9.16 起，`dsh-env-general` 是自包含单包：`dsh-env-client`、`dsh-env-core`、`dsh-env-system`、`dsh-env-runtime`、`dsh-env-tools` 五层实现以 `bundledDependencies` 内联在 tarball 内，`dsh` 只解析这一个包，不再需要单独拉取五个实现包；也不需要本地 workspace 或 `file:` 链接。

如果不想使用 npm registry，也可以直接从 GitHub 仓库安装自包含直装包：

```bash
# 桌面端
dsh plugin --profile desktop add github:xuanyuanchumo/dsh-env-general#path:/github-package

# 网页端（已有 web profile）
dsh plugin --profile web add github:xuanyuanchumo/dsh-env-general#path:/github-package
dsh web
```

如果目标 Web profile 还不存在，先创建，否则只有 bare profile、没有 Web 服务：

```bash
dsh my-web --from-default-profile web --dump-config
dsh plugin --profile my-web add github:xuanyuanchumo/dsh-env-general#path:/github-package
dsh my-web --no-open
```

安装后重启 DSH；桌面端在左侧边栏点击「环境」，网页端从启动日志的 URL 打开后同样点击「环境」。

`github-package/` 是仓库内的自包含直装包：五层实现已内联在 `vendor/`，依赖全部改为包内相对路径，且不含 `prepare`/`build` 脚本。它由 `pnpm build && pnpm package:github` 生成，随源码一起提交；`pnpm gate` 会重新生成并校验包结构。

本地联调也可以安装生成目录：

```bash
dsh plugin --profile desktop add file:D:/Projects/TraeProjects/dsh-env-general/github-package
```

每个版本的 GitHub Release 都附带 CI 构建的产物，适合锁定版本或离线安装：

- `dsh-env-general-<版本>.tgz`：自包含单包（五层实现已 bundled），`npm i ./dsh-env-general-<版本>.tgz` 即可离线安装
- `dsh-env-general-<版本>-github-package.tar.gz`：自包含直装包，解压后按上面的 `file:` 方式安装
- `dsh-env-<包>-<版本>.tgz`：五个实现包的独立 tarball，仅在需要单独锁定某一层时使用
- `SHA256SUMS.txt`：全部附件的校验和

单包产物由 `pnpm package:npm` 生成。两条验证路径都覆盖：`pnpm e2e:npm-package` 在空白目录用 npm 安装 tarball，`pnpm e2e:dsh-package` 走 DSH 真实的 `dsh plugin add`（内部 pnpm）路径安装同一个 tarball，两者都会跑一遍 DSH 装配检查。

```bash
# 以 0.9.16 为例，锁定该版本的产物
curl -LO https://github.com/xuanyuanchumo/dsh-env-general/releases/download/v0.9.16/dsh-env-general-0.9.16-github-package.tar.gz
tar -xzf dsh-env-general-0.9.16-github-package.tar.gz
dsh plugin --profile desktop add file:./github-package
```

## Web 面板

安装组合包后启动 Web profile，在左侧边栏点击「环境」：

- 总览：六层作用域计数、运行时与已安装版本、后台安装任务、项目绑定（项目列表可直接查看变量、激活、重新应用或取消激活；`project:<name>` 可单独寻址）、诊断、快照摘要与最近变更。
- 变量：切换「本作用域 / 生效值」，按类型筛选（含 Vault 引用），查看跨层覆盖来源、复制/显示值、新增/编辑/删除、mask 屏蔽、明文密钥一键转入 Vault；支持 `.env` 导入与 `.env`/JSON/YAML 导出（明文需二次确认）。写操作先生成 diff 计划，再确认应用。
- 运行时：查看 adapter、根目录与已安装版本，后台安装并实时显示进度/取消，预发布开关、切换、锁定、探测；新增/编辑/注销自定义族（含 `pathSegments`、`probeHidden`），运行时族与版本可搜索过滤，支持批量检查更新，按族维护版本源（新增、覆盖、编辑、探测、删除、JSON 导入/导出，可为单源配置 Ed25519 归档签名；索引签名可选 `raw` 或带有效期/序号的 `manifest` 清单）；锁定版本不可静默切换或删除，user/sys 作用域会同步 OS。
- PATH：一键复制当前探测 PATH，勾选探测来源（进程 / 用户 / 系统），手动加入额外目录，逐段显示存在性、重复段、运行时命中版本与被遮蔽段；多版本冲突单独提示；点「设为当前」即把该目录切换为生效版本，写入后自动读回校验，失败回滚。
- 快照与体检：回滚历史 revision，一键修复大小写重复与悬空 PATH。
- 审计：按作用域查看操作人、时间、revision、键与掩码 diff，并可下载 JSON 或 CSV。

面板请求只走同源 `/api/dsh-env/*`，宿主拒绝非回环来源，并且 `/tool` 只转发本插件 43 个已注册工具。右上角 GitHub 入口直接打开项目仓库；「反馈」弹窗展示项目版本/许可与项目仓库、Issues、Releases、插件市场链接，并可复制诊断信息或打开预填 Issue；诊断不包含变量值或密钥。

## 非目标

- 不做通用包管理器，不替代 `nvm`/`pyenv` 的日常命令。
- 首版不做云同步与团队共享。

## 仓库与反馈

- GitHub：<https://github.com/xuanyuanchumo/dsh-env-general>
- npm：<https://www.npmjs.com/package/dsh-env-general>
- 作者：<https://github.com/xuanyuanchumo>
- 问题与建议：<https://github.com/xuanyuanchumo/dsh-env-general/issues>

## 许可

MIT。
