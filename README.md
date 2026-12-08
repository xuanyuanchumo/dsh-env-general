# dsh-env-general

[![GitHub](https://img.shields.io/badge/GitHub-xuanyuanchumo-181717?logo=github)](https://github.com/xuanyuanchumo)
[![Repository](https://img.shields.io/badge/repository-dsh--env--general-4f7cff?logo=git)](https://github.com/xuanyuanchumo/dsh-env-general)

DeepSeek Harness（DSH）的统一环境与运行时管理器。用一个插件管理六层作用域的环境变量，以及 Java、Maven、Node、Python、Go、Rust 等运行时的版本安装与切换。

> 当前状态：**v0.1 可构建实现，运行时适配器、用户级系统同步与 Web 面板已接入**。六个包均已落地，core/system/runtime/tools/client 通过类型检查与单元测试；runtime 支持 native / nvm / pyenv / rustup，user 作用域的 set/unset/apply/rollback 与 runtime_use 会同步写入 OS 用户环境；左侧边栏「环境」面板可管理六层作用域、跨层生效值、运行时、快照与体检。bundle 已在 DSH Web profile 中完成装配、真实加载与 UI 冒烟。实现边界与偏差见 [实现说明](./docs/implementation/00-实现说明.md)。

## 解决什么问题

DSH 的 profile、项目与会话各自有环境需求，但环境变量和运行时版本分散在系统设置、shell 配置、`nvm`/`pyenv`/`sdkman` 等工具里：

- 同一个项目换机器就要重装一遍运行时。
- 改一个 `JAVA_HOME` 会污染全局。
- PATH 被多个工具反复追加，无法判断哪一段是谁写的。
- 密钥容易进日志、进子进程环境。

本项目把这些统一到一个可审计、可回滚、可分层覆盖的模型里。

## 设计要点

| 主题     | 结论                                                                   |
| -------- | ---------------------------------------------------------------------- |
| 作用域   | 六层：`sys` → `user` → `dshGlobal` → `profile` → `session` → `project` |
| 写入模型 | 工具只产出 plan 与 diff，确认后才由 Provider 落盘                      |
| 存储     | `ctx.storage` KV + 原子写文档层，默认 JSON，无原生依赖                 |
| 系统写入 | Windows 注册表 / POSIX shell rc，带 PATH 账本与快照回滚                |
| 运行时   | 适配器模式：native / nvm / pyenv / rustup，统一 `list / install / remove / use / detect` |
| 密钥     | 只存引用（可选 vault），默认掩码，子进程环境清洗                       |
| 前端     | 左侧边栏「环境」入口；同源回环 API，只转发已注册工具                   |
| 版本     | 根目录 `VERSION` 单一来源，`pnpm version:check` 校验全部包             |
| 技术栈   | Vite+ 单链 + Node 24 + TypeScript 7 + Vitest 5                         |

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
- [实现说明（v0.1）](./docs/implementation/00-实现说明.md)
- 参考项目研究：[XuanSysEnv 研究](./docs/research/00-项目研究总览.md)

## 包结构

```
packages/
├── core/      dsh-env-core     纯引擎：作用域、合并、计划、诊断、存储
├── system/    dsh-env-system   系统读写：注册表、shell rc、环境清洗
├── runtime/   dsh-env-runtime  运行时：适配器、版本源、下载校验、解包、激活
├── tools/     dsh-env-tools    18 个工具（环境 9 / 运行时 6 / 版本源 3）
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
pnpm -r run check     # 每个包格式 + Lint + 类型
pnpm -r run test      # 52 个测试
pnpm -r run build     # vp pack + tsc 声明
pnpm version:check    # 校验 VERSION 与六个 package.json 一致
pnpm --filter dsh-env-general pack --pack-destination dist
```

版本发布只改根目录 `VERSION`，再执行 `pnpm version:sync`；`gate` 会先跑 `version:check`。

单包构建在包目录执行 `pnpm exec vp pack`。

## 安装

发布后：

```bash
dsh plugin --profile desktop add dsh-env-general
```

本地验证可不发布：在测试 profile 的 `cordis.patch.yml` 中用 `file:///` 指向各包 `lib/index.js`，再 `dsh --profile <name> --dump-config`。

## Web 面板

安装组合包后启动 Web profile，在左侧边栏点击「环境」：

- 总览：六层作用域计数、运行时与已安装版本、诊断与快照摘要。
- 变量：切换「本作用域 / 生效值」，查看跨层覆盖来源、复制值、新增/编辑/删除；写操作先生成 diff 计划，再确认应用，密钥需要二次确认显示。
- 运行时：查看 adapter、根目录与已安装版本，安装/切换/探测；user 作用域会同步 OS。
- 快照与体检：回滚历史 revision，去重 PATH，导出掩码后的作用域。

面板请求只走同源 `/api/dsh-env/*`，宿主拒绝非回环来源，并且 `/tool` 只转发本插件 18 个已注册工具。

## 非目标

- 不做通用包管理器，不替代 `nvm`/`pyenv` 的日常命令。
- 首版不做云同步与团队共享。

## 仓库与反馈

- GitHub：<https://github.com/xuanyuanchumo/dsh-env-general>
- 作者：<https://github.com/xuanyuanchumo>
- 问题与建议：<https://github.com/xuanyuanchumo/dsh-env-general/issues>

## 许可

MIT。
