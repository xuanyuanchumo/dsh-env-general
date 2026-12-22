# DSH 宿主与社区插件实践

> 状态：v0.9.62 调研稿。宿主基线 `@deepseek-ai/dsh-* 0.2.3-alpha.4`、`@deepseek-ai/cordis 4.1.0`，并实测 `0.3.0-rc.2`；本项目为 pnpm workspace 六包，但只有一个公开发布包 `dsh-env-general`。本文只记录可核对的宿主契约、本项目现状和可落地差距，不把宿主内部实现当作稳定 API。

## 1. 宿主能力基线

### 1.1 生命周期与依赖注入

DSH 插件运行在 Cordis 容器中。`Service` 通过静态 `inject` 声明依赖，`ctx` 上的服务按作用域解析；插件用 `ctx.effect()` / `ctx.on()` 注册副作用，返回 disposer，卸载时统一回收。这决定了三条约束：

1. 插件不得在模块顶层持有跨会话状态。会话、作用域、路由都随 `ctx` 生命周期创建和销毁。
2. 长任务（安装、探测、抓取）必须挂在服务上并有取消/超时，不能依赖某次工具调用的 Promise 存活。
3. 服务构造函数只做轻量初始化；读盘、拉起子进程、注册 watcher 放到 `init/ready`，失败要能降级并给出稳定错误码。

本项目对应实现：`EnvService.init` 加载 store 后建立索引；`RuntimeService` 把安装放入 `RuntimeJobs`；`dispose()` 关闭 watcher、释放单写者租约；工具层用 `runWithSession` 绑定宿主会话。

### 1.2 工具注册与作用域

`ctx.tools.register()` 把工具注册到调用作用域，根作用域决定模型看到哪些条目；同名工具在近层遮蔽远层，同作用域重复注册直接失败。`ToolDefinition` 的稳定契约包括：

- `parameters`（Schemastery/JSON Schema）与 `output`（`schema` + `render`），输出必须可序列化、可回放；
- `execute(args, exec)`，`exec.signal` 用于取消，`exec.agent.session` 标识会话；
- 可选 `presentationMeta`、`finalizeContent`、`guidance`、`timeout`、执行目标声明；
- 工具错误应使用宿主错误码/结构化错误，不要把异常文本当协议。

本项目 43 个工具全部声明 `output` 与 `render`，并把 `exec.agent.session` 传入核心服务；`env_*` 工具在 `execute` 外层做参数校验和错误映射。关于 `guidance`：宿主官方契约（`@deepseek-ai/dsh-tools` `contracts.d.ts`）明确它只保留既有工具的系统提示词段落，“adding guidance is discouraged, and a new tool puts what the model needs into its description and parameter descriptions”。因此本项目**不新增 guidance**，“何时用 env_apply 而不是 env_set”“plan 的 TTL 与回滚边界”这类选择依据写进工具 description 与参数描述（v0.9.14 核对并纠正了早期“补 1–2 段共享 guidance”的建议）。

### 1.3 存储、凭据与审批

宿主提供 `ctx.storage`（KV）与 `ctx.credentials`（凭据引用）seam。本项目的策略是：

- 结构化状态走 `StateStore`，默认 `FileStateStore`（JSON，原子 rename，可选 fsync）；宿主 KV 可用时走 `KvStateStore`，但不假设宿主提供 CAS，因此用 `<dataDir>/.dsh-env.owner` 单写者租约兜底。
- 密钥只存 `vault://<id>` 引用，明文经 `ctx.credentials` 解析；无凭据服务时拒绝落盘明文，而不是静默降级。
- `env_get/env_list` 的 reveal 优先走 `ctx.approval`，无审批服务时回退二次确认参数；headless 与桌面行为一致。

这三条是本项目最重要的宿主适配经验：**能力探测 + 明确降级 + 稳定错误码**，比“假设宿主一定有某个服务”更可靠。

### 1.4 面板与 HTTP 路由

宿主 `sidebar.panellist` 注册面板入口，插件可挂只监听回环的 HTTP 路由。本项目六条路由（静态页、`/api/*`、`/tool`）都校验回环地址，`/tool` 只转发白名单内的 43 个工具，避免面板变成任意工具调用代理。面板是 React 单页，无前端路由库，靠 `page` 状态切换；传输集中在 `client/api.ts`，组件不直接拼 URL；所有写操作都二次确认或显式按钮触发。

### 1.5 工具宿主语义：0.2.3 的 `environment` 在 0.3 更名为 `host`

对照 `@deepseek-ai/dsh-tools` 的 `contracts.d.ts`，0.3.0-rc.2 相对 0.2.3-alpha.4 做了一次**可选字段更名**：`ToolDefinition.environment?: ToolEnvironmentMode` → `host?: ToolHostMode`，`ToolEnvironmentTarget` → `ToolHostTarget`，`resolveEnvironment` → `resolveHost`，失败码 `ENVIRONMENT_UNSUPPORTED` → `HOST_UNSUPPORTED`，执行上下文 `exec.environment` → `exec.host`。两代契约的默认语义相同：**省略字段 = 只在本地主机执行，指向其他主机的调用在策略之前失败**。

本项目的 43 个工具读写的是“运行插件这台机器”的注册表、PATH 与安装目录，没有远程执行面，因此正确做法不是补 `host:"bound"`（那会承诺远端可用），而是**保持省略**，并在 `packages/tools/test/host-mode.test.ts` 与 `scripts/check-dsh-compat.mjs` 双层钉住：任何定义出现 `environment`/`host`/`resolveEnvironment`/`resolveHost` 或源码出现 `exec.environment`/`exec.host` 都会失败。这样 0.2.3 与 0.3 两个宿主代都能加载，且未来真的新增远端主机时不会被误认为已支持。其余 API 面（`dsh-llm` 的 `HarnessError`/`ContentBlock`、`dsh-storage` 的 `KvUnit`）在该版本差中无签名变化，因此仍维持下限-only，不引入上界。

## 2. 本项目分层与依赖方向

```
bundle (宿主装配/配置 schema)
  ├─ client (React 面板 + HTTP)
  ├─ tools  (43 个模型工具)
  ├─ runtime(运行时/版本源/安装/PATH 探测)
  ├─ system (平台探测/系统 PATH 写入)
  └─ core   (作用域/合并/插值/计划/快照/日志/服务)
```

依赖方向严格单向：`core` 不依赖任何平台或宿主 UI；`runtime` 依赖 `core` 的 scope/plan 契约；`tools` 只做参数与错误适配；`client` 通过 HTTP 调工具层；`bundle` 只做装配。这个分层与社区成熟插件（如 mise/asdf 的“核心解析库 + CLI + shell hook + IDE 集成”）一致：**语义核心与执行入口分离**，才能同时支持工具、面板、CI 和测试。

值得保留的四个契约：

1. `ScopeRef` 是唯一作用域标识，`profile`/`session`/`project` 都是它的 kind，不另造“虚拟作用域”。
2. `resolveLayers` 是唯一合并入口，`resolve`、`diagnose`、面板“来源”都复用它，避免三套语义。
3. `Plan` 是不可变预览，`commit` 才写状态；`rollback` 生成补偿快照，保证可再回滚。
4. 所有持久化状态带 `revision`，提交前比对 `baseRevision`，冲突返回 `E_REVISION_CONFLICT` 而不是 last-write-wins。

## 3. 与社区插件的能力对照

| 能力           | 社区常见做法                                                                                                         | 本项目现状                                                                                 | 判断                                                              |
| -------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| 项目级版本声明 | `.nvmrc`、`.tool-versions`、`.ruby-version`、`package.json` Volta/packageManager/engines、`mise.toml`、`global.json` | 读取 `.dshenv.toml` 的 `[env]`；v0.9.9 起只读导入 11 个解析格式（13 个文件名），不直接接管 | 已支持（`runtime_import`，默认预览）                              |
| 自动激活       | shell hook / 目录监听                                                                                                | 宿主无 cwd 事件，需 `env_project activate`；有 marker watcher                              | 受宿主限制，文档已说明                                            |
| 多版本共存     | 安装根下按版本目录                                                                                                   | `RuntimeVersion` 按 scope 账本派生，安装根可覆盖                                           | 已覆盖                                                            |
| 版本源         | nodejs.org/dist、GitHub Releases、HTML 索引                                                                          | 10 种格式，含 github/html，多源评分合并；每源校验策略已补                                  | 哈希策略已覆盖；发布者签名仍缺（见 `08-源发布者签名信任模型.md`） |
| 锁文件/可复现  | `.tool-versions.lock`、`mise.lock`                                                                                   | v0.9.7 已有项目级 `dsh-env.runtime.lock.json`；v0.9.9 补目标机缺源时的校验和回退           | 已支持（`runtime_lockfile`）                                      |
| 密钥管理       | 1Password/Keychain/环境变量                                                                                          | vault ref + 宿主 credentials，拒绝明文落盘                                                 | 已覆盖，需补轮换审计                                              |
| 诊断           | `doctor` 子命令                                                                                                      | `env_diagnose` + runtime `C_ver`，面板冲突提示                                             | 已覆盖                                                            |
| 性能           | 缓存索引、并发去重                                                                                                   | 源索引 `indexInflight` 合并、EMA 评分、summary 计数快路径                                  | 已覆盖                                                            |
| 可观测性       | 结构化日志/事件                                                                                                      | journal、`env/changed`、`runtime/*` 事件、`runtime_metrics` 聚合计数器与审计导出           | 已覆盖                                                            |

对照结论：本项目在“作用域语义、计划/回滚、密钥引用、诊断闭环、生态版本文件导入”上比多数社区工具更完整；主要差距在**跨机器 lock、shell 自动激活、可观测性**，其中 lock 是 P1，后两项受宿主能力或运维需求约束。

## 4. TS/React/官方插件规范对照

### 4.1 TypeScript

