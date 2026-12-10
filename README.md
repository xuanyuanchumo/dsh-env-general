# dsh-env-general

[![GitHub](https://img.shields.io/badge/GitHub-xuanyuanchumo-181717?logo=github)](https://github.com/xuanyuanchumo)
[![Repository](https://img.shields.io/badge/repository-dsh--env--general-4f7cff?logo=git)](https://github.com/xuanyuanchumo/dsh-env-general)

DeepSeek Harness（DSH）的统一环境与运行时管理器。用一个插件管理六层作用域的环境变量，以及 Node、npm、pnpm、Python、Java、Maven、Go、Rust 等运行时的版本安装与切换。

> 当前状态：**v0.9.1 续传、首屏与性质测试版**。在 v0.8 的索引 ETag、离线回退、Host/Origin 围栏之上，下载加入 URL 专属 `.part` 与 `Range` 续传（206 接续、200/416 重启，完整后校验 SHA-256，`.part` 默认 24h/1 GiB 上限并随安装清扫缓存目录），overview/paths 支持 ETag/304，首屏只取六作用域 summary 并先渲染、再后台换完整数据，变量表按可视区窗口化物化；项目 `.dshenv.toml` 支持 marker 监听与变更后重应用，面板激活前先展示 `[env]` 差异再确认，命名项目作用域 `project:<name>` 可从总览直接查看变量；API 响应补齐 CSP，源选择按健康/优先级评分，快照改为内容寻址并加入日志分段与断号检测，面板提供中英切换和主题 token；引入 `fast-check` 落地 10 条性质（各 1000 次）。真实 Chrome 8000 条基准 summary 冷 110.0 ms / 热态中位 88.1 ms（本轮 5 次采样）。client、system、tools 已达统一 90/85 覆盖率；core 补测后语句/行 94.50/95.69、分支 87.19；runtime 补测后语句/行 95.18/95.53、分支 89.68，五个包均达到统一口径。运行时内置 9 族（Node、npm、pnpm、Python、Java、Maven、Gradle、Go、Rust）：`runtime_update` 支持同主版本预演/一键安装并切换，旧版本保留可回退，跨主版本只提示不自动升级；npm/pnpm 走 registry packument、SHA-512 与包内 `bin` 生成启动器，并以 `pathPriority=100` 保证切换 Node 后仍排在 PATH 前面；支持主安装根 + 附加安装根，内置 native 族可图形化增删扫描根，外部版本默认只读、显式 `allowExternal` 才删除；版本表展示每个版本的安装路径，切换会同时写入 home、辅助变量（如 Go `GOROOT`、Maven `M2_HOME`、Gradle `GRADLE_HOME`）与 PATH；fnm、volta、pyenv-win 已接入自动适配。机器级环境写入默认关闭，只能由人在面板显式开启（固定确认串 + 管理员令牌检查，重启 DSH 后复位），Agent 工具没有开启入口；`sys` 配置兜底已废弃并忽略。宿主会话目录自动激活已接入 `agent/pre-step`，终端 shell `cd` 仍不跟随。六个包通过 `pnpm gate`（460 个测试 + 五包覆盖率阈值）。实现边界见 [实现说明](./docs/implementation/00-实现说明.md)，修复回执见 [审计报告 §15–§41](./docs/audit/00-需求-设计-实现一致性审计与优化建议.md)。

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
| 测试     | 460 个单元/集成测试 + 五包覆盖率阈值；真实 Chrome 首屏基准 + 沙箱 E2E + 真机只读校验                                                                                                                        |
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
- [实现说明（v0.9.1）](./docs/implementation/00-实现说明.md)
- [一致性审计与优化建议](./docs/audit/00-需求-设计-实现一致性审计与优化建议.md)
- 参考项目研究：[XuanSysEnv 研究](./docs/research/00-项目研究总览.md)

## 包结构

```
packages/
├── core/      dsh-env-core     纯引擎：作用域、合并、计划、诊断、存储
├── system/    dsh-env-system   系统读写：注册表、shell rc、环境清洗
├── runtime/   dsh-env-runtime  运行时：适配器、版本源、下载校验、解包、激活
├── tools/     dsh-env-tools    39 个工具（环境 17 / 运行时 18 / 版本源 4）
├── client/    dsh-env-client   Web 面板、左侧边栏入口与回环 HTTP 桥
└── bundle/    dsh-env-general  组合包与 cordis.patch.yml
```

## 环境要求

| 项         | 版本                            |
| ---------- | ------------------------------- |
| DSH 桌面版 | `>=0.2.3-alpha.2 <0.3.0`        |
| Node       | `>=24.11.0`（宿主内置 24.22.3） |
| pnpm       | 11.x（宿主随包 11.28.5）        |
| TypeScript | 7.0.x                           |
| Vite+      | 1.9.x                           |

## 开发命令

```bash
pnpm install
pnpm engine:check     # Node >=24.11.0；gate 首步也会执行
pnpm -r run check     # 每个包格式 + Lint + 类型
pnpm -r run test      # 460 个测试
pnpm test:coverage    # 460 个测试 + 分包含覆盖率阈值
pnpm docs:check       # 对照覆盖率和测试数，校验文档硬数字
pnpm -r run build     # vp pack + tsc 声明
pnpm package:github   # 生成可直装的 github-package/（需先 build）
pnpm e2e:sandbox      # 临时 DSH_HOME/profile + 真实 Chrome 冒烟
pnpm e2e:first-screen # 真实 Chrome 首屏基准（4 作用域×2000 条）
pnpm verify:real      # 真机只读：注册表、shell profile、运行时探测
pnpm verify           # gate + 沙箱 E2E + 首屏基准 + 真机校验
pnpm version:check    # 校验 VERSION 与六个 package.json 一致
pnpm --filter dsh-env-general pack --pack-destination dist
```

版本发布只改根目录 `VERSION`，再执行 `pnpm version:sync`；`gate` 会先跑 `version:check`。

单包构建在包目录执行 `pnpm exec vp pack`。

## 安装

桌面端与网页端共用 profile 机制，直接从 GitHub 仓库安装，不需要 npm registry、不需要 pnpm workspace，也不需要本地 `file:` 链接：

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

## Web 面板

安装组合包后启动 Web profile，在左侧边栏点击「环境」：

- 总览：六层作用域计数、运行时与已安装版本、后台安装任务、项目绑定（项目列表可直接查看变量、激活、重新应用或取消激活；`project:<name>` 可单独寻址）、诊断、快照摘要与最近变更。
- 变量：切换「本作用域 / 生效值」，按类型筛选（含 Vault 引用），查看跨层覆盖来源、复制/显示值、新增/编辑/删除、mask 屏蔽、明文密钥一键转入 Vault；支持 `.env` 导入与 `.env`/JSON/YAML 导出（明文需二次确认）。写操作先生成 diff 计划，再确认应用。
- 运行时：查看 adapter、根目录与已安装版本，后台安装并实时显示进度/取消，预发布开关、切换、锁定、探测；新增/编辑/注销自定义族（含 `pathSegments`、`probeHidden`），运行时族与版本可搜索过滤，支持批量检查更新，按族维护版本源（新增、覆盖、编辑、探测、删除、JSON 导入/导出）；锁定版本不可静默切换或删除，user/sys 作用域会同步 OS。
- PATH：一键复制当前探测 PATH，勾选探测来源（进程 / 用户 / 系统），手动加入额外目录，逐段显示存在性、重复段、运行时命中版本与被遮蔽段；多版本冲突单独提示；点「设为当前」即把该目录切换为生效版本，写入后自动读回校验，失败回滚。
- 快照与体检：回滚历史 revision，一键修复大小写重复与悬空 PATH。
- 审计：按作用域查看操作人、时间、revision、键与掩码 diff，并可下载 JSON 或 CSV。

面板请求只走同源 `/api/dsh-env/*`，宿主拒绝非回环来源，并且 `/tool` 只转发本插件 39 个已注册工具。

## 非目标

- 不做通用包管理器，不替代 `nvm`/`pyenv` 的日常命令。
- 首版不做云同步与团队共享。

## 仓库与反馈

- GitHub：<https://github.com/xuanyuanchumo/dsh-env-general>
- 作者：<https://github.com/xuanyuanchumo>
- 问题与建议：<https://github.com/xuanyuanchumo/dsh-env-general/issues>

## 许可

MIT。