- 保持 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`（以仓库 tsconfig 为准），公共导出只导出契约，不导出实现细节。
- 用判别联合表达状态：`SourceFormat`、`ConflictCode`、`PlanAction` 都是闭合联合，新增成员必须让 `switch` 穷尽检查失败，而不是靠默认分支吞掉。
- 错误用类/码而不是字符串前缀；跨包只抛 `EnvError`/`RuntimeError` 或宿主错误。
- 纯函数优先：`merge`、`interpolate`、`diagnose`、`scopes` 不读时钟、不读环境，时钟/平台通过参数注入。

### 4.2 React

- 分层固定为 `contracts`（wire 类型）→ `api`（传输/缓存/错误包络）→ `hooks`（请求生命周期与派生状态）→ `components/pages`（展示）→ `app`（页面组合）→ `main`（DSH slots 注册）。组件不直接 `fetch`，不拼 URL。
- 读请求按需可取消：概览走 `AbortController`，切换作用域、刷新、卸载都会中止旧请求；旧响应不得覆盖新作用域。审计/运行时页仍以序号防陈旧，后续按同一模式接入。
- 大列表输入用 `useDeferredValue` 降低同步过滤阻塞；行窗口已由 `virtual.ts` 提供，变量与系统值页按固定行高只渲染可见段。
- 页面按“页面 + 模态 + 纯展示组件”组织；所有异步写操作有 `busy` 状态、错误条和成功刷新；破坏性操作两步确认。
- 列表用稳定 key（scope id / source id），筛选与搜索在客户端做，避免每次输入打服务端。
- 可访问性：按钮有 `aria-label`，模态有 `role="dialog"` 与 Esc 关闭，表格有表头。
- 文案集中在中英文字典，新增格式/删除动作必须同时补两种语言；渲染错误边界也走字典并提供原地重试。

### 4.3 官方插件实践

- 装配层只做 `Config` schema + `inject` + `apply`，不写业务逻辑；配置默认值集中在 `bundle`，服务内不重复兜底。
- 服务暴露稳定方法，不暴露内部 Map；面板通过工具层而不是直接 import 服务，保持进程/权限边界。
- 事件命名用 `域/动作`（`env/changed`、`runtime/source-added`），payload 只带 id 与摘要，不带明文。
- 测试按“纯函数单测 → 服务集成 → 工具契约 → 面板组件 → 沙箱 e2e → 真机 verify”分层；覆盖率阈值按包设置，core 最高。

## 5. 已落地的改进（截至 v0.9.61）

1. 插值遇未知引用不再中断后续已知引用，且保留环检测与 `$$` 转义。
2. 命名 `profile:<name>`/`session:<name>` 不再叠加同级 active 选择，消除跨 profile/session 串值。
3. 诊断按有效层计算：mask、PATH 合成、replace 丢弃层不再产生虚假 `C_shadow`/`C_dup`。
4. `createPlan` 接受注入时钟，计划 TTL 与提交/剪枝使用同一时间源。
5. 项目作用域补齐 `remove`：活动/仍被 watcher 引用时拒绝，有变量需 `force`，同一保存点清理关联数据，journal 保留。
6. 运行时源补 `github`/`html` 两种格式，格式常量单一来源，`source_add` 校验 format/id/priority，面板下拉补全 10 种。
7. 生态版本文件只读导入：11 个格式 / 13 个文件名（含 `mise.toml`、`.ruby-version`、`package.json` Volta/packageManager/engines）、别名/前缀归一、首文件优先、`shadowed` 告警；`runtime_import` 默认预览，应用阶段只切换已安装版本，不自动安装、不改源文件。
8. 每源 `checksumPolicy`：`inherit/off/warn/require`，`require` 缺 SHA-256/512 报 `E_CHECKSUM_REQUIRED`；`off` 同时关闭续传，避免无摘要的 Range 拼接。
9. `docs:check` 扩展为工具数、诊断码、源格式与测试/覆盖率硬数字的单一校验入口。
10. 打包真机装配脚本化：临时 `DSH_HOME` → web 模板 profile → `plugin add file:github-package` → `dsh --profile … --no-open --port 0` → health/overview。
11. 项目级可移植 lock：`dsh-env.runtime.lock.json` 记录版本、来源 id、归档 URL 与 SHA-256/SHA-512；安装 provenance 持久化，导出缺来源只告警，不伪造摘要。
12. `runtime_lockfile` 三动作：`export` 默认预览、`write:true` 原子写入；`verify` 只读；`apply` 默认预览，`strict:true` 在首次写入前拒绝不可验证行。
13. 面板「锁文件」弹窗接入回环白名单，提供预览导出、写入、校验、应用预览与严格应用；默认不写文件、不切换。
14. v0.9.9 补 `mise.toml` 的 `[tools]` 只读导入（字符串/数组/inline table/`[tools.<name>]`，跨行数组与坏值告警），并按 mise 语义让其优先于 `.tool-versions`。
15. `package.json` 补 Corepack `packageManager`、`volta.yarn`、`engines.npm/pnpm`；精确声明顺序 Volta > packageManager > engines，范围仍走 `range-unmatched`，不自动安装。
16. lock 应用在目标机缺指定源时，按 lock 的 SHA-256/SHA-512 回退到其他源；无校验和拒绝回退，校验和不一致仍拒绝。v0.9.9 的测试为 615 / 50 文件。
17. v0.9.27 客户端分层：传输抽到 `client/api.ts`，`createApiClient` 支持注入 base/fetch；概览请求可中止；变量筛选用 `useDeferredValue`；错误边界本地化并支持重试。测试 768 / 62 文件。
18. v0.9.28 配置三方合并：`runtime.json` 配置按加载/保存基线比较内存与磁盘，非重叠字段保留双方，源数组按 `id` 合并；重叠字段报 `E_STATE_INCONSISTENT` 并带路径；保存失败告警区分配置与作业。测试 772 / 62 文件。
19. v0.9.29 端到端取消与边界收口：`callTool` 透传 `AbortSignal`，HTTP `aborted/close` 桥接工具 `exec.signal`；写工具成功才广播面板刷新，配置冲突有本地化提示与重载；锁超时/陈旧/重试配置化，shell 采样默认 `clean` 并支持 zsh/fish，Vault 列表报告轮换年龄与到期。测试 777 / 62 文件。
20. v0.9.30 跨进程实时与字段级冲突：新增 `change-feed` 与 `GET /events` SSE，按共享 `dataDir` 的 `state.json`/`runtime.json` 元数据广播 `changed`；`EventSource` 与同上下文 `BroadcastChannel` 并存，本地写抑制 1.5 s，插件卸载 abort；`EnvError.details` 携带字段冲突，`POST /conflict` 支持逐字段 `mine`/`disk` 与放弃重载，面板逐字段预览。测试 791 / 63 文件。
21. v0.9.31 跨进程取数与传输兜底：`/overview` 缓存签名加入 `state.json`/`runtime.json` 元数据戳，另一宿主改 runtime 配置/作业/日志不再命中旧 body；新增 `GET /changes` 长轮询与单调 revision，`EventSource` 失败或 `CLOSED` 时客户端切换 fetch，25 s/轮、错误退避 3 s，cursor 超前返回 `reset`；`change-feed` 等待者与 SSE 共用轮询生命周期。测试 801 / 63 文件。
22. v0.9.58 明文读取审计与 Windows 删除韧性：新增 `op:"reveal"` journal（只记键名、不推进 revision、session 不落盘、持久化失败降级为 warning），覆盖 `env_list`/`env_get`/`env_export`/`env_os` 四个明文出口；`fs.rm` 的 `maxRetries/retryDelay` 收敛到 `removeTree`/`removeFile`，卸载、替换、staging 清理与 33 个测试清理点共享同一重试预算。测试 975 / 78 文件。
23. v0.9.59 审计分页与全量导出：`env_journal` 增加 `offset`，`export:true` 忽略分页并写完整过滤轨迹；审计页“加载更多”按 `seq` 去重追加，JSON/CSV 下载遍历服务端 `total`；i18n 增加 zh/en 键集合对齐断言。测试 978 / 78 文件。

### 5.1 DSH 打包装配的可复现命令

```bash
# 1. 初始化一个带 web 模板的临时 profile
dsh --profile pkgprobe --from-default-profile web --dump-config

# 2. 从本地组合包安装（github-package 目录含六个包）
dsh plugin --profile pkgprobe add file:/path/to/github-package

# 3. 启动；已安装 web bundle 时不要再带 `web` 子命令
dsh --profile pkgprobe --no-open --port 0
```

启动日志中的 `dsh web: http://127.0.0.1:<port>/?token=...` 可直接用于健康检查。`GET /api/dsh-env/health` 与 `GET /api/dsh-env/overview?mode=summary` 不依赖浏览器 cookie；Node `fetch` 直接请求 `/?token=...` 可能得到 401 的登录壳页，因此自动检查以 health/overview 为准，面板 HTML 由沙箱 E2E 的真实 Chrome 覆盖。

## 6. 后续迭代建议

| 优先级                       | 事项                                                            | 理由                                                                                                                                                                                      | 验收口径                                                                                                                                                                                                                                                 |
| ---------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1（已完成 v0.9.6）          | 生态版本文件只读导入（`.nvmrc`/`.tool-versions`/`global.json`） | 降低迁移成本，不抢写入权                                                                                                                                                                  | 预览列出文件/请求/已安装/动作；应用只切换已安装版本，源文件与缺失版本不动                                                                                                                                                                                |
| P1（已完成 v0.9.7）          | 项目级运行时 lock                                               | 跨机器/CI 需要固定版本与哈希                                                                                                                                                              | lock 含版本、源 id、sha256/sha512；默认预览，严格应用写入前拒绝不可验证行                                                                                                                                                                                |
| P1（已完成 v0.9.9）          | mise/packageManager 版本声明与 lock 源回退                      | 社区项目常用 mise 与 Corepack；目标机源集合可能不同                                                                                                                                       | `mise.toml` 只读预览；`packageManager`/`volta.yarn`/`engines.npm,pnpm` 映射；缺源按校验和回退，无校验和拒绝                                                                                                                                              |
| P2（已完成 v0.9.6）          | 源签名/哈希策略可配置                                           | github/html 源目前只校验 digest（若有）                                                                                                                                                   | 每源 `inherit/off/warn/require`；`require` 无摘要拒绝                                                                                                                                                                                                    |
| P2（已完成）                 | 面板虚拟列表与增量刷新                                          | 大项目/多版本时全量渲染卡顿                                                                                                                                                               | 5000 行下滚动 60fps，刷新只 diff                                                                                                                                                                                                                         |
| P2（已完成）                 | 指标与审计导出                                                  | 运维需要安装成功率、源延迟                                                                                                                                                                | 暴露 counters，不记录明文                                                                                                                                                                                                                                |
| P2（已完成 v0.9.32–v0.9.41） | 变更信号低延迟与取消                                            | 750 ms 轮询是体验下限，但目录 watch 可毫秒级报告；watcher 在部分网络盘会失败或静默；慢 `stat` 会让轮询 tick 堆积；原子保存可能只报告临时名；关闭态订阅可能悬挂；已中止信号可能仍挂 waiter | `fs.watch` 80 ms 去抖快路径；显式失败 250 ms 快轮询 + 30→300 s 退避；静默句柄在连续两次轮询漏报后重建；同进程 `env/changed` 直接唤醒；并行文档戳；`pollInFlight` 单飞；任何事件都刷新存活时间；已关闭 feed 主动结束 SSE 响应；预中止 signal/请求立即收尾 |
| P3                           | shell 自动激活                                                  | 受宿主 cwd 事件限制                                                                                                                                                                       | 宿主提供事件后再做，不自行轮询                                                                                                                                                                                                                           |
| P2（已完成 v0.9.69）         | 宿主与社区终端环境兼容                                          | 模型 shell/PTY 为 profile-free 启动且子进程清洗 `DSH_*`，插件写入仅影响新终端/重启后的宿主                                                                                                 | Windows `shell` 域只读盘点 PowerShell/Git Bash profile；POSIX 同步已有 bash/zsh/fish rc；PowerShell 受控采样；结论见 `09-终端环境与Shell兼容研究.md` |

以上 P1 两项不改变现有数据模型：导入只产生 `Plan`，lock 只是 `Plan` 的序列化视图；P2 的源校验在 `SourceSpec` 上增加可选策略字段，保持向后兼容。

## 7. 结论

本项目已经具备“作用域语义核心 + 运行时管理 + 工具/面板双入口 + 计划/回滚/审计”的完整闭环，宿主适配遵循“探测能力、明确降级、稳定错误码”。v0.9.7 把项目级可移植 lock 落地后，跨机器复现从人工抄版本变成可校验文件；v0.9.8 补 Ruby 与 Volta/engines；v0.9.9 再补 `mise.toml`、Corepack `packageManager` 与 lock 缺源回退；v0.9.21–v0.9.30 依次补齐多宿主写协调、锁忙语义、配置并发保护、shell 采样、保存退避、跨宿主作业同步、客户端传输分层、配置三方合并与端到端取消。剩余高价值缺口是发布者签名的信任根轮换、shell 自动激活的宿主边界，以及更大数据量下的增量刷新；跨进程变更订阅与字段级冲突选择已在 v0.9.30 落地；v0.9.31 补齐通知后的新鲜取数与无 `EventSource` 时的长轮询通道；v0.9.32 再补 watcher 快路径、同进程 `env/changed` 兜底与长轮询退避；v0.9.33 把 watcher 失败从永久降级改为 250 ms 快轮询加退避自愈，并并行比较文档戳；v0.9.34 增加静默 watcher 探测，连续两次轮询漏报后重建句柄；v0.9.35 开放 `eventWatch`/`eventFallbackPollMs`/`eventWatchRetryMs` 配置，并在 `/changes` 暴露 watcher 降级诊断；v0.9.36 修复退避 `AbortSignal` 监听器在定时器到期后残留的问题；v0.9.37 用 `pollInFlight` 串行化元数据快照，避免网络盘慢 `stat` 让定时轮询无上限堆积；v0.9.38 把 `/changes` 的 `closed:true` 从“成功”改为可重试失败，关闭态沿用 3→10 s 退避而不是立即重连；v0.9.39 把任何目录事件都用于 watcher 存活判定，临时文件名只跳过快轮询；v0.9.40 让已关闭 feed 的 SSE 订阅主动结束响应，避免 `/events` 已发头后永久悬挂；v0.9.41 补齐预中止 signal 的零等待返回、预中止请求的立即 abort，并把 `/changes` 游标收紧为安全整数。v0.9.41 之后仍存在的边界不再散落在各轮记录里，统一登记在审计报告 §97（B1–B10）：宿主存储/HTTP 能力不足、文件系统不可靠、以及收益小于风险的刻意取舍三类，逐条给出缓解手段与复核触发条件。v0.9.42 把审计从传输层扩到合并模型：PATH 的 `secret` 改为对合成值单调，任一贡献层为 secret 即保持掩码，只有 `replace`/`mask` 能清除，避免“secret 分段仍在结果里、标记却被普通 prepend 清掉”的明文泄漏。v0.9.43 转回存储侧：`runtime.json.lock` 的陈旧接管在删除失败时不再空转，而是按 `retryMs` 等待并以 `E_STATE_LOCKED` 有界失败；锁 payload 增加 `nonce`，释放只在 token 匹配时删除，避免接管后旧属主误删新锁。

v0.9.69 补上此前未覆盖的终端环境边界：读取 DSH 宿主 `dsh-shell-env`、`dsh-pwsh-local`、`dsh-bash-local`、`dsh-terminal-bash` 与 `dsh-subprocess` 源码后确认，模型 shell 与交互 PTY 均以 `-NoProfile`/`--noprofile --norc` 的 profile-free 方式启动，子进程会清洗继承的 `DSH_*` 与 `KEY/PASSWORD/SECRET/TOKEN` 键，`shellEnv` 贡献者仅允许 `DSH_*` 且为同步冻结快照。因此插件写入注册表/profile 只对新终端或重启后的宿主生效；本项目相应把 Windows `shell` 域从“不可用”改为只读可读（PowerShell/Git Bash），POSIX `user` 域同步受管块到已存在的 bash/zsh/fish 文件并支持 fish 方言，采样支持 Windows PowerShell 最小环境。详见 `research/09-终端环境与Shell兼容研究.md`。

v0.9.44–v0.9.48 继续把宿主契约落到类型与门禁：v0.9.47 将 `engines.dsh` 扩为 `>=0.2.3-alpha.2 <0.3.0 || >=0.3.0-rc.1 <0.4.0`，并用兼容矩阵锁定实测点/前向点/拒绝点；v0.9.48 从宿主 `dsh-client-ui-tool` 的 `slots.ts` 确认 `tool.call.toolview` 为 keyed slot，按 wire 名注册只读 `env_os` 卡片；v0.9.49 进一步按宿主文档改用 lazy `args` 读取，`argsRaw` 仅作旧宿主回退，并将 inject 回调内的注册异常与未知/重复域纳入本地降级边界。卡片仍只显示计数和域元数据，不把任何环境值带入 Web 组件。

v0.9.50 把“宿主契约”从类型层推进到真实运行时：headless + mock provider 的真实工具调用暴露了 `dsh-tools` 的 lossless JSON 快照会拒绝对象自有 `undefined`，而 HTTP 路径的 `JSON.stringify` 会静默丢弃，导致旧测试全绿但真实对话失败。修复没有只补 `env_os`，而是在 `asJson` 的统一边界归一化全部 75 个输出点，并拒绝 JSON 不能表示的值；随后新增 `e2e-tool-card.mjs`，用真实 DSH Web 会话和 mock provider 驱动 `env_os`，按宿主 UI 展开“已完成”与“已调用工具”两层折叠，验证 `tool.call.toolview` 的可见 DOM、可访问组、计数摘要与零原始值泄漏。这个组合（HTTP 沙箱 + headless 工具调用 + Web 卡片）覆盖了此前单测无法到达的三段真实链路。发布侧同时收敛了 `publish.yml` 的 OIDC Trusted Publisher 路径（六个包、`NPM_PUBLISH_ENABLED` 开关、`dry_run`）：未配置时标签 job 跳过，配置后按依赖顺序发布；公开 registry 仍无 `0.3.1`，因此真实宿主验证固定在 `0.3.0-rc.1`，`0.3.1`/`0.3.99` 由 SemVer 前向矩阵覆盖。

v0.9.51 则补上了“门禁本身是否跨平台”的缺口。`publish.yml` 使用完整 `pnpm gate` 后，Ubuntu runner 依次暴露 system、runtime、tools 的 Windows 假设，最终定位到三类问题：路径分隔符与变量引用语法、大小写敏感语义、平台专属分支的覆盖率统计。修复方式不是放宽测试，而是显式注入平台、提取纯函数（`importCaseConflict`、`writeWindowsWithBroadcast`）并用 mock `child_process` 覆盖 Windows 桥接；文档覆盖率容差仅放宽汇总值，包内棘轮不变。对插件开发者的启示是：跨平台插件应把“平台”作为显式依赖而非环境事实，平台专属分支要么可注入测试，要么在覆盖率统计中明确边界。

v0.9.52 把这套“探测能力、明确降级”的原则用到宿主设置服务。此前本项目只声明 schemastery `Config`，没有 `.volatile()`，也没有 `settings.configure({auto:true})`，所以宿主设置页看不到插件配置；而直接加 volatile 又会让服务读到 `{get()}` 引用。修复分成三段：可调字段标记 `.volatile()`；`liveConfig` 用递归 Proxy 在每次读取时解引用；`configureSettings` 在 `ctx.effect` 内注册并释放页面，服务缺失或重复注册时降级。与社区 `dsh-plugin-git-dev-kb` 的差异只在读取层：社区插件用 `live()` 逐点读取，本项目为了让已有 50+ 个 `this.config.x` 调用点保持可读，采用缓存 Proxy 并在服务边界统一包装。设置页的视觉与写入仍由宿主拥有，插件只负责 schema 投影和实时读取；启动期字段、联合类型与数组不标记 volatile，避免把“需重启”伪装成热更新。

v0.9.53 修正了一个更根本的假设：插件不该替宿主划版本上界。读 `dsh-app-boot/lib/index.js` 可见 `evaluatePluginCompatibility` 只在插件没有自带 `engines.dsh` 时才看 `peerDependencies`，判定使用 `semver.satisfies(version, range, { includePrerelease: true })`；`dsh-package-manifest` 也明确写着“兼容性是声明式的，直到有读取方执行”。宿主没有版本服务、没有 `DSH_VERSION`，`dsh plugin allow-version --dsh-version <exact> --accept-risk` 与 `compatibility.json` 是官方逃生口。这说明上界是产品策略而不是安全边界：写死上界只会让 0.3.1 这类补丁版本强迫用户等插件更新。

因此本项目改为“下限 + 运行期能力契约”：`engines.dsh` 只留 `>=0.2.3-alpha.2`；`probeHostContract` 在挂载时探测 `cordis`/`storage`/`settings`/`credentials`/`approval`/`workingDirectory`/`tools` 的结构，只有 `cordis` 缺失才抛 `E_HOST_INCOMPATIBLE`，其余降级并在诊断/health 中可见。`tier`（verified/forward/unverified）只用于展示，不参与任何分支——这样宿主升级后只要结构契约不变，插件无需重发；结构真的变了，也会给出明确的能力 id，而不是模糊的“版本不兼容”。版本发现本身是尽力而为：asar 内 resolve 不到宿主清单就记 unverified，不影响加载。

v0.9.55 把同一原则用到“管理员权限切换”。宿主桌面主进程用 `requestSingleInstanceLock()` 保证单实例，锁被占用时新实例直接退出；Windows 没有原地提升令牌的 API；而 Electron 的 job object 会在桌面退出时清理 `detached` 子进程（真实实验为 KILLED）。三条约束合起来否定了“运行中自动切管理员”和“后台等待退出再 UAC”两种方案。插件改为只读识别 `desktop`/`cli`/`unsupported`：桌面主 CLI 子进程虽不设置 `DSH_DESKTOP_NODE_EXECUTABLE`，但由主进程以 `stdio[3]="ipc"` 启动，`ELECTRON_RUN_AS_NODE=1` 下 `process.versions.electron`、`process.send` 与 `process.execPath` 同时成立；`dsh.cmd` 复用同一 Electron 运行时但没有 IPC，仍归 CLI。面板给出精确的 `Start-Process -FilePath '<exe>' -Verb RunAs` 供用户退出后执行，CLI 提示管理员终端重跑 `dsh`。`/machine` 的提权门禁与 `sys` 可写判定不变，自动 UAC 仍然不做。结论是：**能引导用户切换，不能替用户切换**；这比依赖宿主私有 `elevate.exe` 或留下后台提权助手更符合最小权限与未来宿主兼容。

v0.9.56 修的是门禁自身的跨平台误报：文档从两指标改成“语句/分支/函数/行”后，`hasCoverage` 仍把第二项当行覆盖；Windows 恰好命中历史两指标行，Linux 才暴露。修复为“首项=语句、末项=行”，保留 0.75 容差，不降低包内阈值。对插件的启示是：文档数字校验也属于 CI 逻辑，必须用多平台实际值做负向/正向断言，不能只在开发机碰巧通过。

v0.9.57 把 v0.9.52 的“volatile 字段必须实时读取”推进到缓存内部：`inventoryCacheMs` 此前在 `OsInventoryCache` 构造时被固化成数字，设置页改动要等宿主重启；现在依赖注入接受 getter，服务每次 `get/status/project` 重新解析。面板桥接同时补了输入边界：`maxBodyBytes`/`timeoutMs` 归一到 64 B–8 MiB / 1–600 s，无 `Content-Length` 的分块体超限也返回 413，带 `warnings` 的概览不再写入缓存。这里没有新增宿主 API，也没有把告警当成可缓存的成功结果；对宿主升级的兼容策略仍是“能力探测 + 默认降级”，不依赖设置页的具体表单实现。

v0.9.58 从两条线继续收口。第一条是**读路径的治理闭环**：此前 `env_list`/`env_get`/`env_export`/`env_os` 读出明文只受审批保护，审批通过后没有任何持久痕迹，审计页只能看到写操作。新增的 `op:"reveal"` 记录只写 scope、actor 与键名，不推进 revision、不广播变更，session 作用域按既有规则不落盘；持久化失败不阻断已批准的读取，而是把“审计未确认”作为 warning 返回。这样“谁在什么时候看了哪些密钥”与“谁改了什么”在同一时间线上可查，同时不把值复制进第二份存储。第二条是**Windows 删除韧性**：`fs.rm` 本就提供 `maxRetries/retryDelay` 处理 EBUSY/ENOTEMPTY/EPERM，但产品与测试都用单次删除，实测门禁在并发负载下会在 `afterEach` 删临时目录时偶发 `ENOTEMPTY`。把策略收敛到 `removeTree`/`removeFile` 后，卸载、替换安装、下载 staging、签名临时目录与测试清理共享同一预算；这属于“平台事实显式化”，而不是放宽断言。宿主侧同时把 0.3 的工具宿主字段更名（`environment`→`host`）写进契约测试与门禁，明确本项目保持“本地主机专用”，不误用 `bound` 承诺远端能力。2026-12-14 进一步把 `e2e-package` 参数化为 `DSH_BIN`，用 npm 安装的 `@deepseek-ai/dsh@0.2.3-alpha.4` 与 `0.3.0-rc.2` 各跑一遍“安装、Web 启动、health、六作用域”四检查，均 4/4；这把“下限-only”从静态范围声明变成了双版本装配证据。

v0.9.59 与 v0.9.60 把审计从“可查”推进到“可证”。v0.9.59 先解决三处“全量”口径不一致：`env_journal` 增加 `offset`/`all`，`export:true` 强制写完整过滤轨迹，面板下载按 500 条/页遍历到 `total`，审计页提供“加载更多”并把交互上限压到 2000 行。v0.9.60 再把生命周期拆开：`BlobStore` 新增可选 `append`，已提交记录按 UTC 月追加到 `audit/YYYY-MM.ndjson`，与 `journalLimit`/段保留期解耦；写入只在 `store.save` 成功后发生，失败提交不会留下“ok”假行；启动时读最新月度文件最后一行的 `seq`，只补缺失尾部。这个设计把“状态文档是权威、审计文件是证据”两条边界写清楚：归档失败不回滚提交，但通过 `auditArchiveErrors()` 暴露；归档不是 WORM，需要防篡改时应外接不可变存储。Windows 侧同时把 5×100 ms 后仍失败的删除包装为 `E_FS_REMOVE_FAILED`，用 `transient/remediation` 区分“稍后重试”和“需要人工处理”。对宿主兼容的结论不变：`engines.dsh` 仍只有下限，能力探测负责运行期判定；审计归档是本地文件能力，不依赖宿主新 API，因此不会收窄未来宿主版本。

v0.9.61 回到发布面本身。社区成熟插件通常只有一个包名，宿主 `dsh plugin add` 也只解析一个入口；本项目却从 0.9.4 起在 npm 同时存在组合包与五个实现层包，工作流按六包顺序发布，Release 还附五个层 tarball。这不是宿主限制，而是发布策略没有跟随 0.9.16 的 `bundledDependencies` 自包含改造。修正方式是：五层源码声明 `private`，只作为 workspace 边界；`build-npm-package` 在嵌套清单中移除 private；`publish.yml`/`release.yml` 只处理 `dsh-env-general`；`publish:check` 把“唯一公开包”变成门禁。registry 侧保留 0.9.4 历史包并标记 deprecated，而不是物理 unpublish，因为 npm 的不可变历史与旧版锁定用户比“搜索结果更干净”更重要。空目录 `npm install dsh-env-general@0.9.61` 只新增一个顶层包，五层从包内 `node_modules` 解析，说明“一个发布入口”不是文档承诺，而是可安装事实。i18n 同时从“仅报告”推进到“基线棘轮”：不阻塞全量迁移，但新增中文界面文本不能再让缺口无声增长。

v0.9.62 把三条“已声明但未闭环”的边界补成实现事实。其一，插值密级传播：普通变量引用 secret（含链式与 PATH 引用）时展开结果标记 `secret:true`，`env_get/env_list/env_export` 与面板按密钥口径掩码，`$${VAR}` 逃逸与未知引用不污染普通值。其二，diff 双侧掩码：`secret` 与 `kind==="secret"` 任一成立即对 add/remove/update/unchanged 两侧都输出 `****`，避免密级升级或 PATH 叠加后计划与日志写入明文。其三，审计归档失败不再丢记录：失败不推进 watermark、停止后续月份、保留尾部并指数退避重试（`auditRetryMs` 默认 5 s，1–60 s），启动 watermark 扫描失败时恢复前不追加，`dispose()` 等待在途写；代价是归档保持 at-least-once，按 `seq` 去重。宿主兼容结论不变：`engines.dsh` 只设下限，运行期靠七项能力探测兜底；这轮改动都在 core 内部与客户端文案层，不依赖新的宿主 API。i18n 扫描器改为按 `translateText` 的真实口径（解码转义 + trim 查表）统计，静态缺口降到 0 并锁入基线；五个历史 npm 包受 registry 72 小时 unpublish 政策阻塞（422），保持 deprecated；2026-12-16 已通过 npm support 表单提交删除请求并收到受理提示，等待 npm 邮件回复。

## 8. v0.9.77 宿主 0.3.0-rc.4 实测与社区知识库对照（R24）

- **取证对象**：本机 DSH 桌面版 `0.3.0-rc.4`（`D:\DSH\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd`，应用资源在 `app.asar` 内）。解包读取 `package.json` 与 `lib/` 源码：`@deepseek-ai/dsh@0.3.0-rc.4`、`cordis@4.2.1`；插件所依赖的服务包 `dsh-shell-env`、`dsh-settings`、`dsh-storage`、`dsh-tools`、`dsh-user-approval`、`dsh-working-directory`、`dsh-host-webserver` 的服务名与调用签名未变；`dsh-client-ui-tool` 仍使用 `tool.call.toolview` 客户端槽位与 `auth: "anonymous"` 路由，`env_os` 工具卡片的注册契约继续成立。
- **与社区知识库的差异**：本机桌面 profile 安装的 `dsh-plugin-dev-kb`（`dsh-plugin-git-dev-kb` 同族）文档镜像停在 `0.3.0-alpha.1`，未覆盖 rc.2/rc.4 的变更。因此本轮以 `app.asar` 内宿主源码与清单为权威证据，同时保留 KB 作为分层与 TS/React 规范参考；后续若 KB 更新，再对照新增/移除的服务与槽位。
- **装配脚本暴露的问题与修复**：`scripts/e2e-package.mjs` 的 `DSH_BIN` 原只用于一次性 CLI 调用，后台 `dsh web` 仍 `spawn("dsh", ...)` 走 PATH；且 `DSH_BIN` 指向 Electron asar 内的 `dsh.cmd` 封装而非独立 Node 脚本。修复为 `dshInvocation(args)`：`.js/.mjs/.cjs` 用当前 Node，`.cmd`/可执行封装在 Windows 上加引号经 shell 启动，一次性调用与后台 Web 共用同一命令。
- **实测结果**：`DSH_BIN="D:\DSH\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" node scripts/e2e-package.mjs` 4/4（安装到临时 profile、Web 启动、健康检查 `dsh-env-client@0.9.77`、overview 六作用域）；`node scripts/build-npm-package.mjs && node scripts/e2e-package.mjs --tgz` 4/4；`scripts/check-dsh-compat.mjs` 通过，`tested` 为 `0.2.3-alpha.4`、`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.4`，`forward` 的 `0.3.x` 与 `future` 的 `0.4.0`/`0.5.0`/`1.0.0`/`99.0.0` 仍按“下限 + 能力契约”接受。`engines.dsh` 保持 `>=0.2.3-alpha.2`、不限制上界。
- **结论**：从 `0.2.3-alpha.4` 到 `0.3.0-rc.4` 的宿主升级未破坏本项目依赖的服务契约与工具卡片槽位；但知识库镜像滞后、桌面封装路径含空格且是 `.cmd`，要求装配测试真正把 `DSH_BIN` 贯通到所有宿主进程，并把每次实测过的宿主版本登记进 `VERIFIED_HOSTS` 与 compat 门禁。后续宿主若调整 `dsh-tools` 输出校验、`dsh-shell-env` 贡献者规则或 `tool.call.toolview` 槽位，应优先按 `app.asar` 溯源并在同一轮补实测证据。

## 9. R25 宿主边界复核（v0.9.78）：环境分层、`.env` bootstrap 过滤与 KB 快照

- **取证范围**：解包本机桌面宿主 0.3.0-rc.4 到 `tmp/host-rc4/dsh/node_modules/@deepseek-ai/`，复核 `dsh-host-environment`、`dsh-launch-environment`、`dsh-app-boot`、`dsh-host-webserver`、`dsh-tools` 五个包；同时检查本机 profile 内 `dsh-plugin-dev-kb`（package 1.9.0，`meta/source.json` 的 `hostVersion` 仍为 `0.3.0-alpha.1`，upgrade-guide 仅到 `v0.3.0-alpha.1/v0.3.0-alpha.2`）与 `dsh-plugin-git-dev-kb` 元数据。
- **宿主环境分层（事实）**：`dsh-host-environment` 仅提供 `collectEnvironment` 静态主机信息（供遥测），不注册服务；`dsh-launch-environment` 提供 `launchEnvironmentOf(ctx)`、`createLaunchEnvironmentSnapshot`、`launchedThroughSsh` 与 `ctx.launchEnvironment`：把 process / project-env / user-env 三层来源（优先级 process > project-env > user-env）合成启动环境并复制进 `process.env`。`dsh-app-boot` 的 `loadLayeredEnv`/`loadEnv` 经 `process.loadEnvFile` 加载 `.env`，并维护 `BOOTSTRAP_NAMES`（`PATH`、`HOME`、`NODE_OPTIONS`、`NODE_PATH`、`HTTP_PROXY`/`HTTPS_PROXY` 代理族、`SSL_CERT_FILE` 等）与 `BOOTSTRAP_PREFIXES = ['DSH_', 'XDG_', 'DYLD_', 'BASH_FUNC_']`：项目 `.env` 与 `$DSH_HOME/.env` 若设置 bootstrap-only 名称会抛错拒绝启动，只有 home 层允许代理与 `DEEPSEEK_BASE_URL`/`DEEPSEEK_SEARCH_BASE_URL`。
- **对插件的影响**：本项目 `runtime/adapters.ts` 的 `commandFor()` 仅从 `process.env` 读取 `DSH_ENV_NVM_BIN`/`FNM_BIN`/`VOLTA_BIN`/`SDKMAN_BIN`/`PYENV_BIN`/`PYENV_WIN_BIN`/`GVM_BIN`/`RUSTUP_BIN` 等指令覆盖；由于宿主对项目/用户 `.env` 中任何 `DSH_*` 名称直接拒绝启动，此前登记的“通过项目 `.env` 注入 `DSH_ENV_*_BIN` 劫持适配器外部命令”向量被宿主层阻断（仅进程级环境可供，属于既有信任边界）。`core/src/store.ts` 的 `defaultDataDir()` 读取 `DSH_HOME` 同理只能来自进程启动环境。`ctx.launchEnvironment` 与 `dsh-host-environment` 目前未被插件消费：可作为后续轮次在终端/诊断页展示“启动环境来源（process/project-env/user-env 与 SSH）”的数据源，本版不引入新宿主 API 依赖。
- **KB 与宿主版本**：`dsh-plugin-dev-kb` 内容未见相对 R24 的新增破坏性变更；其中 `v0.2.2-rc.2` 的 webServer auth/owner Peer 指南此前轮次已处理。宿主检查继续以 `app.asar` 解包源码为本轮权威依据，KB 仅作分层与 TS/React 规范参考；`engines.dsh` 保持下限-only `>=0.2.3-alpha.2`，不限制上界。
- **与 R25 代码变更的关系**：本版未调用新的宿主 API；`E_DISK_FULL`/`E_FS_WRITE_FAILED` 为插件自有错误码，`dsh-tools` 的 `register(tool)`/annotations/output schema 与 `dsh-host-webserver` 的 `auth` 默认 `"required"` 行为均无变化，工具层契约与槽位保持兼容。

## 10. 宿主 launchEnvironment 与环境分层边界复核（v0.9.79 / R26）

- **复核对象**：桌面版 0.3.0-rc.4 的 `@deepseek-ai/dsh-launch-environment`、`@deepseek-ai/dsh-host-environment`、`@deepseek-ai/dsh-app-boot` 分层 `.env` 规则与 `@deepseek-ai/dsh-host-webserver` 鉴权默认值；社区知识库 `dsh-plugin-dev-kb`（package 1.9.0，`meta/source.json` 的 hostVersion 仍 `0.3.0-alpha.1`，未声明新的破坏性变更）。
- **`dsh-launch-environment` 契约**：导出 `launchEnvironmentOf(ctx)`、`createLaunchEnvironmentSnapshot`、`launchedThroughSsh`，并在上下文挂载 `ctx.launchEnvironment`（`LaunchEnvironmentSnapshot`，提供 `get(name)` 与按来源过滤的 `getFrom(name, ...)`；合并顺序 process > project-env > user-env；没有列出全部键的接口）。快照是只读视图，不写 `process.env`。
- **`dsh-host-environment` 契约**：仅导出 `collectEnvironment` 静态主机描述，不注册服务、不提供变更事件。
- **插件消费现状与决策**：本插件仍只依赖下限 `>=0.2.3-alpha.2` 的公共 ctx/服务与自身 `process.env` 读取（`DSH_ENV_*_BIN`、`NVM_DIR`、`PYENV_ROOT`、`RUSTUP_HOME`、`CARGO_HOME`、`VOLTA_HOME`、`FNM_DIR`、`APPDATA`/`LOCALAPPDATA`/`ComSpec`、`DSH_HOME`），未调用 `ctx.launchEnvironment`。原因：该属性在低版本宿主不存在，必须按可选能力读取；快照无枚举接口、仅能按已知变量名查询，无法替代现有 PATH/环境快照与六层模型；其价值是“层来源溯源”诊断而非安装/切换/合并所必需。R26 继续登记为 P3 诊断机会：若 `env_terminal read` 未来需要展示 `PATH`/`DSH_ENV_*_BIN` 来自哪一层，可在 `ctx.launchEnvironment` 存在时按固定变量名调用 `getFrom` 输出只读 provenance，缺失时静默降级，不设宿主版本上界。
- **`dsh-app-boot` 分层规则复核（与 R25 一致）**：`loadLayeredEnv`/`loadEnv` 使用 `process.loadEnvFile`；项目 `.env` 与 `$DSH_HOME/.env` 中 `BOOTSTRAP_NAMES`（PATH/HOME/NODE_OPTIONS/NODE_PATH/代理/SSL_CERT_FILE 等）与 `BOOTSTRAP_PREFIXES`（`DSH_`、`XDG_`、`DYLD_`、`BASH_FUNC_`）为 bootstrap-only，仅 home 层允许代理项与 `DEEPSEEK_BASE_URL`/`DEEPSEEK_SEARCH_BASE_URL`，否则拒绝启动；本插件写 `runtime.json` 与受管变量不触碰这些名称。
- **`dsh-host-webserver`**：`auth` 默认 `"required"` 未变；插件 Web UI/工具卡片继续经宿主鉴权访问，无改动。
- **兼容性结论**：R26 无新增宿主 API 依赖、无上界声明；`VERIFIED_HOSTS` 保持 `0.2.3-alpha.4`、`0.3.0-rc.1`、`0.3.0-rc.2`、`0.3.0-rc.4`；`engines.dsh` 仅 `>=0.2.3-alpha.2`，新宿主版本由运行时能力探测与契约测试兜底。

## 11. 运行时版本归属、默认 Home 命名与无管理员边界复核（v0.9.80 / R27）

- **复核对象**：桌面版 0.3.0-rc.4 的 `@deepseek-ai/dsh-shell-env`（命名空间与保留键）、`@deepseek-ai/dsh-host-webserver`（鉴权默认）、`@deepseek-ai/dsh-tools`（工具注册/schema 校验）、`@deepseek-ai/dsh-app-boot`（`.env` bootstrap 名单）与本机社区知识库 `dsh-plugin-dev-kb`（package 1.9.0，hostVersion 仍 0.3.0-alpha.1）。本轮无新破坏性变更需要适配，继续以宿主解包源码为权威依据。
- **`dsh-shell-env` 命名空间与默认 HOME 命名**：宿主只接受全大写 `DSH_[A-Z0-9_]*` 键并拒绝 8 个保留键；因此内置族默认 Home 变量改为行业通用的 `NODE_HOME`/`NPM_HOME`/`PNPM_HOME`/`PYTHON_HOME`/`GO_HOME`/`RUST_HOME` 后，`ctx.shellEnv` 贡献者仍必须固定注册 9 个 `DSH_*` 键并以当前族 `envKey` 的值作为安装根（`pickRuntimeShellEnv` 优先取 envKey 值再回退 `DSH_*`），不能把标准键直接注册进宿主贡献者。两层命名各司其职：OS/终端/项目环境使用标准名，宿主模型 Shell 视图使用固定 `DSH_*` 镜像。
- **宿主 `.env` bootstrap 与标准名**：`dsh-app-boot` 的 `BOOTSTRAP_PREFIXES` 包含 `DSH_`，此前项目 `.env` 写 `DSH_NODE_HOME` 会触发启动拒绝；默认名改为 `NODE_*_HOME`/`PYTHON_HOME` 等后不再落入 `DSH_` 前缀（仍需遵守 `BOOTSTRAP_NAMES` 对 `PATH`/`HOME`/`NODE_OPTIONS` 等的限制），用户 `.env` 的可用性更好。
- **运行时版本归属**：`versionFromEnvValues` 的路径推断属于插件内部逻辑，不依赖宿主 API；改为按运行时族别名表匹配 PATH 目录名段并保留 `underRoot`（`root`/`installRoots`/适配器根），在不增加 OS 读取的前提下消除混合 PATH 下 npm/pnpm/java/maven/gradle 串报 Node 版本。`currentMany(ids, scope)`、`list()`、`runtime_list` 契约不变，宿主旧版本无需适配。
- **无管理员路径与宿主权限边界**：DSH 桌面版单实例与 Electron job object 策略不变（见 §7），插件不自动提权、不绕过 UAC；运行时安装根默认在插件用户数据目录，`runtime_use` 的 project/session/profile/dshGlobal/user 作用域与配置写入均无需管理员；user 作用域经插件 `envSystem` 写 HKCU/用户 shell 受管块，sys（HKLM）继续要求管理员与机器级写入开关，受限时 UI 引导改用用户作用域。
- **兼容性结论**：无新增宿主 API 依赖、无公开服务/工具 schema 变更、`engines.dsh` 保持下限-only `>=0.2.3-alpha.2` 不限制上界；`VERIFIED_HOSTS` 保持 0.2.3-alpha.4 / 0.3.0-rc.1 / 0.3.0-rc.2 / 0.3.0-rc.4。工具总数仍 44（环境 19、运行时 21、版本源 4）。

## 12. 宿主 launchEnvironment 来源诊断落地与归档清理边界复核（v0.9.81 / R28）

- **复核对象**：桌面版 0.3.0-rc.4 的 `@deepseek-ai/dsh-launch-environment/lib/index.js`、`@deepseek-ai/dsh-host-environment`、`@deepseek-ai/dsh-tools`/`dsh-host-webserver` 既有契约，以及本项目 `core/host-contract.ts`、`runtime/download.ts` 的残余边界。社区知识库仍作为分层/TS/React 规范参考，本轮无新破坏性变更需适配。
- **`dsh-launch-environment` 源码级事实**：`SOURCE_ORDER = ["process","project-env","user-env"]`；`createLaunchEnvironmentSnapshot` 的条目格式精确为 `{ value: string, source, path? }`（`path` 仅层提供时存在），`getFrom(name, sources)` 按 `SOURCE_ORDER` 返回首个命中条目，Windows 用 `toUpperCase()` 折叠键名、其他平台保留大小写；`DSH_LAUNCH_ENVIRONMENT_KEY = "launchEnvironment"`，`launchEnvironmentOf(ctx)` 通过 `ctx.get("launchEnvironment")` 读取，缺省时回退仅含 `process` 层的合成快照；`launchedThroughSsh` 只检查进程层 `SSH_CONNECTION`/`SSH_TTY` 非空字符串。该快照只读、无枚举 API，且是启动时不可变视图，不能替代插件现有 PATH/六层模型或实时 OS 读取。
- **`dsh-host-environment` 结论**：仅导出静态主机描述 `collectEnvironment`，不注册服务、不提供环境变量层来源；本轮继续不消费、不新增依赖，避免为无关遥测引入宿主包耦合。
- **R28 消费边界**：核心 `describeLaunchEnvironment(ctx, keys, options?)` 以结构探测直接读取 `ctx.get("launchEnvironment", false)`（并安全回退直接属性），不导入任何宿主包；只查调用方固定键名，返回 `{ available, reason?, ssh?, keys:[{key,found,source?,path?,reason?}] }`，不复制 `value`；`missing`/`invalid_snapshot`/`lookup_failed` 均显式降级且不抛错。宿主能力契约新增可选 `launchEnvironment` 行，缺省时列入 `degraded` 而不阻断挂载或触发 `E_HOST_INCOMPATIBLE`；`engines.dsh` 继续仅声明下限 `>=0.2.3-alpha.2` 不限制上界。
- **工具与界面消费**：`env_terminal action=read` 只查询 `DSH_HOME`、`PATH` 与 `ADAPTER_COMMAND_ENV_KEYS` 的 8 个 `DSH_ENV_*_BIN`，输出到 `hostShell.launchEnvironment`；终端页以 `terminal-launch-environment` 卡片展示来源层与 `.env` 路径（不显示值），旧后端/旧宿主分别显示“未返回快照/快照不可用（reason）”。沙箱 97/97 验证卡片与 API 无 `value` 字段。
- **归档清理边界**：`extractArchive` 的残余问题（清理失败掩盖原错、已发布安装后空 staging 清理失败被误判为解压失败）本轮收敛：可选 `remove` 注入便于稳定测试，成功发布后空目录清理失败忽略；catch 清理失败保留原错误（`EnvError` 原码/`details`/`cause` + 消息后缀；磁盘满仍 `E_DISK_FULL`；其余仍 `E_PROVIDER_FAILED`）。
- **保持边界的残余项**：① chunked 下载无 `content-length` 时跳过盘前空间预检（无总长度无法做可靠占用预估，不臆测上限）；② 旧 `DSH_*_HOME` 变量值不自动删除（仅清理旧 PATH 引用）；③ Windows `sys`（HKLM）仍需管理员与显式开关（安全边界，用户作用域无管理员路径已闭环）；④ 启动环境快照不可变，不承诺实时反映进程内写入或后续 `.env` 变更；⑤ 发布决策（npm/GitHub Release、tag 推送）仍待用户确认，本轮沿用只推 `origin/main` + 本地 tag。
## 13. 原始字节下载、动态文案与发布链路复核（v0.9.82 / R29）

- **复核对象与结论**：桌面版 0.3.0-rc.4 宿主 API/能力契约无变化，本轮不新增任何 `@deepseek-ai/*` 依赖或能力行；`engines.dsh` 仍只声明下限 `>=0.2.3-alpha.2`，`VERIFIED_HOSTS` 保持 0.2.3-alpha.4 / 0.3.0-rc.1 / 0.3.0-rc.2 / 0.3.0-rc.4。社区知识库分层经验（core 纯函数 / runtime 传输与适配 / client 展示与 i18n、TS strict、React 18.2）继续适用，无新破坏性变更需适配。
- **Node 24 fetch 可观测行为**：未设置 `Accept-Encoding` 时 undici 默认发送 `gzip, deflate` 并透明解压响应，同时保留压缩后的 `Content-Length`/`Content-Encoding` 头，归档校验和与盘前长度估算会失真；显式设置 `accept-encoding: identity` 可约束初始请求。`Range` 请求下 Node 24.14 会再自动追加一个 `identity`，服务端看到 `"identity, identity"`；插件统一显式设置 identity 并以逗号列表语义测试，避免依赖 Node 内部自动头行为。服务器忽略 identity 并返回压缩响应时，插件在读取正文前按 `E_NETWORK` + `details.retryable=false` 拒收，允许上层回退到其他镜像而不是重试同一错误响应。
- **chunked 磁盘余量取舍**：没有 `Content-Length` 时无法获得精确所需字节，R29 以 16 MiB 可用空间作为安全余量，流式阶段每 4 MiB 重新采样；低于余量即 `E_DISK_FULL` 并删除 `.part`，避免耗尽卷空间后才由 ENOSPC 兜底；探测不可用（`undefined`）时关闭监控继续，不因探测能力缺失阻断下载。已知长度仍按精确长度预检，语义不变。
- **动态文案与发布链路**：客户端在 `translateText` 单次匹配模型下需让组合句规则先于通用前缀规则；新增扫描测试覆盖全部中文模板样本。发布工作流对照 GitHub Actions 与 npm Trusted Publishing 实践补上 `pnpm gate`、目标标签检出与 `HEAD == tag^{commit}` 断言，避免“新提交配旧标签”或未经测试发布；与 R28 的归档清理边界共同形成完整生命周期证据。
## 14. 社区 KB 刷新、宿主无损 JSON 契约与无上界准入复核（v0.9.85 / R32）

- **复核对象与来源**：桌面 profile（`C:\Users\86156\.dsh\profiles\desktop`）内 `dsh-plugin-dev-kb@1.9.0`（KB 同步 `2026-12-13T05:23:36.241Z`，commit `bb6cdc3`）与 `dsh-plugin-git-dev-kb@0.14.0`（KB 同步 `2026-12-13`）；本机 DSH 桌面版 `resources/app.asar` 内宿主核心包均为 `0.3.0-rc.4`（cordis `4.2.1`，`dsh-tools` / `dsh-storage` / `dsh-settings` / `dsh-launch-environment` 等），npm registry `@deepseek-ai/dsh` 的 `latest` 亦为 `0.3.0-rc.4`，无比 R31 已验证宿主更新的破坏性变更。
- **`engines.dsh` 不设上界的官方依据**：`develop/basic/publish.md` 明确以 `engines.dsh` 的 SemVer 范围声明组合包支持的 DSH 版本（示例 `>=0.2.0 <0.3.0`），安装与 profile 启动仅拒绝“当前 DSH 不满足范围”的组合包，未声明时回退检查 `@deepseek-ai/dsh*` peer 依赖范围。因此本项目六清单统一声明下限-only `>=0.2.3-alpha.2`（无上界）+ 挂载时能力探测（`check-dsh-compat.mjs` 验证 `0.3.0` / `0.3.1` / `0.3.99` / `0.4.0` / `0.5.0` / `1.0.0` / `99.0.0` 均 accepted，`0.1.0` / `0.2.2` / `0.2.3-alpha.1` rejected），满足“升级不因版本上界被拒”的要求。
- **宿主 0.3.0-rc.3+ 无损 JSON 契约**：`dsh-plugin-git-dev-kb` CHANGELOG 0.14.0 记录 DSH `0.3.0-rc.3` 起 `dsh-tools` 对工具输出执行 `snapshotJsonValue` 校验，含 `undefined` 自有属性、非有限数、`-0`、符号键/不可枚举键或非纯对象时以 `INVALID_TOOL_OUTPUT` 拒绝。从本机 `0.3.0-rc.4` `app.asar` 抽取 `@deepseek-ai/dsh-util-values/lib/index.js` 的 `walkJsonValue` / `snapshotJsonValue` 复核：拒绝 `NaN`/`Infinity`、`-0`、非纯对象、数组额外自有键、对象符号/不可枚举键、循环与 `undefined` 属性。本项目工具层 `packages/tools/src/helpers.ts` 的 `asJson()` 已在工具边界做 `losslessJson` 归一化（丢弃 `undefined` 对象字段、数组空洞补 `null`、`-0 → 0`、`Date → ISO`、拒绝非有限数/非纯对象/循环），与宿主判定一致；本轮复核 44 个工具输出均经 `asJson` 或 `present.ts` 的 `renderJson`（`JSON.stringify`），无直接返回裸对象的旁路，无需改动。
- **分层经验落地**：继续沿用社区成熟插件的 core 纯函数 / system I/O / runtime 服务 / tools 薄边界 / client 展示分层；R32 将 Windows 与 POSIX 分支通过可选 `windows` 参数注入纯函数（`projectMatches` / `matchProjectScope` / `globToRegExp` / `mergeDomains` / `osValueUnresolved`），延续 R30 `joinPath` 注入经验，使平台分支可在任一宿主单测，避免 Linux CI 与 Windows 本地行为漂移。
- **本轮复核发现并闭环的问题**：① 项目作用域匹配在 Windows 上未折叠 origin/cwd 大小写；② `.dshenv.toml` 的 `[env]` 值未经 `validateValue`、`discoverProjectFile` 先 `readFileSync` 后校验长度且对同名目录抛原生 `EISDIR`；③ 引用展开仅限制单值广度未限制嵌套深度，超长无环链以原生 `RangeError` 失败；④ `mergeDomains` 用 `Object.assign` 在 Windows 上保留 `Path`/`PATH` 双键使较早域值可能被精确匹配读回；⑤ `env_os import` 的未解析 shell 键名判定大小写敏感；⑥ 需求 §7.3.1/§7.6 数学口径落后于实现。以上均在 `fix/r32-boundary-closure` 分支修复并补双平台可测的 11 个回归用例，未新增宿主依赖/API/工具 schema。

## 15. 宿主与社区 KB 二次复核、CP936 实测与凭据/POSIX 契约核对（v0.9.86 / R33）

- **复核对象**：本机桌面 profile（`C:\Users\86156\.dsh\profiles\desktop`）内 `dsh-plugin-dev-kb@1.9.0`（KB 同步 `2026-12-13`，上游 commit `bb6cdc3`）与 `dsh-plugin-git-dev-kb@0.14.0`（`metadata`：`verifiedAgainst 0.3.0-rc.2`、`builtAt 2026-12-12T18:13:11.686Z`、30 条）；本机 DSH 桌面版 `0.3.0-rc.4`（`cordis 4.2.1`）与 npm registry `@deepseek-ai/dsh` latest `0.3.0-rc.4` 一致，无更新宿主版本或破坏性 API 变更。`engines.dsh` 继续下限-only `>=0.2.3-alpha.2`、不设上界。
- **宿主 `snapshotJsonValue` 无损 JSON 契约复核**：`dsh-plugin-git-dev-kb@0.14.0` CHANGELOG 记录 `0.3.0-rc.3` 起工具输出快照拒绝值为 `undefined` 的自有属性；核对其 `tools.md` 契约正文，并再次 `git grep` 确认本项目工具层所有输出均经 `asJson`（`losslessJson`）或 `render.present` 的 `renderJson`，无裸对象旁路；本轮未新增工具/输出字段。
- **凭据契约（`reference/subsystems/credentials.md`）**：宿主 `CredentialRef` 为 POSIX 风格环境变量名；`credentialKeys` 作用域为 `user`/`secure` 且限制 `^[a-z][a-z0-9-]*$`（本项目不消费）；`CredentialFace.unset(ref) => boolean` 与 `describe` 可选返回 `writable` 的现有用法兼容。R33 新 `vaultRef` 格式 `DSH_ENV_<SCOPE>_<KEY>_<HASH8>` 仅含大写字母、数字与下划线，符合 POSIX 环境变量名语法，长度受限于 scope/key 校验。
- **Windows `reg.exe` 真实编码探针**：本机系统 ACP/OEMCP 为 UTF-8（65001），但模拟中文系统控制台 `cmd /d /s /c "chcp 936>nul && reg.exe query HKCU\Software\DshEnvProbe"` 输出 GBK 字节；用临时 `REG_SZ = 中文路径 测试` 探针键实测：Node 默认 UTF-8 解码出现替换字符，而 `decodeRegistryOutput` 解码后包含完整中文值、无 U+FFFD、可被 `parseRegQuery` 行正则匹配；探针键已删除。这说明修复覆盖简体中文 Windows 的 CP936 宿主进程场景，同时保持 65001 系统直通。
- **分层经验落地**：延续 core 纯函数 / system I/O / runtime 服务 / tools 薄边界 / client 展示分层；新增纯函数 `parseContentLength`、`parseContentRange`、`decodeRegistryOutput` 与常量 `MAX_EXPANDED_CHARS`、`MAX_VERSION_CHARS`，使常量与字节解码可在任一宿主单测；`download.ts` 继续依赖注入 `run`/`remove`/`diskFree` 进行边界测试；`env-vault` 对旧 refId 的后向兼容遵循“存储中的 refId 是权威地址，算法只影响新生成”的演进原则。
- **本轮复核发现并闭环**：① `interpolateValues` 指数复制无输出上限（OOM DoS）；② `.env`/`.dshenv.toml`/lock/版本文件未剥 BOM；③ 项目名无上限；④ 阈值签名同一物理密钥多标签可重复计数；⑤ 下载错误消息泄露 URL query、Content-Length/206 校验与 `.part` 超限、暂存目录可预测；⑥ 版本目录名无长度上限、GVM `=>` 默认行漏解析；⑦ `reg.exe` CP936 输出乱码；⑧ `vaultRef` 字符折叠碰撞导致跨键/跨作用域共享密钥；⑨ `source.url` 仅做正则前缀；均已修复并补 19 个回归用例，无新增宿主依赖/API。

## 16. 解析边界、受管块幂等、归档名与锁文件边界复核（v0.9.87 / R34）

- **复核对象**：本机桌面 profile 的 `dsh-plugin-dev-kb@1.9.0`（KB 同步 `2026-12-13`，上游 commit `bb6cdc3`）与 `dsh-plugin-git-dev-kb@0.14.0`（`verifiedAgainst 0.3.0-rc.2`、`builtAt 2026-12-12T18:13:11.686Z`、30 条）元数据与上一轮一致；DSH 桌面版为 `0.3.0-rc.4`（cordis 4.2.1），npm `@deepseek-ai/dsh` 未出现比 rc.4 更新的 `latest`，无新增宿主 API 破坏性变更。`engines.dsh` 继续只声明下限 `>=0.2.3-alpha.2`、不设上界，`VERIFIED_HOSTS` 保持 0.2.3-alpha.4 / 0.3.0-rc.1 / 0.3.0-rc.2 / 0.3.0-rc.4。
- **宿主能力与工具契约**：继续沿用 core 纯函数 / system I/O / runtime 服务 / tools 薄边界 / client 展示分层；44 个工具的输出仍全部经 `asJson`/`losslessJson` 或 `renderJson`，与宿主 0.3.0-rc.3+ `snapshotJsonValue` 无损 JSON 规则一致。R34 未新增或修改工具 schema、输出字段、能力行、宿主包依赖或持久 JSON schema；`parseBundleChanges`、`MAX_LOCK_BYTES` 与 `url-safety.ts` 均为模块级内部能力，不扩展包索引导出。
- **社区分层与边界模式对照**：成熟插件通常把“输入形状校验、文件大小前置限制、路径/名称规范化、网络前校验”下沉到纯函数或入口边界，避免信任调用方或在失败后才清理半成品。R34 按此模式把控制字符检测集中到 `runtime/src/url-safety.ts` 的 `hasControlCharacters`（供 lockfile/download/sources 共用），把 `parseBundleChanges` 作为 `env_bundle` 执行体校验点，把 `readRuntimeLock` 的普通文件/2 MiB 限制放在 `readFile` 之前；归档发布优先单次 `rename` 原子替换，仅在平台拒绝覆盖时回退删除重试。
- **本轮复核发现并闭环**：① `.env` 引号值跨行被拒或误判行内注释、错误行号不含闭合行语义；② `.dshenv.toml` 静默接受重复表头、丢弃数组空项与空 `glob`；③ 项目删除按短 `ref` 删除快照 blob（实际写入为摘要路径）导致 blob 泄漏；④ POSIX profile 多个完整 managed block 只处理首块，旧值遮蔽/残留，未闭合块边界与空 profile 前导空行；`inspectManagedBlock` 只统计首块；⑤ `env_bundle` 执行体对旁路非法行仅 `String(...)` 强转；⑥ runtime lock `url` 只做字符串存在性/宽松校验，读取前无普通文件与体积限制；⑦ 下载入口未在请求前校验 URL，发布 `.part` 存在“先删旧目标再 rename”中断窗口，Windows 归档名未拦截尾部点/空格、ADS 冒号与保留设备名，归档列表 `trim()` 篡改带空格文件名；⑧ 版本索引接受 `file:`/`ftp:` 等绝对 scheme 且不解析相对行。均已修复并补 17 个回归用例，无新增宿主依赖/API。

## 17. 更新目标丢失 path 选择器与仓库根门面兼容复核（v0.9.88 / R35）

- **复核对象与证据**：本机 DSH 桌面版 `0.3.0-rc.4`（cordis 4.2.1，随包 pnpm `11.28.5`）；社区 KB 元数据与前轮一致（`dsh-plugin-dev-kb@1.9.0`、`dsh-plugin-git-dev-kb@0.14.0`）。本机桌面 profile 在 2026-12-21 更新失败日志与 `.dsh-market/log.ndjson` 显示：旧来源为 pnpm 写回的 `git+https://github.com/xuanyuanchumo/dsh-env-general.git#61be1d2a...&path:/github-package`（0.9.84），`dshmarket@1.88.8` 计算的更新目标丢失 `path:/github-package`，实际安装出 `dsh-env-general-workspace@0.0.0`（无 `dsh.bundle`）；失败后的回滚因 `repoOfTarget` 不识别 `git+https` 且存在子目录而判定自动回滚不可用。
- **宿主插件装配约束**：DSH 0.3.0-rc.4 的 `installPluginReference` 依据已安装包名、版本、`dsh.bundle.patch` 与 `bundlePatchPaths` 组装 bundle；`bundleManifest` 将 `dsh.bundle.patch` 与包目录拼接并读取，不限制 patch 必须在顶层，故根门面可使用 `./github-package/cordis.patch.yml`。安装阶段 DSH 使用随包 pnpm 11.28.5；该版本能解析根包中 `file:github-package/vendor/*` 相对依赖并创建指向包内 vendor 目录的嵌套链接，而全局 pnpm 11.20.0 对 git 根依赖的 `file:` 解析行为不同，验证时必须使用宿主随包 pnpm 或经 `dsh plugin add`。
- **社区分层经验落地**：延续“纯元数据门面 + 单一真实产物”的低耦合边界：`packages/*` 仍是源码与测试唯一来源，`github-package/` 是构建产物，根 `package.json` 只做可安装 bundle 适配，不复制代码；`publish` 面仍唯一公开 `packages/bundle`。门禁以 `check-publish-surface` / `check-dsh-compat` / `sync-version` / `check-doc-numbers` / `build-github-package` 双向约束根门面与子目录产物，避免再次漂移成无 bundle 的工作区根。
- **验证与残余**：Windows 上以 DSH 0.3.0-rc.4 + pnpm 11.28.5 在全新 profile 执行 `e2e-package --git github:xuanyuanchumo/dsh-env-general#<R35提交>` 得 4/4（`dsh-env-client@0.9.88`、六作用域），本地 `github-package/` 入口 4/4；临时旧 profile 由 0.9.84 更新到根门面 0.9.88 成功。该修复对外部 `dshmarket` 的更新目标仍为根入口（不再带 `path:`），后续更新/回滚进入根入口语义；上游 `gitUpdateTarget` 对 `#<sha>&path:` 的丢失问题仍需社区修复，但本仓库根门面已消除其对本插件的破坏面。无新增宿主依赖/API/工具 schema，`engines.dsh` 保持下限-only、不限制上界。本机桌面 profile 已由根入口升级到 0.9.88（仅 `dsh-env-general` 依赖与 lockfile 变化，待重启 DSH 生效）。

## 18. 用户环境变量 PATH 为何“不生效”的宿主源码取证与插件契约边界（v0.9.89 / R36）

- **复核对象与证据**：本机 DSH 桌面版 `0.3.0-rc.4`（cordis 4.2.1）源码提取 `tmp/host-rc4/dsh/node_modules/@deepseek-ai` 与桌面主进程 `tmp/dsh-lib-main.js`；社区 KB 仍为 `dsh-plugin-dev-kb@1.9.0`、`dsh-plugin-git-dev-kb@0.14.0`。
- **模型 Shell 与子进程环境链（事实）**：① `dsh-tool-pwsh`/`dsh-tool-bash` 每次调用把 `ctx.shellEnv.collect(exec)` 作为 `dshEnv` 传给执行器，工具 schema 无任意 `env`；② `dsh-shell-env` 只允许全大写 `DSH_[A-Z0-9_]*` 并拒绝内置保留键，`PATH` 不在命名空间内；③ `dsh-pwsh-local`/`dsh-bash-local` 以 profile-free 参数启动，合并 `scrubbedParentEnv()` + `spec.env` + `spec.dshEnv`；④ `dsh-subprocess` 的 `scrubbedParentEnv()` 每次 spawn 从 `process.env` 复制、丢弃 `DSH_*` 与名称含 `KEY/PASSWORD/SECRET/TOKEN` 的键，但保留普通 `PATH`；⑤ `dsh-app-boot` 启动 `.env` 加载禁止名单含 `PATH`、`HOME`、`NODE_OPTIONS`、`LD_PRELOAD`、`PYTHONPATH` 等；⑥ `dsh-launch-environment` 是不可变启动快照（冷启动层，不用于 spawn PATH 更新）；⑦ 宿主未提供更新 `process.env` 的官方 API，`app.relaunch()` 继承当前进程 `process.env`。
- **结论**：用户写 OS 用户/系统 PATH 后，注册表/广播只影响之后新启动的独立进程；已经运行的 DSH 进程及 profile-free 模型 Shell 每次继承的仍是启动时的旧 `process.env.PATH`，因此表现为“用户环境变量 PATH 无用”。由于 `ctx.shellEnv` 与 `.env` 都明确拒绝 PATH，插件唯一合规且能立即生效的通道，是在 OS PATH 经门禁写入并回读校验成功后，增量更新**自身宿主进程**的 `process.env.PATH`（不调用宿主内部 API、不绕过宿主契约）。
- **社区分层经验落地**：把算法保持为 `packages/system/src/host-env.ts` 纯函数（无 I/O、可单测/性质验证），服务层只负责“校验写入成功后调用”和显式 `hostEnv` 注入，`syncSystemScope` 只做编排与结果透传，客户端只展示结果与边界文案；默认库/测试不触碰真实 `process.env`，只有插件入口 `apply()` 绑定 `process.env`。该分层保持低耦合高内聚，未来宿主若提供官方热更新 API 可仅替换服务层接线。
- **验证与残余**：新增 15 例单测（`packages/system/test/path-live-r36.test.ts`）与 `scripts/e2e-path-live.mjs` 独立子进程 E2E（Windows 6/6）；测试总数 1349 / 107 文件。残余边界：进程内 PATH 同步不回写 OS、插件卸载不回滚（随宿主进程退出消失）；只同步 PATH，其他用户变量仍需新终端/重启或项目/会话作用域显式提供；`ctx.shellEnv` 仍拒绝 PATH；`engines.dsh` 保持下限-only、不限制上界。

## 19. 宿主插件加载失败语义、单实例锁与 PID 复用取证（v0.9.90 / R37）

- **宿主失败语义（事实，桌面版 0.3.0-rc.4）**：插件入口 `apply()` 返回的 Promise 被宿主 await；只要 reject，DSH 宿主就记录 `dsh: fatal load failure` 并以 1 退出，桌面外壳随即显示“DeepSeek Harness 无法使用 / 应用无法启动或已意外停止”。因此插件必须把“产品级可恢复状态”（如另一个 DSH 窗口正在占用共享数据目录）与“真正的加载/数据损坏”分开：前者不得从 `apply()` reject，而应让宿主保持可用并通过工具/面板错误反馈。
- **崩溃复盘**：`crash-2026-12-22T16-00-03-619Z-host.log` 中 `EnvService.init` 调用 `acquireDataDirOwner` 抛出 `E_STATE_LOCKED`（标记 `pid=48948, startedAt=2026-12-22T12:09:31.507Z`，`code:'E_STATE_LOCKED'`）。核查 Windows 进程表发现 pid 48948 在崩溃时为 `ZFGameBrowser.exe`（创建于 14:42:37Z），并非 DSH；旧实现仅用 `process.kill(pid, 0)` 判活，把被复用的 pid 误认为原 DSH 仍持有租约。
- **社区分层与插件最佳实践落地**：单写者租约仍由 `packages/core/src/owner.ts` 负责，新增 OS 进程创建时间探测（Windows PowerShell/CIM、Linux `/proc`、其它 POSIX `ps`）与 5 秒容差比对，探测不可用时保守判活；插件入口 `apply()` 只吞掉 `E_STATE_LOCKED` 并记录告警，不吞其它启动错误；不调用宿主内部 API、不新增宿主依赖；`engines.dsh` 维持下限-only，不因未来宿主版本增加上界。
- **验证与残余**：新增 core 5 例并保留真实子进程锁测试；构建产物对真实崩溃记录的临时目录复现自动接管（`recovered:true`）；真实宿主进程检查确认无需杀掉任何 DSH 进程即可安全清理陈旧标记。残余边界：若另一 DSH 窗口真实存活且 OS 启动时间匹配，本窗口仍保持 fail-closed（工具/面板返回 `E_STATE_LOCKED`，不自动重试获取）；Windows 进程探测依赖系统 PowerShell（缺失/超时/权限不足时保守判活）；PID 复用识别依赖 OS 进程创建时间精度，5 秒容差内理论上存在极窄误判窗口。
