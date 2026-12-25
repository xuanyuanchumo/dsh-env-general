# dsh-env-general 需求分析文档

| 项目     | 内容                                             |
| -------- | ------------------------------------------------ |
| 文档版本 | v1.0                                             |
| 日期     | 2026-12-08                                       |
| 状态     | 待评审                                           |
| 参考实现 | XuanSysEnv（xse）0.84.0，研究见 `docs/research/` |
| 目标读者 | 架构、开发、测试、安全评审                       |

---

## 目录

1. 背景与定位

2. 范围与边界

3. 用户与场景

4. 概念与术语

5. 总体架构

6. 统一数据模型

7. 数学模型

8. 数据结构与算法

9. 功能需求

10. 非功能需求

11. 安全设计

12. 数据存储设计

13. 接口与工具面

14. 状态机与错误处理

15. 测试与验收

16. 路线图

17. 风险与开放问题

    附录 A：与 xse 的功能映射

    附录 B：术语表

---

# 1. 背景与定位

## 1.1 背景

开发者同时维护多套运行时与多套版本管理器。

- Node 用 nvm /fnm/volta

- Java 用 SDKMAN

- Python 用 pyenv

- Go 用 gvm

- Rust 用 rustup

每套管理器有自己的命令、目录与环境变量写法。切换项目时要手工改 PATH 与 HOME 变量。Windows 上更麻烦：SDKMAN 依赖 WSL，pyenv 需要 pyenv-win。

参考项目 xse 已证明三件事可行：

1. 工具可以变成数据（TOML 配置驱动）。

2. 安装结果可以被真实校验（执行版本命令比对输出）。

3. 系统环境可以被安全改动（备份 + 事务 + 回滚）。

xse 没有解决三件事：

1. 作用域只有 User / System 两级。

2. 不复用已有版本管理器，全部自行下载。

3. 平台能力过重（插件、同步、账号），核心体验被稀释。

## 1.2 定位

`dsh-env-general` 是 DSH 生态的**统一环境治理插件**。

它做三件事：

1. **统一纳管**多语言运行时、包管理器、任意自定义工具。

2. **统一治理**六层作用域下的环境变量，包含密钥引用。

3. **统一编排**外部版本管理器与官方 / 镜像源，完成拉取、下载、安装、切换、更新、删除。

它不做三件事：

1. 不做账号体系与云端同步（首版）。

2. 不重复实现密钥加密存储（交给 `@yyfather/dsh-token-vault`）。

3. 不重写 nvm /sdkman/pyenv（只做适配与编排）。

## 1.3 设计目标

| 目标   | 可度量标准                               |
| ------ | ---------------------------------------- |
| 一致   | 同一份配置在任意机器解析出相同的有效环境 |
| 可解释 | 每个变量能追溯到来源层与来源规则         |
| 可回退 | 任意变更可在一次操作内恢复到变更前       |
| 可扩展 | 新增运行时、镜像源、作用域不改核心引擎   |
| 可维护 | 单文件 ≤ 800 行，表 ≤ 20，命令 ≤ 150     |
| 安全   | 密钥不落库、不进日志、不传给模型         |

---

# 2. 范围与边界

## 2.1 范围内

- 运行时与包管理器：java、maven、node、npm、pnpm、python、go、rust、自定义。

- 版本管理器适配：nvm、fnm、volta、sdkman、pyenv、pyenv-win、gvm、rustup、native、custom。

- 版本源：官网页面、JSON API、GitHub Releases、静态清单、镜像站。

- 环境变量：增、删、改、查、批量导入导出、生效、回滚。

- 六层作用域：sys、user、dshGlobal、profile、session、project。

- 密钥引用：对接 `@yyfather/dsh-token-vault`。

- 审计：变更记录、快照、差异、回滚。

- 体检：PATH 冲突、版本不一致、悬空路径。

## 2.2 范围外

| 项                                     | 原因                     |
| -------------------------------------- | ------------------------ |
| 账号、登录、云同步                     | 与核心价值无关，首版不做 |
| 主题、社区、评分                       | 同上                     |
| 通用包安装（npm install /pip install） | 属于包管理器职责，不越界 |
| 系统级服务与驱动管理                   | 风险高，收益低           |
| 远程主机环境管理                       | 二期评估                 |

## 2.3 关键约束

1. DSH 插件形态：Host（Node/TS）+ Client（注入式 UI）。

2. 系统级写入需要管理员 /root 权限，必须显式确认。

3. 现有版本管理器的目录布局不可假设，必须探测。

4. 插件默认无系统权限，失败要能降级。

---

# 3. 用户与场景

## 3.1 角色

| 角色          | 诉求                          | 关键操作                 |
| ------------- | ----------------------------- | ------------------------ |
| 多语言开发者  | 项目间快速切换，不污染系统    | 切换版本、项目级生效     |
| 平台 / DevOps | 一套配置复现到多台机器        | 导出配置、批量应用、审计 |
| 团队负责人    | 统一团队环境，减少 "我这能跑" | 共享配置包、锁定版本     |
| 安全评审      | 密钥不外泄，变更可追溯        | 查看审计、验证脱敏       |

## 3.2 核心用户故事

1. 作为开发者，我进入含 `.dshenv.toml` 的目录后自动使用项目指定的 JDK 17，不修改系统默认。

2. 作为开发者，我把 `JAVA_HOME` 从 17 切到 21，失败时自动回到 17。

3. 作为 DevOps，我把一套环境导出为配置包，在另一台机器一键应用。

4. 作为团队负责人，我锁定 Node 20 LTS，成员无法误切到 nightly。

5. 作为安全评审，我确认 `NPM_TOKEN` 在数据库与日志中均无明文。

6. 作为开发者，我看到 PATH 里有 3 个 Python 路径，工具告诉我哪个生效、哪个冲突。

## 3.3 典型流程

```
新增运行时 → 选择版本源 → 拉取版本列表 → 安装 → 切换（写 HOME + PATH）
→ 校验 → 失败回滚 → 记录审计
```

---

# 4. 概念与术语

| 术语                      | 定义                                             |
| ------------------------- | ------------------------------------------------ |
| 运行时（Runtime）         | 可被安装、切换版本的工具，例如 JDK、Node、Python |
| 适配器（Adapter）         | 对接某个版本管理器的实现，例如 nvm、sdkman       |
| 版本源（Source）          | 提供版本列表与下载地址的站点或接口               |
| 镜像（Mirror）            | 版本源的加速副本，按优先级与质量评分选择         |
| 作用域（Scope）           | 环境变量的归属层级，共六层                       |
| 层（Layer）               | 作用域的一个实例，例如某个 profile、某个项目     |
| 有效环境（Effective Env） | 六层合并后的最终键值集合                         |
| 变量条目（Entry）         | 一条变量定义：键、值、类型、策略、是否密钥       |
| 变更集（ChangeSet）       | 一次操作涉及的全部写入，作为事务单元             |
| 快照（Snapshot）          | 某时刻某层或全局的变量集合                       |
| 账本（Ledger）            | 由本插件写入 PATH 的受管条目记录                 |
| 期望版本                  | 用户或配置声明的版本                             |
| 实际版本                  | 执行版本命令后解析出的版本                       |

---

# 5. 总体架构

## 5.1 分层

```
┌──────────────────────────────────────────────────┐
│ 表现层  Client UI（总览/变量/运行时/快照/密钥/体检） │
├──────────────────────────────────────────────────┤
│ 接口层  Host 工具注册：env_* / runtime_* / source_* │
├──────────────────────────────────────────────────┤
│ 服务层  作用域服务 运行时服务 源服务 密钥桥 事务服务 │
├──────────────────────────────────────────────────┤
│ 引擎层  合并引擎 冲突引擎 版本解析 事务引擎 账本引擎 │
├──────────────────────────────────────────────────┤
│ 适配层  nvm sdkman pyenv gvm rustup native custom  │
│         系统环境适配：注册表 / shell rc / launchd     │
├──────────────────────────────────────────────────┤
│ 存储层  SQLite（元数据）+ 文件（快照/日志/缓存）      │
└──────────────────────────────────────────────────┘
```

## 5.2 模块清单

| 模块            | 职责                             | 禁止依赖           |
| --------------- | -------------------------------- | ------------------ |
| `core/scope`    | 作用域树、可见性、合并           | 适配层             |
| `core/env`      | 变量 CRUD、PATH 账本、校验       | UI                 |
| `core/runtime`  | 运行时与版本模型、版本选择       | 具体适配器         |
| `core/adapters` | 各版本管理器实现                 | UI、存储实现       |
| `core/source`   | 版本源、镜像、评分、下载         | 具体运行时         |
| `core/vault`    | 密钥引用桥接                     | 加密实现细节       |
| `core/audit`    | 变更集、快照、差异、回滚         | UI                 |
| `host`          | DSH 工具注册、生命周期、权限声明 | 具体存储           |
| `client`        | 面板与交互                       | 文件系统、系统命令 |

## 5.3 数据流

```
Client 发起操作
  → Host 工具参数校验（schema）
  → 服务层组装 ChangeSet
  → 引擎层计算有效值与差异
  → 适配层生成系统写入指令
  → 事务引擎：备份 → 写入 → 校验 → 提交 / 回滚
  → 审计落库
  → 返回 diff 与结果
```

---

# 6. 统一数据模型

> 类型用 TypeScript 表达，便于 Host 与 Client 共用。存储层字段可映射为 SQLite 列。

## 6.1 作用域

```
type ScopeKind =
  | 'sys'        // 操作系统全局
  | 'user'       // 当前系统用户
  | 'dshGlobal'  // DSH 安装实例
  | 'profile'    // DSH Profile
  | 'session'    // 会话，不持久化
  | 'project'    // 项目目录

interface Scope {
  id: string                // 稳定标识：`${kind}:${ownerId}`
  kind: ScopeKind
  ownerId?: string          // profileId / projectPath / sessionId
  parentId?: string         // 构成作用域树
  createdAt: number
  updatedAt: number
  version: number           // 乐观并发版本号
  readonly?: boolean        // sys / user 原生变量只读
}
```

## 6.2 变量条目

```
type ValueKind = 'string' | 'path' | 'number' | 'boolean' | 'vault'

type MergeStrategy = 'override' | 'prepend' | 'append' | 'mask'

interface Entry {
  id: string
  scopeId: string
  key: string                 // 变量名，遵循 NAME_PATTERN
  kind: ValueKind
  strategy: MergeStrategy
  secret: boolean             // UI 掩码、日志脱敏
  description?: string
  value: EnvValue
  source: 'user' | 'runtime' | 'template' | 'import' | 'vault'
  runtimeId?: string          // 由哪个运行时写入
  updatedAt: number
  updatedBy: string
}

type EnvValue =
  | { kind: 'string' | 'path' | 'number' | 'boolean'; value: string }
  | { kind: 'vault'; refId: string; provider: string }   // 仅存引用
```

## 6.3 运行时与版本

```
type RuntimeKind =
  | 'language' | 'package_manager' | 'build_tool' | 'database' | 'utility'

type ManagerKind =
  | 'nvm' | 'fnm' | 'volta' | 'sdkman' | 'pyenv' | 'pyenv-win'
  | 'gvm' | 'rustup' | 'native' | 'custom'

interface Runtime {
  id: string
  name: string                // java
  displayName: string         // Java JDK
  kind: RuntimeKind
  manager: ManagerKind
  homeVar?: string            // JAVA_HOME
  pathDirs: string[]          // ['bin']
  versionCommand?: { exe: string; args: string[]; regex: string }
  sources: SourceRef[]
  defaultScopeId?: string
  enabled: boolean
  lockedVersion?: string
  metadata?: Record<string, string>
}

interface RuntimeVersion {
  runtimeId: string
  version: string             // 规范化后的版本号
  raw: string                 // 原始字符串
  channel: 'stable' | 'lts' | 'rc' | 'beta' | 'nightly'
  expected: string            // 声明版本
  real?: string               // 实测版本
  status: 'available' | 'installing' | 'installed' | 'failed' | 'mismatch' | 'corrupted'
  installPath?: string
  checksum?: string
  releaseDate?: string
  sizeBytes?: number
  active: boolean
  locked: boolean
}
```

运行配置覆盖（v0.9.64）：内置运行时族在主配置 `RuntimeSpec` 之上可持久化三类用户覆盖与一类附加扫描根：

```ts
interface RuntimeOverrides {
  rootOverrides?: Record<string, string>       // 仅 native 适配器生效的主安装根
  envKeyOverrides?: Record<string, string>     // Home 环境变量名，如 node: "NODE_HOME"
  adapterOverrides?: Record<string, AdapterKind> // auto | native | nvm | fnm | volta | sdkman | pyenv | pyenv-win | gvm | rustup
  extraRoots?: Record<string, string[]>        // 只读附加扫描根，每族最多 8 个
}
```

覆盖只作用于内置族（自定义族通过 `runtime_add` 编辑）；`RuntimeView` 同时返回生效值与默认值（`root`/`defaultRoot`、`envKey`/`defaultEnvKey`、`adapter`/`defaultAdapter`/`adapterSetting`、对应 `*Override` 与 `extraRoots`）。外部管理器持有主根时拒绝显式写入主根，只允许添加只读扫描根或切到 `native` 后自定义根；`envKey` 须匹配变量名语法、禁止 `PATH` 且不得与其他运行时的 home/辅助变量冲突；保存 `NODE_HOME` 等新变量名后需要重新执行一次 `runtime_use` 才会按新变量名写入 PATH 与环境，旧变量不会自动删除。失败或拒绝的补丁在写盘前校验，不产生半写状态。

双根语义与位置反馈（v0.9.65）：外部适配器接管安装时，生效安装根是外部管理器根（`root`/`adapterRoot`），而外部安装失败回退或内置下载会写入内置安装/回退根（`nativeRoot`）。`RuntimeView` 与 `runtime_versions` 明确返回 `nativeRoot`、`adapterRoot`（仅非 native）和 `nativeInstalled`（内置根中已安装版本，倒序），不得把回退副本误报为外部管理器根版本。界面必须在运行时卡片、总览、安装弹窗、版本弹窗与安装根弹窗同时展示两个根及版本归属；安装根弹窗增删只读扫描根后保持打开且保留未保存编辑，避免用户配置丢失。界面评审还要求：总览指标卡可跳转到对应页面，后台任务在总览可直接取消/重试；运行时工具栏筛选与操作分区；快照支持按作用域筛选；诊断支持关键词与严重级别筛选；审计记录展示变更键摘要；新增自定义运行时的适配器使用合法枚举下拉并按分组呈现说明。

全界面健壮性与审计闭环（v0.9.66）：诊断页严重级别筛选必须与核心/宿主实际值（`error`/`warning`）一致；审计操作筛选必须走服务端 `env_journal(op)` 查询，分页加载、JSON/CSV 全量导出均遵循当前筛选，CSV 单元格需防电子表格公式注入（`= + - @` 等前缀加 `'` 并按 RFC-4180 转义）。前景弹窗需具备键盘焦点陷阱、仅顶层响应 Escape、保留表单 `autoFocus`，忙碌操作期间禁止通过 Escape/遮罩/关闭按钮中断；顶栏标签页支持方向键/Home/End 与 roving tabindex；筛选输入支持 Esc 与显式清空并在切换作用域时重置；异步请求（总览分页/生效值、系统环境读取与揭示、审计加载、导出）需可取消或带序号保护，避免过期响应覆盖与未处理拒绝；生效值视图仅允许编辑有未掩码 owned 原始条目的键，防止以空值覆盖掩码/引用变量；运行时写入影响环境后面板总览与系统环境需及时刷新。宿主兼容性继续保持不限制上界，由挂载时能力探测兜底。

全界面组件与子系统评审收口（v0.9.68）：写工具完成后的读缓存失效必须先于订阅者唤醒，保证订阅者同步发起的刷新请求不会携带写前 ETag 而收到陈旧 304；项目绑定/项目激活、运行时探测、.env 导入等异步动作必须在渲染前同步防重入，并在忙碌时锁定输入；文件导入重选同一文件必须重新读取，来源弹窗关闭/切换时须取消在途请求且错误态不得同时显示加载中；诊断页筛选须可一键清空且无诊断项时禁用「一键修复」；审计页作用域切换与导出格式须暴露 `aria-pressed`，审计加载中禁用下载；运行时页显示计数须计入已隐藏卡片并展示探测忙碌态；运行时/项目等弹窗完成后统一走 `planDone`，同步刷新总览、OS 快照与已揭示明文。

终端环境与 Shell 兼容（v0.9.69）：POSIX 写入 `~/.profile` 受管块时须同步更新已存在的 bash/zsh/fish 启动文件（不新建缺失文件，fish 使用 `set -gx` 方言并保留 PATH `$VAR` 展开）；Windows `shell` 域须可读（Git Bash rc 与 PowerShell 5.1/7 profile 静态解析，pwsh 7 覆盖 5.1，只读），`capabilities().reads` 与 `env_os` 默认域同步包含 `shell`；`sampleShell` 显式开启时支持 Windows PowerShell 最小环境采样，默认 `clean` 不读 profile；宿主模型 shell 与 PTY 为 profile-free 启动且子进程会清洗 `DSH_*`，写入仅对新终端或重启后的宿主生效，不承诺热更新当前宿主进程。

全界面组件与子系统一致性评审（v0.9.67）：生效变量计数必须以服务端总数（`effectiveCount`）为准，超过单次 2000 条上限时支持继续分页加载并在总览/变量页显示“已加载/总数”，owned 列表达到载入上限时需提示未载入数量；快照页与总览快照计数必须按当前作用域从全部快照中筛选，不得由服务端按 scope 预过滤导致“全部作用域”失去意义。切换作用域时需清空旧作用域数据与旧错误并重置滚动位置；写操作完成或手动刷新后必须清除已揭示的明文并收集新错误，防止展示过期密钥。掩码密钥必须支持编辑轮换（不回显旧值、要求输入新值，允许 mask 策略），PATH 变量改名离开 PATH 时追加/前置策略自动回落为 replace。只读作用域的 PATH 面板必须禁用“设为当前”并说明原因，运行时命中全被遮蔽时显示状态；弹窗内的筛选输入按 Esc 清空时不得顺带关闭宿主弹窗（Modal 需尊重 `defaultPrevented`），错误 Toast 使用 `alert` 语义。运行时选择弹窗需防重入并提供搜索 Esc/全选/清空；运行时导入弹窗改为挂载时与显式 Enter/按钮触发扫描，不得每次按键请求，应用成功后通知刷新；锁文件写入/应用成功后同样刷新；版本源导入期间锁定所有写操作；安装进行中禁止删除其他版本；系统环境/运行时筛选后滚动复位；总览后台任务列表可展开全部/收起。宿主兼容性继续保持不限制上界，由挂载时能力探测兜底。

## 6.4 版本源与镜像

```
type SourceKind = 'official' | 'custom' | 'mirror'
type SourceFormat =
  | 'node' | 'go' | 'npm' | 'maven' | 'gradle' | 'adoptium' | 'python'
  | 'json' | 'text' | 'github' | 'html'

interface SourceSpec {
  id: string
  kind: SourceKind
  url: string
  format: SourceFormat
  priority: number                 // 越大越优先；默认 0
  checksumPolicy?: 'inherit' | 'off' | 'warn' | 'require'
  signature?: {                    // v0.9.10 可选，默认关闭
    algorithm: 'ed25519-sha256'
    publicKey: string              // PEM SPKI 或 base64 raw 32 字节
    url: string                    // {url} 替换为归档完整 URL
  }
}
```

`format` 决定解析器：`node`/`go`/`adoptium`/`python`/`maven`/`gradle`/`npm` 解析官方 API 或元数据（`python` 读取 astral python-build-standalone 单个 release 对象或 release 数组，按当前 OS/arch 选择 `install_only.tar.gz` 并要求 SHA-256 digest）；`github` 解析 GitHub Releases 数组并按当前 OS/arch 选择资产；`html` 从官网页面的归档链接提取版本；`json` 是通用 `[{version,url,sha256?,size?}]`；`text` 是每行 `version url [sha256]`。

interface Mirror {
id: string
sourceId: string
name: string
baseUrl: string
priority: number
enabled: boolean
region?: string
auth?: 'none' | 'basic' | 'token'
stats?: { latencyMs: number; speedBps: number; successRate: number; updatedAt: number }
}

```

## 6.5 适配器

```

interface RuntimeAdapter {
kind: ManagerKind
detect(): Promise<{ available: boolean; root?: string; version?: string }>
listInstalled(runtimeId: string): Promise<RuntimeVersion[]>
listRemote(runtimeId: string, source: SourceSpec): Promise<RuntimeVersion[]>
install(runtimeId: string, version: string, source: SourceSpec): Promise<InstallResult>
uninstall(runtimeId: string, version: string): Promise<void>
activate(runtimeId: string, version: string, scope: Scope): Promise<EnvPatch>
homePath(runtimeId: string, version: string): Promise<string>
detectInstalledVersion(path: string): Promise<string | undefined>
}

```

`EnvPatch` 是适配器对环境的唯一输出形式，禁止直接改系统环境。

```

interface EnvPatch {
set?: Record<string, string> // HOME 变量等
prependPath?: string[]
appendPath?: string[]
unset?: string[]
}

```

## 6.6 变更、快照、审计

```

interface ChangeSet {
id: string
type: 'env.write' | 'runtime.install' | 'runtime.switch' | 'runtime.remove' | 'scope.apply' | 'rollback'
scopeIds: string[]
before: SnapshotRef
after?: SnapshotRef
status: 'pending' | 'applied' | 'verified' | 'committed' | 'rolledback' | 'failed'
operator: 'user' | `tool:${string}`
createdAt: number
diff?: DiffItem[]
error?: { code: string; message: string }
}

interface DiffItem {
key: string
scopeId: string
before?: string
after?: string
action: 'add' | 'update' | 'remove' | 'noop'
}

```

## 6.7 会话

```

interface SessionEnv {
sessionId: string
entries: Entry[] // 仅内存，进程结束即失效
createdAt: number
expiresAt?: number
}

```

---

# 7. 数学模型

## 7.1 作用域偏序

定义作用域集合：

$
L = \{sys,\ user,\ dshGlobal,\ profile,\ session,\ project\}
$

定义优先级序 $\prec$（左侧优先级低于右侧）：

$
sys \prec user \prec dshGlobal \prec profile \prec session \prec project
$

该序为全序，可直接用于折叠。

**上下文**定义为四元组：

$
c = (u,\ p,\ s,\ j)
$

其中 $u$ 为系统用户，$p$ 为 Profile，$s$ 为会话，$j$ 为项目。

**可见层集合**：

$
Vis(c) = \{sys,\ user,\ dshGlobal(u),\ profile(p),\ session(s),\ project(j)\}
$

未激活的层不参与合并。例如无会话时 $session \notin Vis(c)$。

## 7.2 有效值函数

设第 $l$ 层条目映射：

$
E_l : Key \rightharpoonup (Value,\ Strategy,\ Kind)
$

定义为部分函数：键可以不存在。

对单个键 $k$，按可见层升序折叠：

$
V(k,c) = \left( \bigcirc_{l \in Vis(c)} \ \mathbf{merge} \right)(k)
$

其中 $\bigcirc$ 表示按序右折叠，$\mathbf{merge}$ 定义为：

$
\mathbf{merge}(low,\ high) =
\begin{cases}
\bot & high.strategy = mask \\
high.value & high.strategy = override \\
high.value \,\|\, sep \,\|\, low.value & high.strategy = prepend \\
low.value \,\|\, sep \,\|\, high.value & high.strategy = append \\
low & high \text{ 不含 } k
\end{cases}
$

$\bot$ 表示键被屏蔽，结果中不存在。

**性质 1（确定性）**：固定 $Vis(c)$ 与各层内容，$V(k,c)$ 唯一。

**性质 2（幂等重算）**：重复调用 $V$ 不改变结果。

**性质 3（顺序敏感）**：$\mathbf{merge}$ 不满足交换律。

$
\mathbf{merge}(a,b) \neq \mathbf{merge}(b,a)
$

**性质 4（有界结合性）**：对路径类键，仅当所有层策略相同时，连续 $\mathbf{merge}$ 满足结合律，结果等价于按序拼接。

设计结论：**不做任意层两两归并，只做固定顺序折叠**。这样避免策略混用时结果依赖归并树形状。

## 7.3 PATH 语义

PATH 是序列而非集合。定义为：

$
P = [p_1, p_2, \dots, p_n]
$

层 $l$ 的路径贡献为 $P_l$（保持声明顺序）。

合并结果为拼接：

$
P_{final} = concat(P_{project}, P_{session}, P_{profile}, P_{dshGlobal}, P_{user}, P_{sys})
$

再经规范化：

$
norm(P) = dedup_{first}(map(canonicalize, P))
$

`dedup_first` 保留首次出现位置。这保证高优先级路径在前。

**性质 5（前缀单调性）**：若层 $l_2$ 优先于 $l_1$，则 $l_2$ 的路径在 $P_{final}$ 中的下标小于 $l_1$ 的对应路径。

**性质 6（可逆）**：存在账本 $L$（受管条目集合），使得

$
rem(P_{final}, L) = P_{user\text{-}original}
$

即撤销所有受管条目后，恢复到用户原始 PATH。

### 7.3.1 受管段的变量引用写法

受管段不得把安装目录的绝对路径直接内联进 PATH。写入顺序固定为：

1. 先写 home 变量：内置族默认 `NODE_HOME` / `NPM_HOME` / `PNPM_HOME` / `PYTHON_HOME` / `JAVA_HOME` / `MAVEN_HOME` / `GRADLE_HOME` / `GO_HOME` / `RUST_HOME`（可用 `envKey` 覆盖，留空恢复默认），值为安装目录（如 `D:\JetBrains\nodejs\22.22.1`）；
2. 再把引用拼进 PATH：Windows `%NODE_HOME%\bin`，POSIX `$NODE_HOME/bin`；
3. 需要时由 `{home}` 与 `binSubdir` 推导可执行目录，而不是另存绝对路径。

历史版本曾使用 `DSH_<RUNTIME>_HOME` 命名；v0.9.80 起内置族统一为工具名约定，旧版受管段按下方「幂等与迁移」规则在下一次写入时清理。

约束：

- **引用可自定义**：`pathTemplate` 支持 `{env}`、`{home}`、`{bin}` 三个 token，`pathSegments` 额外支持 `{env:NAME}` 引用其他变量；模板渲染结果展开后必须等于目标目录，否则回退字面路径并给出「模板不一致」告警，不静默写错。
- **一个运行时可以有多段**：Rust 需要 toolchain `bin` 与 `CARGO_HOME/bin` 两段（前者运行 rustc/cargo，后者暴露 rustup 代理和 cargo 子命令）；Windows Python 需要解释器根目录与 `Scripts` 两段。`pathSegments` 的第一段是主入口，写后校验要求它位于 PATH 首位；后续段在变量可解析且目录存在时前置，否则跳过并告警。同一运行时的附属段在探测中标记为 companion，不参与「同一运行时多个目录」的遮蔽/冲突判定。
- **幂等与迁移**：受管段识别同时覆盖「字面 home」「可执行目录」「引用形式」三类，重复切换只保留一个引用段，旧版字面段在下次写入时被清理。
- **平台编码**：Windows PATH 含 `%` 时必须按 `REG_EXPAND_SZ` 写入，读回按展开值比较，避免把 `%VAR%` 当普通字符串。
- **路径配置不硬编码**：home/root、可执行子目录、版本参数、超时与探测预算均为配置或插件参数，不写死在代码里。

版本号识别统一用隐藏窗口执行工具支持的版本参数（`-V` / `--version` / `-version`，由 `versionArgs` 配置，`probeHidden` 默认开启，stdout 与 stderr 一起解析），避免弹窗干扰；运行环境族支持完整增删查改：注册（`runtime_add`，同 id 重复注册即更新）、注销（`runtime_unregister`，有已安装版本时需显式 `force`）、选择/切换、安装/移除、锁定与列表查询。

## 7.4 冲突模型

定义诊断集合：

$
\mathcal{C} = C_{shadow} \cup C_{ver} \cup C_{miss} \cup C_{amb} \cup C_{dup}
$

| 类型       | 定义                                         | 例子                                         |
| ---------- | -------------------------------------------- | -------------------------------------------- |
| $C_{shadow}$ | 同一键在多个可见层有不同值，且未被更高 mask 遮蔽 | user 与 project 都定义 `HTTP_PROXY`          |
| $C_{ver}$  | 实际版本 ≠ 期望版本                          | 声明 20，实测 18                             |
| $C_{miss}$ | 账本或变量指向的路径不存在                   | 卸载后残留                                   |
| $C_{amb}$  | 同一作用域内同键仅大小写不同                 | Windows 同时存在 `Path` 与 `PATH`            |
| $C_{dup}$  | 参与合成 PATH 的段重复                       | 两个 `python` 目录                           |

跨层判定：

$
shadow(k) = \left| \{ l \in Vis(c) \mid k \in dom(E_l) \land strategy_l \neq mask \land l > lastMask(k) \} \right| > 1
$

`shadow(k)` 为真时，系统不静默取最高层，而是标记 "存在覆盖"，并在 UI 显示全部来源。PATH 是合成语义：prepend/append 的层视为合成（`composed`），只有更高层 `replace` 会丢弃低层；被丢弃层的重复段不产生 `C_dup`。`C_amb` 只针对同一作用域的大小写重复，不再与跨层覆盖混用。

## 7.5 版本序与选择

版本解析函数：

$
parse : String \to \mathcal{V}
$

$\mathcal{V}$ 为 SemVer 兼容结构 $(major, minor, patch, pre, build)$。非标准版本（`1.8.0_391`、`go1.22.0`）由运行时正则预处理为三元组。

版本偏序：

$
v_1 < v_2 \iff (major, minor, patch) \text{ 字典序更小，且同主版本时预发布版更低}
$

选择函数：

$
select(S, r, ch) = \max \{ v \in S \mid sat(v, r) \land channel(v) \in ch \}
$

其中 $S$ 为可用版本集，$r$ 为版本范围（`18.x`、`>=16 <20`、`lts/*`），$ch$ 为允许通道集合。

若无解，返回 `NoMatchingVersion`，不降级到任意版本。

## 7.6 镜像评分

评分实现为「健康感知的常量分 + 明确优先级 + 默认镜像偏好 + 延迟加成」（`runtime/service.ts` 的 `sourceScore`，细节见设计 01 §24 与接口契约 §866）：

$
q(m) = q_{health}(m) + 10 \cdot clamp(priority_m, 0, 100) + 10 \cdot \mathbb{1}[m = m_{default}] + \Delta_{lat}(m)
$

- 健康分 $q_{health}$：未探测 70；`ok` 且新鲜为 $20 + 80 \cdot \hat{c}(m)$（$\hat{c}$ 为可用度置信度，初值 0.5，$\hat{c}_{new} = 0.7 \cdot \hat{c}_{old} + 0.3 \cdot \mathbb{1}[ok]$，保留 3 位小数）；陈旧（stale）55；失败 20；
- 默认镜像偏好：`kind` 与 `defaultMirror`（`official` / `custom`）一致时加 10 分，用于官方源与自定义源同分时破平；
- 延迟加成：$\Delta_{lat}(m) = \frac{1}{10} \cdot round(50 \cdot clamp((2000 - \hat{t}(m)) / 1900, 0, 1)) \in [0, 5]$ 分，仅当健康记录 `ok`、未陈旧且 `latencyMs` 存在时计入；$\hat{t}$ 为显式 `source_test` 探测成功路径的索引往返耗时指数滑动平均 $\hat{t}_{new} = 0.7 \cdot \hat{t}_{old} + 0.3 \cdot t_{sample}$（整数毫秒，最小 1 ms）；
- 优先级每个单位 10 分且截断到 $[0, 100]$：在健康状态相同的源之间每高一级 +10 分，大于延迟加成上限 5 分，运维可用它改写同健康级别的排序。

选择与故障转移：

$
m^* = \arg\max_{m \in M_{enabled}} q(m)
$

故障转移按 $q$ 降序尝试，第 $i$ 次失败后切换到下一个。整条链路成功率（设计参考指标，沿用期望值模型，不参与排序）：

$
R = 1 - \prod_{i=1}^{n} (1 - \hat{r}_i)
$

## 7.7 事务模型

变更集状态机：

```

pending → applied → verified → committed
│ │ │
└─────────┴──────────┴──→ rolledback / failed

```

不变量：

- **I1 原子可见**：外部观察者只能看到 `committed` 前的完整状态或 `rolledback` 后的原始状态。

- **I2 可补偿**：任何 `applied` 状态都有对应补偿操作。

- **I3 幂等**：重复执行同一 `ChangeSet` 的补偿，结果一致。

- **I4 可审计**：每个状态迁移写一条审计记录。

- **I5 有序**：同一作用域的变更串行执行（按 `scope.version` 做 CAS）。

## 7.8 复杂度

| 操作        | 复杂度         | 说明                |
| ----------- | -------------- | ------------------- |
| 单键合并    | $O(D)$         | $D$ 为可见层数，≤ 6 |
| 全量合并    | $O(K \cdot D)$ | $K$ 为键数          |
| PATH 归一化 | $O(P)$         | $P$ 为路径条目数    |
| 快照 diff   | $O(K)$         | 键集合比对          |
| 版本选择    | $O(N \log N)$  | 排序 + 扫描         |
| 镜像选择    | $O(M)$         | 评分比较            |
| 回滚        | $O(            | \Delta              | )$  | 仅处理变更项 |

目标：$K = 2000$、$D = 6$ 时，合并耗时 < 5 ms。

---

# 8. 数据结构与算法

## 8.1 作用域树

```

sys
└── user
└── dshGlobal(u)
└── profile(p)
└── project(j) ← session 作为旁路层插入在 profile 与 project 之间

```

实现：以 `id` 为键的邻接表 + 到根的路径缓存。合并只沿当前路径取值，不遍历全树。

## 8.2 合并算法

```

function resolveEnv(ctx):
layers = orderedVisibleLayers(ctx) # [sys, user, dshGlobal, profile, session, project]
acc = Map()
for layer in layers:
for (key, entry) in layer.entries:
acc[key] = mergeEntry(acc.get(key), entry)
return acc

function mergeEntry(low, high):
if high == null: return low
if low == null:
return high.strategy == 'mask' ? MASKED : high
switch high.strategy:
case 'mask': return MASKED
case 'override': return high
case 'prepend': return concat(high, low) # 仅 path 类型，前置
case 'append': return concat(low, high) # 仅 path 类型，后置

```

约束：`prepend` / `append` 只允许用于 `kind = path` 的条目。标量条目误用这两种策略时返回 `E_STRATEGY_INVALID`，不做静默降级。

`MASKED` 是显式墓碑，保证上层删除语义可以向下传播。

## 8.3 PATH 账本协调

核心思想：不盲目追加，而是 "记录我加了什么，再把现状收敛到我期望的样子"。

```

function reconcilePath(current: string[], desiredManaged: string[], ledger: Ledger): # 1. 移除账本中登记过的旧条目
base = current.filter(p => !ledger.contains(p)) # 2. 规范化
base = dedupFirst(base.map(canonicalize))
managed = dedupFirst(desiredManaged.map(canonicalize)).filter(p => !base.includes(p)) # 3. 前置受管条目
return concat(managed, base)

```

性质：

- 幂等：`reconcile(reconcile(P)) = reconcile(P)`

- 可逆：`removeManaged(reconcile(P)) = base`

- 无重复：结果中同一路径只出现一次

## 8.4 版本列表拉取

```

function listRemote(runtime, source, mirror):
body = fetch(mirror.baseUrl or source.url)
raw = source.format switch:
node | go | adoptium -> json(body) 的官方二进制数组
python -> python-build-standalone release 的 assets[]（按 OS/arch 选 install_only.tar.gz，读取 sha256 digest）
npm -> json(body).versions{}
maven -> XML <version> 节点
gradle -> json(body) 的 final release 数组
github -> json(body) 的 releases[].assets[]（按 OS/arch 选资产）
html -> 页面 <a href> 中的归档链接与版本
json -> json(body) 的 [{version,url,sha256?,size?}]
text -> 每行 version url [sha256]
return raw.map(normalizeVersion).dedupFirst().filter(stableOnly).sortDesc()

```

稳定性过滤：默认只保留 `stable` 与 `lts`；预发布版本需版本号自带 `-rc`/`-beta` 等后缀并显式开启。`github` 的预发布标记若落在干净 semver tag 上会被跳过，避免 `latest` 误选。

## 8.5 安装

```

function install(runtime, version, source):
mirror = pickMirror(source)
url = expand(source.downloadUrlTemplate, version, platform)
part = downloadWithResume(url, dest + '.part')
if source.checksum: verify(part, source.checksum) else warn('未校验')
extract(part, stagingDir)
probe = runVersionCommand(stagingDir)
if probe != version: cleanup(); throw VersionMismatch
atomicMove(stagingDir, installPath)
upsert(RuntimeVersion{ status: 'installed', real: probe })

```

关键点：**先校验再落位**。落位使用原子重命名，避免半安装状态。

## 8.6 切换

```

function switch(runtime, version, scope):
tx = beginChangeSet(['runtime.switch'])
backup = snapshotScopes(tx.scopeIds)
patch = adapter.activate(runtime, version, scope) # 只返回 EnvPatch
applyPatch(scope, patch) # 写变量 + 协调 PATH
real = probeVersion(runtime, version)
if real != version:
rollback(backup)
mark(version, 'mismatch')
throw VersionMismatch
commit(tx)

```

## 8.7 冲突检测

```

function detect(ctx):
env = resolveEnv(ctx)
out = []
for each runtime with active version:
hits = env.PATH.filter(p => isUnder(p, runtime.root))
if hits.length > 1: out.push(C_dup(runtime, hits))
if env[runtime.homeVar] != adapter.homePath(...): out.push(C_ver(...))
for each ledger entry not exists: out.push(C_miss(...))
pathLayers = layers that still contribute after mask/replace resets
for each duplicated segment in pathLayers: out.push(C_dup(segment))
for each scope with key spellings differing only by case: out.push(C_amb(key))
for each key with shadow(key): out.push(C_shadow(key))
return out

```

## 8.8 快照差异

```

function diff(a: Map, b: Map):
keys = union(a.keys, b.keys)
return keys.map(k => ({
key: k,
action: a.has(k) && b.has(k) ? (a[k] == b[k] ? 'noop' : 'update')
: a.has(k) ? 'remove' : 'add',
before: mask(a.get(k)),
after: mask(b.get(k))
})).filter(d => d.action != 'noop')

```

`mask` 对密钥字段返回固定占位符，保证 diff 不泄露明文。

---

# 9. 功能需求

优先级：P0 首版必须，P1 二期，P2 可选。

## 9.1 作用域管理

| ID          | 需求                             | 优先级 | 验收                   |
| ----------- | -------------------------------- | ------ | ---------------------- |
| FR-SCOPE-01 | 支持六层作用域，按固定优先级合并 | P0     | 六层同名键输出确定值   |
| FR-SCOPE-02 | 展示某变量的全部来源层           | P0     | UI 可看到每层值与策略  |
| FR-SCOPE-03 | 支持 mask 屏蔽下层变量           | P0     | 屏蔽后结果不含该键     |
| FR-SCOPE-04 | 会话级不持久化，结束即失效       | P0     | 重启后无残留           |
| FR-SCOPE-05 | 项目层按目录匹配，支持 glob      | P1     | 子目录命中父项目配置   |
| FR-SCOPE-06 | 作用域写入使用乐观锁             | P0     | 并发写冲突返回明确错误 |

## 9.2 变量管理

| ID        | 需求                            | 优先级 | 验收             |
| --------- | ------------------------------- | ------ | ---------------- |
| FR-ENV-01 | 变量增删改查，支持类型与策略    | P0     | CRUD 全覆盖      |
| FR-ENV-02 | 批量导入 `.env`，导出 JSON/YAML | P0     | 往返一致         |
| FR-ENV-03 | 变量名与值校验，防注入          | P0     | 非法名被拒绝     |
| FR-ENV-04 | 敏感变量掩码显示                | P0     | 列表与日志无明文 |
| FR-ENV-05 | 变更前 diff 预览                | P0     | 确认后才写入     |
| FR-ENV-06 | 变更包（Bundle）一键应用        | P1     | 多变量原子生效   |
| FR-ENV-07 | 变量引用另一变量（`${VAR}`）    | P2     | 循环引用被拒绝   |
| FR-ENV-08 | 只读盘点系统环境域（进程/用户/系统/会话/shell），与插件作用域比较漂移 | P1 | 面板可见各域与 `same/differs/os-only/plugin-only`，不改系统 |
| FR-ENV-09 | 选择系统已有值导入当前作用域    | P1     | 生成计划并确认后写入，疑似密钥要求按密钥导入 |

## 9.3 运行时与版本

| ID       | 需求                                              | 优先级 | 验收                 |
| -------- | ------------------------------------------------- | ------ | -------------------- |
| FR-RT-01 | 内置 java/maven/gradle/node/npm/pnpm/python/go/rust 预设 | P0     | 9 类可安装           |
| FR-RT-02 | 自定义运行时：配置源、路径、校验命令              | P0     | 新增无需改代码       |
| FR-RT-03 | 检测并使用 nvm/sdkman/pyenv/gvm/rustup            | P0     | 已装版本被识别复用   |
| FR-RT-04 | 拉取版本列表，区分 stable/LTS/RC                  | P0     | 默认只显示稳定版     |
| FR-RT-05 | 下载、校验、安装                                  | P0     | 哈希不符时拒绝安装   |
| FR-RT-06 | 更新（同主版本内升级）                            | P1     | 保留旧版本可回退     |
| FR-RT-07 | 删除版本，禁止删除激活版本                        | P0     | 删除被阻止并提示     |
| FR-RT-08 | 版本锁定                                          | P1     | 锁定后切换需二次确认 |
| FR-RT-09 | 切换版本并写 HOME + PATH                          | P0     | 新终端生效           |
| FR-RT-10 | 切换后真实版本校验                                | P0     | 不符则回滚           |
| FR-RT-11 | 多包管理器共存（npm/pnpm 同 Node）                | P1     | 互不覆盖             |
| FR-RT-12 | 内置族安装根/安装方式/Home 变量配置与恢复默认     | P0     | 外部主根拒绝写入并给指引；切到 native 可自定义根；Node 可改用 NODE_HOME |
| FR-RT-13 | 内置族只读附加扫描根增删（含外部管理器族，最多 8 个） | P1     | 外部版本可见、可切换、不可通过扫描根安装或删除 |

## 9.4 版本源与镜像

| ID        | 需求                                         | 优先级 | 验收                 |
| --------- | -------------------------------------------- | ------ | -------------------- |
| FR-SRC-01 | 支持官网 HTML / JSON / API / GitHub Releases | P0     | 四类源均可解析       |
| FR-SRC-02 | 自定义镜像，设置优先级                       | P0     | 高优先级先用         |
| FR-SRC-03 | 下载失败自动故障转移                         | P0     | 首个失败后第二个成功 |
| FR-SRC-04 | 断点续传                                     | P1     | 中断恢复不重下       |
| FR-SRC-05 | 镜像测速与评分                               | P2     | 自动选最优           |
| FR-SRC-06 | 校验和必填策略可配置                         | P1     | 缺失时警告或拒绝     |

## 9.5 密钥

| ID        | 需求                     | 优先级 | 验收             |
| --------- | ------------------------ | ------ | ---------------- |
| FR-SEC-01 | 变量可引用 vault 凭证    | P0     | 仅存 refId       |
| FR-SEC-02 | 注入时才取明文           | P0     | 内存短生命周期   |
| FR-SEC-03 | vault 缺失时降级         | P0     | 提示且不写入明文 |
| FR-SEC-04 | 一键把明文变量转入 vault | P1     | 原位置替换为引用 |

## 9.6 审计与回滚

| ID        | 需求                       | 优先级 | 验收                   |
| --------- | -------------------------- | ------ | ---------------------- |
| FR-AUD-01 | 每次变更生成快照与审计记录 | P0     | 可查操作人、时间、diff |
| FR-AUD-02 | 任意历史快照一键回滚       | P0     | 环境恢复一致           |
| FR-AUD-03 | 保留策略可配置             | P1     | 超期自动清理           |
| FR-AUD-04 | 审计导出                   | P1     | JSON/CSV 完整过滤轨迹；面板分页查看，交互上限 2000 行，超过走导出 |
| FR-AUD-05 | 独立 append-only 审计归档  | P1     | 已提交记录按 UTC 月追加到 `audit/YYYY-MM.ndjson`，不受 journal 保留期影响；失败可从 `auditArchiveErrors()` 诊断 |

## 9.7 体检

| ID         | 需求                      | 优先级 | 验收                 |
| ---------- | ------------------------- | ------ | -------------------- |
| FR-DIAG-01 | 检测 PATH 多版本冲突      | P0     | 列出冲突路径与生效项 |
| FR-DIAG-02 | 检测悬空路径              | P0     | 可批量清理           |
| FR-DIAG-03 | 检测期望 / 实际版本不一致 | P0     | 提供修复入口         |
| FR-DIAG-04 | 一键修复（带 diff 预览）  | P1     | 修复后可复检通过     |

## 9.8 DSH 工具面

| ID         | 工具                                                    | 说明       |
| ---------- | ------------------------------------------------------- | ---------- |
| FR-TOOL-01 | `env_list` / `env_get` / `env_set` / `env_delete`       | 变量操作   |
| FR-TOOL-02 | `env_diff` / `env_apply` / `env_rollback`               | 变更与回滚 |
| FR-TOOL-03 | `runtime_list` / `runtime_versions`                     | 运行时查询 |
| FR-TOOL-04 | `runtime_install` / `runtime_update` / `runtime_switch` / `runtime_remove` | 生命周期   |
| FR-TOOL-05 | `source_add` / `source_remove` / `source_test`（镜像用 `source_add` 的 `kind:"mirror"` 与 `priority`） | 源与镜像 |
| FR-TOOL-06 | `diagnose`                                              | 体检       |

## 9.9 界面与本地偏好

| ID       | 需求                                                     | 优先级 | 验收                                               |
| -------- | -------------------------------------------------------- | ------ | -------------------------------------------------- |
| FR-UI-01 | 总览指标卡片与分区可显隐、排序、折叠；支持紧凑模式       | P1     | 布局即时生效，刷新/重启后保持，可一键恢复默认      |
| FR-UI-02 | 运行时页卡片/列表布局、紧凑模式、族显隐与排序、按安装状态筛选、次要操作收纳 | P1 | 筛选与自定义可组合；隐藏项可在自定义面板恢复；偏好仅保存在本机 localStorage，损坏/不可读自动回退默认且不阻塞面板挂载 |

---

# 10. 非功能需求

## 10.1 安全性

| 要求       | 指标                                                  |
| ---------- | ----------------------------------------------------- |
| 密钥零落地 | 数据库、日志、快照中无明文，扫描测试通过              |
| 最小权限   | 默认只写 session/project；user 需确认；sys 需提权     |
| 输入校验   | 变量名匹配 `^[A-Za-z_][A-Za-z0-9_]*$`；值禁止控制字符 |
| 路径校验   | 所有路径 canonicalize 后必须位于允许根内              |
| 注入防护   | 执行外部命令一律参数数组，不经 shell 拼接             |

## 10.2 维护性

| 要求     | 指标                         |
| -------- | ---------------------------- |
| 文件规模 | 单文件 ≤ 800 行              |
| 模块耦合 | 引擎层不依赖适配层与存储实现 |
| 命名     | 统一术语表，禁止同义异名     |
| 错误码   | 全量错误码表，禁止裸字符串   |
| 文档同步 | 变更需同步更新对应文档段落   |

## 10.3 扩展性

| 扩展点       | 方式                                      |
| ------------ | ----------------------------------------- |
| 新运行时     | 注册 `Runtime` + `SourceSpec`，无需改引擎 |
| 新版本管理器 | 实现 `RuntimeAdapter` 并注册              |
| 新源类型     | 新增 parser 策略                          |
| 新作用域     | 在偏序中插入层，合并引擎泛化              |
| 新密钥后端   | 实现 `VaultProvider` 接口                 |

## 10.4 可读性

- 每个数据结构有语义注释。

- 每个算法有输入、输出、复杂度说明。

- UI 每个变量可展开 "来源链"。

- 错误提示包含原因与下一步动作。

## 10.5 健壮性

| 场景           | 行为                                        |
| -------------- | ------------------------------------------- |
| 适配器不可用   | 降级为 native，标记不可用，不阻塞其他运行时 |
| 网络失败       | 重试 + 切换镜像 + 最终明确失败              |
| 写系统环境失败 | 回滚，保留现场日志                          |
| 配置损坏       | 从最近快照恢复，仍失败则只读模式            |
| 进程被杀       | 启动时扫描未完成事务，提示恢复或回滚        |

## 10.6 性能

| 指标                       | 目标              |
| -------------------------- | ----------------- |
| 全量合并（2000 键 / 6 层） | < 5 ms            |
| 变量列表首屏               | < 200 ms          |
| 版本列表（缓存命中）       | < 100 ms          |
| 切换端到端                 | < 3 s（不含下载） |

## 10.7 兼容性

- Windows 10/11：注册表用户级 / 系统级；PowerShell 7 / Windows PowerShell 5.1 与 Git Bash 配置文件只读盘点；PowerShell 可选受控采样；CMD 继承注册表与父进程环境。

- macOS：zsh 为主，兼容 bash；同步已存在的 `.zprofile`/`.zshrc`/`.bash_profile`/`.bashrc`/`.profile` 受管块；launchd 环境差异需说明。

- Linux：bash/zsh/fish 的 `~/.profile` 与已存在 rc 受管块；fish 使用 `set -gx` 方言。

- 版本管理器：nvm ≥ 0.39、sdkman ≥ 5、pyenv ≥ 2、rustup ≥ 1.26。

---

# 11. 安全设计

## 11.1 威胁模型（STRIDE 摘要）

| 威胁     | 场景                  | 对策                           |
| -------- | --------------------- | ------------------------------ |
| 欺骗     | 伪造镜像返回恶意包    | 校验和 + 可选签名 + HTTPS 强制 |
| 篡改     | 本地配置被篡改        | 快照校验 + 审计链              |
| 抵赖     | 变更无记录            | 每次变更写审计，含操作者       |
| 信息泄露 | 密钥进日志 / 快照     | 掩码层 + vault 引用 + 快照脱敏 |
| 拒绝服务 | 超大版本列表 / 死循环 | 分页 + 超时 + 大小上限         |
| 提权     | 低权限进程改系统环境  | 显式提权流程 + 参数校验        |

## 11.2 权限矩阵

| 作用域    | 读取 | 写入         | 需要确认 | 需要提权 |
| --------- | ---- | ------------ | -------- | -------- |
| project   | 允许 | 允许         | 否       | 否       |
| session   | 允许 | 允许         | 否       | 否       |
| profile   | 允许 | 允许         | 首次     | 否       |
| dshGlobal | 允许 | 允许         | 是       | 否       |
| user      | 允许 | 拒绝（默认） | 是       | 否       |
| sys       | 允许 | 拒绝（默认） | 是       | 是       |

Agent 通过工具调用时，默认可写范围仅 `session` 与 `project`。提升范围需要用户在 UI 授予。

## 11.3 密钥生命周期

```

创建：用户在 vault 插件中创建凭证
引用：env 中保存 refId
注入：进程启动前取值，写入子进程环境
销毁：进程结束后清除内存副本
轮换：vault 中轮换，env 引用不变
撤销：vault 删除后，引用标记 dangling，注入失败并告警

```

## 11.4 系统环境写入防护

1. 写前生成快照。

2. 写入采用 "全量重写 + 原子替换"（Windows 注册表用事务性 API，Unix rc 用临时文件 + rename）。

3. 写后回读校验。

4. 校验失败立即补偿。

5. 全过程记录审计。

## 11.5 审计要点

- 记录：谁、何时、哪个作用域、哪些键、前后值（脱敏）、结果。

- 不可篡改：审计表只追加，不更新。

- 可导出：JSON/CSV，供外部审阅。

---

# 12. 数据存储设计

## 12.1 表清单（14 张，控制在 20 以内）

| 表                 | 用途       | 关键列                                                        |
| ------------------ | ---------- | ------------------------------------------------------------- |
| `scopes`           | 作用域实例 | id, kind, owner\_id, parent\_id, version                      |
| `env_entries`      | 变量条目   | scope\_id, key, kind, strategy, secret, value\_json           |
| `runtimes`         | 运行时定义 | id, name, manager, home\_var, path\_dirs                      |
| `runtime_versions` | 版本状态   | runtime\_id, version, expected, real, status, path            |
| `sources`          | 版本源     | id, runtime\_id, kind, list\_url, download\_tpl, parser\_json |
| `mirrors`          | 镜像       | id, source\_id, base\_url, priority, stats\_json              |
| `vault_refs`       | 密钥引用   | id, provider, remote\_id, key                                 |
| `snapshots`        | 快照       | id, scope\_id, created\_at, checksum                          |
| `snapshot_items`   | 快照明细   | snapshot\_id, key, value\_masked, strategy                    |
| `changesets`       | 变更事务   | id, type, status, operator, created\_at                       |
| `changeset_items`  | 变更明细   | changeset\_id, scope\_id, key, before, after                  |
| `ledger`           | PATH 账本  | id, scope\_id, path, runtime\_id, added\_at                   |
| `operations`       | 审计       | id, actor, action, target, result, at                         |
| `settings`         | 设置       | key, value\_json, updated\_at                                 |

## 12.2 存储原则

1. 元数据进 SQLite，正文（快照、日志）进文件。

2. 密钥只存引用，任何表不存明文。

3. 快照使用内容寻址（sha256），相同快照不重复存。

4. 全部时间戳用整数毫秒。

## 12.3 迁移

- 使用编号迁移文件，单向递增。

- 每次迁移必须幂等。

- 启动时校验 schema 版本，不匹配则先备份再迁移。

---

# 13. 接口与工具面

## 13.1 Host 工具约定

- 入参使用 JSON Schema 校验。

- 写操作必须带 `dryRun` 参数，默认 `true`。

- 返回统一结构：

```

{
"ok": true,
"data": {},
"diff": [],
"warnings": [],
"traceId": "..."
}

```

- 追踪语义（v0.9.91）：成功工具结果保持各工具既有 `asJson` 数据 schema，不强制追加顶层 `traceId`；失败/拒绝响应（工具异常、HTTP 错误体、面板 `ApiError`）携带 `traceId`，健康检查、失败审计与诊断日志同样携带或记录 `traceId`。`traceId` 优先复用宿主 `exec.callId`（满足 `^[A-Za-z0-9._:-]{1,64}$`），否则生成 16 位小写十六进制 id；同一错误从工具包装器到 HTTP 响应保持幂等，不重复记账。诊断摘要/反馈文本仅保留错误码与 trace，不复制原始错误文本或变量值。

- 诊断与审计边界（v0.9.92）：诊断日志、失败审计、运行时 `logTail` 与持久化告警中的敏感值一律脱敏（覆盖复合密钥名、JSON 引号键、短 Bearer 与 URL 内嵌凭据，保留键名、不误伤普通单词）；失败审计月度文件仅保留最新 12 份；运行时服务卸载后拒绝写入并中断自有后台任务。

- 模块边界与规模治理（v0.9.93）：配置、平台/HTTP/视图/路由与工具支撑按领域职责分模块维护，公共导出与工具 schema 保持兼容；源码单文件行数纳入 `pnpm gate`（`size:check`），默认预算 1400 行，既有两个状态编排器基线只减不增；运行时卸载后同步释放读侧缓存，不继续持有可回收对象引用。

- 模块边界二阶段与预算收紧（v0.9.94）：运行时来源索引/来源校验/激活路径/下载错误/归档安全、core 与 system 服务契约、tools 运行时与环境的工具分组、client 应用外壳继续按职责边界拆分；默认单文件预算收紧至 1100 行，`runtime/src/service.ts` 与 `core/src/service.ts` 基线收紧为 4000/2850（只减不增）；拆分保持原导出路径、44 工具名称/顺序/schema、HTTP/UI 契约与缓存释放语义不变。

## 13.2 Client 通道

- 只允许调用已注册工具。

- 不直接读写文件系统。

- 所有破坏性操作需要二次确认。

## 13.3 命令分级

| 级别     | 示例                                | 要求                 |
| -------- | ----------------------------------- | -------------------- |
| 只读     | `env_list`、`diagnose`              | 无确认               |
| 低风险写 | `env_set(project)`                  | diff 预览            |
| 中风险写 | `runtime_install`、`runtime_switch` | 预览 + 进度 + 可取消 |
| 高风险写 | `env_set(sys)`、`runtime_remove`    | 预览 + 提权 + 快照   |

---

# 14. 状态机与错误处理

## 14.1 版本状态

```

available → installing → installed → (mismatch | corrupted)
↑ │
└──────── remove ────────┘

```

- 只有 `installed` 可被激活。

- `mismatch` / `corrupted` 可重新校验或删除。

## 14.2 变更状态

见 7.7 节。任何非终态在启动时可恢复。

## 14.3 错误码

| 码                         | 含义           | 处理建议              |
| -------------------------- | -------------- | --------------------- |
| `E_SCOPE_LOCKED`           | 作用域被占用   | 重试或等待            |
| `E_SCOPE_VERSION_CONFLICT` | 乐观锁冲突     | 重新加载后重试        |
| `E_PERM_DENIED`            | 权限不足       | 提示提权              |
| `E_ADAPTER_MISSING`        | 管理器未安装   | 引导安装或切换 native |
| `E_SOURCE_PARSE`           | 版本源解析失败 | 检查解析规则          |
| `E_CHECKSUM_MISMATCH`      | 校验失败       | 拒绝安装，换镜像      |
| `E_VERSION_MISMATCH`       | 实测版本不符   | 已回滚，提示排查      |
| `E_VAULT_UNAVAILABLE`      | vault 不可用   | 降级，不写明文        |
| `E_PATH_CONFLICT`          | 路径冲突       | 运行体检              |

## 14.4 降级策略

| 依赖缺失      | 降级                         |
| ------------- | ---------------------------- |
| sdkman 未安装 | 使用 native 下载             |
| vault 未安装  | 禁止密钥型变量，保留普通变量 |
| 网络不可用    | 使用缓存版本列表，禁止安装   |
| 无管理员权限  | 仅允许 user 及以下           |

---

# 15. 测试与验收

## 15.1 测试层次

| 层次   | 范围                            | 工具                    |
| ------ | ------------------------------- | ----------------------- |
| 单元   | 合并、版本解析、diff、PATH 协调 | Vitest                  |
| 契约   | 适配器接口一致性                | 适配器测试套件          |
| 集成   | 事务、回滚、快照                | 临时目录 + 模拟系统环境 |
| 端到端 | 安装 → 切换 → 校验 → 回滚       | 沙箱环境                |
| 安全   | 密钥不泄露、注入防护            | 扫描 + 恶意输入用例     |

## 15.2 性质测试（关键）

1. 合并确定性：同一输入多次执行结果相同。

2. 幂等：`apply(apply(x)) = apply(x)`。

3. 可逆：`rollback(apply(x)) = x`。

4. PATH 无重复：任意输入下结果无重复项。

5. 脱敏完备：任何输出不含密钥明文。

## 15.3 验收清单

- [ ] 六层合并通过 20 组用例。

- [ ] 9 类运行时完成安装、切换、校验。

- [ ] 至少 3 个版本管理器适配通过。

- [ ] 切换失败 100% 回滚。

- [ ] 密钥扫描 0 命中。

- [ ] 体检能识别 4 类冲突。

- [ ] 审计可导出并可回放。

---

# 16. 路线图

## 阶段一：MVP（4 周）

- 六层作用域与合并引擎。

- 变量 CRUD、diff、快照、回滚。

- native 适配 + java/node/python 三个预设。

- 体检：PATH 冲突与版本不一致。

- 基础面板：总览、变量、运行时。

## 阶段二：适配与源（4 周）

- 接入 nvm、sdkman、pyenv、gvm、rustup。

- 自定义源（HTML/JSON/API/GitHub）。

- 镜像优先级与故障转移。

- maven、npm、pnpm 预设。

- 密钥引用桥接。

## 阶段三：体验与硬化（4 周）

- 项目级自动匹配。

- 镜像测速评分。

- 更新与版本锁定。

- 安全审计报告、错误码全量覆盖。

- 文档、发布、示例配置包。

---

# 17. 风险与开放问题

| 编号 | 风险                     | 影响       | 对策                         |
| ---- | ------------------------ | ---------- | ---------------------------- |
| K1   | Windows 符号链接需要特权 | 切换失败   | 提供复制 + PATH 切换降级     |
| K2   | 各管理器目录布局差异大   | 适配成本高 | 契约测试 + 探测优先          |
| K3   | shell rc 写法多样        | 写入失败   | 备份 + 校验 + 保守追加受管块 |
| K4   | 系统环境写入需提权       | 体验断裂   | 权限预检 + 引导              |
| K5   | vault 插件接口变动       | 密钥不可用 | 适配层隔离 + 版本探测        |

**开放问题**

1. 会话级变量是否需要注入到 DSH 之外的子进程？需确认 DSH 的进程模型。

2. 是否支持远程主机（SSH）环境治理？建议二期评估。

3. 多包管理器共存时，PATH 顺序由用户指定还是按安装时间？建议用户显式指定。

---

# 附录 A：与 xse 的功能映射

| xse 能力                                            | 本项目对应               | 差异                         |
| --------------------------------------------------- | ------------------------ | ---------------------------- |
| `Tool` 配置驱动                                     | `Runtime` + `SourceSpec` | 增加管理器维度与源类型       |
| `Version.expected/real`                             | 同名                     | 增加 `channel` 与 `Shadowed` |
| `EnvRules(home_var, sub_paths, prepend, extra_env)` | `EnvPatch` + `Entry`     | 策略扩展为四种，作用域分离   |
| 镜像优先级故障转移                                  | 保留 + 质量评分          | 增加测速                     |
| 环境备份与恢复                                      | `Snapshot` + `Changeset` | 增加 diff 与审计链           |
| PATH 冲突检测                                       | `diagnose`               | 增加账本与一键修复           |
| User/System 两级                                    | 六层                     | 核心增强                     |
| 自行下载安装                                        | 适配器优先               | 复用已有版本                 |
| 加密与钥匙串                                        | 交给 vault               | 职责外移                     |
| 插件 / 同步 / 账号                                  | 不做                     | 主动裁剪                     |

# 附录 B：术语表

| 术语     | 英文                  | 说明                     |
| -------- | --------------------- | ------------------------ |
| 有效环境 | Effective Environment | 合并后的最终变量集合     |
| 作用域树 | Scope Tree            | 六层构成的层级结构       |
| 掩码     | Mask                  | 显式屏蔽下层同名变量     |
| 账本     | Ledger                | 记录插件写入 PATH 的条目 |
| 变更集   | ChangeSet             | 一次事务内的全部写入     |
| 快照     | Snapshot              | 某时刻的变量状态         |
| 期望版本 | Expected Version      | 声明版本                 |
| 实际版本 | Real Version          | 命令输出解析版本         |
| 降级     | Degrade               | 依赖缺失时的受限运行     |
```

## 附录 C：v0.9.70 宿主终端管理与注入边界需求增补

- **FR-TERM-01**：系统须只读盘点本机终端 Shell 与启动文件元数据（存在/可读/受管块键数/平台可写性），不得执行待测 Shell、不得返回值；POSIX `.profile` 作为默认写入目标即使缺失也应展示，Windows 启动文件只读。
- **FR-TERM-02**：Shell 采样须默认关闭并保持 opt-in；`sampleShell` 与 `shellSampleMode` 为 volatile 插件设置，可在宿主 Settings 与终端页切换；显式采样仅在开启且存在支持固定命令的 Shell 时运行，返回计数与 PATH 段数而非值。
- **FR-TERM-03**：模型 Shell 受管注入须遵循 DSH 宿主 `ctx.shellEnv` 契约：仅注册固定 `DSH_*` 键（不得使用保留键、不得尝试注入 `PATH`），同步解析缓存快照，支持 9 个内置运行时安装根、优先用户 `envKey` 覆盖、跳过 secret/ref/空值；宿主不可用或注册冲突须降级并报告原因，关闭开关时返回空集合。
- **FR-TERM-04**：插件须向用户/模型明确解释 `PATH` 不可注入的原因与可行路径（OS/POSIX 环境后重启宿主、宿主 Shell 可执行文件设置、`DSH_*` 受管变量），且该说明与工具输出、契约和终端页一致。
- **FR-TERM-05**：新增 `env_terminal` 工具与终端管理页，支持 read/sample/configure；配置写入经宿主 settings 的 `describe/mutate` 并处理 revision 冲突与结构化失败原因；设置缺失、终端服务缺失不得阻断其余 43 个工具。

## 附录 D：v0.9.71 系统环境写入安全需求增补

- **FR-SAFE-01**：所有 OS 环境写入（user/sys）必须在 provider 调用前经过统一门禁；门禁失败不得产生任何部分写入，且错误码、原因码稳定可诊断。
- **FR-SAFE-02**：变量名须满足可移植命名 `[A-Za-z_][A-Za-z0-9_]*`；值不得含控制字符与 NUL，单值不得超过 32 767 字节。
- **FR-SAFE-03**：平台关键变量（Windows `SystemRoot/windir/SystemDrive/ComSpec/PATHEXT/ProgramFiles*` 等，POSIX `HOME/USER/LOGNAME/SHELL/PWD` 等）默认不可修改、不可删除；同值重写放行；可用 `protectCriticalKeys=false` 显式关闭。
- **FR-SAFE-04**：PATH 不得被删除；不得写空 PATH；不得超过 32 767 字节；超过 8 191 字节须产生软告警。
- **FR-SAFE-05**：本次新增的 PATH 段必须是绝对路径；不得含引号、`..`、设备命名空间（`\\?\`/`\\.\`）；Windows 不得含 `%VAR%`；POSIX 不得含命令替换（`$(`、反引号）。
- **FR-SAFE-06**：写前已存在的系统关键目录（`%SystemRoot%\system32`、`/usr/bin` 等）不得在写后消失；不得新增重复段或空段。
- **FR-SAFE-07**：须提供只读安全报告，返回平台、守卫模式、受保护键、限额、各 scope PATH 的段数/字节数/风险级别/发现列表；报告不得返回完整 PATH 或秘密值。
- **FR-SAFE-08**：`env_os` 须支持 `safety` 动作且不触发 domain 读取；系统环境页须展示风险条（级别、保护键数、各 scope 段数与风险），并在宿主不提供守卫时给出稳定降级。

## 附录 E：v0.9.72 安全冗余加固需求增补（R1–R7 收敛）

- **FR-SAFE-09（R1 持久快照）**：每次通过门禁的 OS 写入在调用 provider 前，须把写前值落盘为按 scope 限量（`snapshotKeep`，默认 5，夹取 1–50）的 revision 快照；目录 `0700`、文件 `0600`、独占创建防并发覆盖；键名疑似凭据的值只落 `sha256` 摘要且元数据不改写明文；快照失败只产生告警、不阻断写入。
- **FR-SAFE-10（R2 类型白名单）**：Windows 写入类型由变量名白名单决定（`PATH`、`PSModulePath` 且含 `%NAME%` 才用 `REG_EXPAND_SZ`，其余 `REG_SZ`）；回读须同时校验值与类型；非白名单变量值含 `%` 时门禁给出告警。
- **FR-SAFE-11（R3 跨进程写锁）**：`dataDir` 可用时，同一 scope 的改写须持有 scope 级锁（同进程排队、跨进程 `wx` 锁文件、陈旧持有者回收、超时 `E_STATE_LOCKED`、释放校验 nonce）；持锁后重读 scope 并再次过门禁，回滚基于持锁读到的值；`dataDir` 缺失时降级且报告中可见。
- **FR-SAFE-12（R4 原子提交）**：POSIX 多文件写入须两阶段提交（先全部临时文件，再全部 rename）；任一 rename 或回读校验失败须恢复已提交文件并清理临时文件；恢复失败单独报错；写 profile 前解析真实路径、不替换已有符号链接、拒绝悬空链接。
- **FR-SAFE-13（R6 链接检测）**：PATH 报告默认用 `lstat` 探测链接目录（含 Windows junction）并给出 `linked-directory` 发现；位于系统关键目录之前的链接段同时命中顺序劫持并升为高风险。
- **FR-SAFE-14（R7 顺序劫持与姿态）**：相对、staging、world-writable、linked 段位于首个系统关键目录之前须报告 `hijack-order` 并升为高风险，只报告不自动重排；`env_os safety` 返回 `hardening`（5 层姿态）与 `snapshots`（各 scope 数量/最新 revision），系统环境页展示“纵深 N/5 · 快照 M”。

## 附录 F：v0.9.73 残余边界收敛需求增补（R8–R13）

- **FR-SAFE-15（R8 快照静态加密与完整性）**：新写入的 OS 快照须以 AES-256-GCM 加密 `before` 与 `changes`，AAD 绑定 `scope/platform/revision/createdAt/pid/reason/redacted`；每数据目录使用独立 32 字节密钥文件（`0600`、`wx` 创建 + fsync、并发安全）；密钥缺失且已有 v2 快照时拒绝重铸；损坏密钥须导致写入告警但不阻断已过门禁的写入；快照须经临时文件 + fsync + 独占硬链接原子发布（不支持硬链接回退 `wx`）并清理临时文件；读取、列表与恢复前验签，篡改或跨 revision 挪用一律视为损坏；旧 v1 明文快照保持可读。
- **FR-SAFE-16（R9 快照恢复闭环）**：须提供显式快照恢复（`restoreOsSnapshot`、`env_os action=restore` 与面板二次确认），恢复须重新经过 scope 策略、跨进程锁、门禁与写前快照（`reason=restore:<rev>`），失败按恢复前值回滚；脱敏凭据不可恢复须跳过并告警，受保护变量漂移跳过并告警，快照缺失 PATH 时不得删除 PATH，无差异时不得写入；须提供 values-free 快照列表（`env_os action=snapshots` 与服务 `osSnapshots`）供选择 revision；`revision` 必须为正整数。
- **FR-SAFE-17（R10 回收竞争收敛）**：回收陈旧写锁前须先独占创建 `<lock>.reclaim` 令牌（`0600`、`{pid,at,nonce}` + fsync），持令牌后再次观察主锁仍陈旧才可删除；未持令牌者只等待并受超时约束；崩溃回收者的令牌可按死 pid、30 s 年龄或畸形宽限清理；正常释放校验 nonce。
- **FR-SAFE-18（R11 POSIX 边界）**：写 profile 前须先 `lstat` 判定存在性；已存在路径（含符号链接）必须 `realpath` 解析真实目标，悬空链接或真实目标消失时拒绝写入并报 `E_PROVIDER_FAILED`；已有文件须保留原权限位（新文件默认 `0600`），临时文件与回滚恢复使用相同权限位。
- **FR-SAFE-19（R12 用户目录顺序劫持）**：PATH 报告须识别位于用户家目录之下的目录段；当其位于首个系统关键目录之前时追加 `user-directory` 与 `hijack-order` 发现并把风险升为 `high`；位于系统目录之后不产生该发现，已由其他风险类型标记的段不重复报告；`homeDir` 可注入以便测试。
- **FR-SAFE-20（R13 姿态与边界登记）**：`HardeningLayers` 扩展为 7 层（新增 `snapshotEncryption`、`snapshotRestore`），`dataDir` 不可用时对应层显示 `false` 且恢复显式报错；面板安全条显示“纵深 N/7”；不可由用户态消除的边界（管理员绕过、同用户密钥可读、Windows ACL 尽力、跨主机共享盘、旧 v1 明文保留期、恢复时内存明文、非家目录启发式上限）须在研究、需求、设计、实现、测试与审计文档中如实登记。

## 附录 G：v0.9.74 快照密钥/恢复预览/写入门禁需求增补（R14–R18）

- **FR-SAFE-21（R14 快照密钥加固与旧明文迁移）**：快照目录须在创建后以 `lstat` 拒绝符号链接/非目录；密钥读取须拒绝符号链接与非普通文件、POSIX 上对宽于 `0600` 的权限尽力收紧、并以 `O_NOFOLLOW` 打开后二次校验类型；须提供 `migrateLegacySnapshots(dataDir, scope, key?)` 把同 scope 的 v1 明文快照原子重加密为 v2（逐条尽力，失败保留可读 v1），且 `writeOsSnapshot` 在分配新 revision 前自动迁移；v1 读取兼容保留。
- **FR-SAFE-22（R15 跨平台恢复拒绝与 dry-run 预览）**：`restoreOsSnapshot(scope, revision?, options?)` 须在读取当前 OS 前校验 `record.platform === deps.platform`，不一致抛 `E_VALUE_INVALID`（`reason: "snapshot-platform"`）；`SystemRestoreOptions { dryRun?: boolean }` 与 `SystemRestoreReport { dryRun?, changes?: { set, unset } }` 须为向后兼容的可选扩展；`dryRun: true` 复用锁/计划/门禁校验并返回 `restored: false`、键名列表与告警，不得写 OS 或写前快照；`env_os action=restore` 透传 `dryRun`，未传时仍以两参调用服务。
- **FR-SAFE-23（R16 写入重复/冲突键与 PATH 写时告警）**：`guardSystemWrite` 须按平台大小写规则拒绝同一写入内的重复 set 键、重复 unset 键及 set/unset 同键冲突（`E_UNSAFE_WRITE`，`duplicate-key`/`conflicting-key`），POSIX 大小写不同的独立键仍允许；`guardPathTransition` 须对位于首个系统关键目录之前的 staging、相对路径、用户家目录段返回 warning（不阻断合法写入）。
- **FR-SAFE-24（R17 PATH 报告扩展感知）**：`inspectPathValue` 须支持 `env?` 与 `userDirs?` 选项；默认用户根合并家目录及平台常见用户可写环境变量（Windows `USERPROFILE/LOCALAPPDATA/APPDATA/TEMP/TMP/HOMEDRIVE+HOMEPATH`，POSIX `HOME/TMPDIR/XDG_DATA_HOME/XDG_CONFIG_HOME/DSH_HOME`）并跳过根目录；Windows `%VAR%` 与 POSIX `$VAR`/`${VAR}` 在全部引用可解析时仅作分析展开，命中用户根/staging 时按 `user-directory`/`staging-directory` 与 `hijack-order` 报告；未解析引用不得 `stat` 且不得误判为用户目录。
- **FR-SAFE-25（R18 面板预览确认与边界登记）**：快照面板恢复须先 `dryRun` 预览再确认，展示将设置/删除/跳过脱敏数量、预览告警与恢复告警；预览为空时禁用确认；提供刷新按钮与加载失败本地化提示、错误/提示/告警可访问 testid；中英 i18n 同步新增 8 组键；`v1 明文保留期` 从接受项移除，`.reclaim` 观察→删除并发窗口与其余 R13 接受项须在研究、设计、实现、测试与审计同步登记。

## 附录 H：v0.9.75 锁回收/快照读取/PATH 用户根需求增补（R19–R22）

- **FR-SAFE-26（R19 锁令牌条件释放与隔离校验回收）**：`scope-lock.ts` 须导出 `evictAbandonedFile(path, isAbandoned)` 与 `releaseOwnedFile(path, nonce)`；陈旧锁、陈旧 `.reclaim` 与正常释放均不得直接 `unlink`，须先确认目标为普通文件、原子移动到唯一隔离路径并重读，仅在内容仍匹配观察到的令牌（`nonce/pid/at` 或无效原文）时删除；被替换的新令牌须以独占硬链接/`wx` 回退恢复，返回 `busy`/`false`。回收主锁前须重新校验自己仍持有 `.reclaim`；目录/符号链接等非普通对象一律不可回收。
- **FR-SAFE-27（R20 快照读取加固）**：须导出 `MAX_SNAPSHOT_BYTES = 4 MiB` 与 `MAX_SNAPSHOT_KEY_BYTES = 4096`；所有快照记录读取须经统一读取器：父目录为符号链接时读取返回空/跳过、快照根为普通文件时保持报错；记录文件拒绝符号链接、非普通文件与超限文件，POSIX 以 `O_NOFOLLOW` 打开并二次校验类型与大小；密钥文件超过 4096 字节报 `snapshot key file is corrupt`；已有 POSIX 快照目录权限宽于 `0700` 时尽力收紧。
- **FR-SAFE-28（R21 预览键名与 i18n）**：快照面板 dry-run 预览须展示将要设置/删除的具体键名（最多 8 个，超出显示剩余数量，不展示值），新增 `os-snapshot-preview-set-<scope>-<rev>` 与 `os-snapshot-preview-unset-<scope>-<rev>` testid；中英 i18n 同步新增 `os.snapshots.{previewSet,previewUnset,moreKeys}` 3 组键；预览为空时不渲染键名块。
- **FR-SAFE-29（R22 可配置 PATH 用户根）**：`inspectPathValue` 须支持追加式 `extraUserDirs`；`Config.pathUserDirs` 默认 `[]`，服务合并配置与单次 `SafetyReportOptions.extraUserDirs`，过滤非字符串/空白/超长/重复并限制最多 32 条；`SystemTarget.safetyReport?` 接受可选 options 且兼容无参旧实现；`env_os action=safety` 接受并校验 `extraUserDirs` 数组（非法类型报 `E_VALUE_INVALID`）；未声明的自建普通绝对目录仍如实登记为需用户评估的边界。

## 附录 I：v0.9.76 系统/用户 PATH 同步与真实环境显示需求增补（R23）

- **FR-SAFE-30（OS PATH 合并基线与移除语义）**：操作系统环境同步中的 PATH `prepend`/`append` 必须以真实 OS PATH 为基线合并，保留全部未受管段，按平台规则去重并移动已有重复段；只有显式 `replace` 才可整体替换；`mask` 或空值在 OS 同步域不得写入 OS PATH，须跳过并返回警告；移除 PATH 条目时只从插件账本 detach，不得 `unset` OS PATH。须导出纯函数 `mergeScopePath`（含 `ScopePathStrategy`/`PathMergeInput`/`PathMergeResult`）供系统层、工具层与运行时复用，并兼容既有 `syncSystemScope` 调用。
- **FR-SAFE-31（PATH 收缩守卫）**：`guardPathTransition` 须新增 `path-shrink` 硬拒绝：当原 PATH 段数 ≥2、目标段数更少且（目标段数 ≤1 或 目标段数×3 ≤ 原段数）时拒绝写入（`E_UNSAFE_WRITE`），除非显式 `allowPathShrink: true`；检查顺序须在关键系统目录保留校验之后，确保既有 `path-critical-segment` 错误原因优先。用户确认的插件计划同步（`applyPlan`）与快照回滚（`env_rollback`）及系统快照恢复可显式放行；消费方（`runtime activate`）不得放开该守卫。`SystemWrite`/`GuardOptions`/guard 链路须透传 `allowPathShrink?`。
- **FR-SAFE-32（工具与运行时激活/当前版本闭环）**：`env_set` 在 OS 同步域（`user`/`sys` 且同步开启且存在 `envSystem`）对 PATH 的 `prepend`/`append` 须先读 OS 当前 PATH 并以 `mergeScopePath` 生成完整合并值，再以 `replace` 写入插件计划；该域下 `mask` 报 `E_STRATEGY_INVALID`；`env_unset PATH` 只 detach。`runtime activate` 须读取 live OS PATH 并把 OS-only 段并入组合基线，写入保持 `allowPathShrink:false`；`undoActivation` 须捕获操作前 OS PATH，在失败/回滚后显式恢复。`active()` 须按 OS `sys` → OS `user` → 插件账本该顺序推导当前版本；`current(id, "user"|"sys")` 须优先读对应 OS 环境（`envKey` 与 PATH 版本推断）再回退旧账本/envKey。`env_bundle` 的 PATH raw 条目由 OS 层合并兜底。
- **FR-SAFE-33（前端写入目标与残余边界登记）**：编辑弹窗须展示 `scopeLabelOf(scope) · scope`，新 PATH 条目默认策略为 `append`，OS 作用域隐藏 `mask` 并展示同步提示与 `replace` 警告（`edit-path-scope-hint`/`edit-path-replace-warning`）；变量页“系统值”视图标题须本地化为“系统值（操作系统环境）”，隐藏搜索/筛选/导入/导出/新增按钮并展示 `os-scope-hint` 与 `os-write-target-hint` 指引切到 `sys`/`user` 作用域；运行时页更新三作用域确认文案并标注“当前生效 · 系统环境/用户环境”；中英新增 17 组 i18n 键且静态/模板 i18n 基线不增长。真实 `HKCU:\Environment\Path` 历史单段损坏值不自动还原、通用 `env_rollback` 对“此前插件无 PATH”快照只 detach、系统值视图不提供直接编辑 HKLM/HKCU 表单、`env_bundle` raw 条目由 OS 层兜底等残余须在研究/需求/设计/实现/测试/审计同步登记；Windows 环境广播 `SendMessageTimeout` 超时须缩短以避免多挂起窗口累加导致写后广播超时。

## 附录 J：v0.9.77 下载续写与镜像测速需求增补（R24）

- **FR-SRC-05（镜像测速与评分，v0.9.77 闭环）**：`runtime.testSources`（`source_test` 工具）对每个成功且健康记录新鲜的源，测量索引往返耗时并写入 `SourceHealth.latencyMs`；重复探测按 0.7/0.3 EMA 平滑，取整数毫秒且最小 1 ms；失败探测不写延迟、不返回 `latencyMs`，陈旧或失败的既有健康记录也不加分。`SourceProbe` 新增可选 `latencyMs` 增量字段。`sourceScore` 仅在 `health.ok && !health.stale && health.latencyMs !== undefined` 时叠加 0–5 分有界延迟加成：≤100 ms 满分 5 分，线性衰减至 2000 ms 为 0（保留 1 位小数）；未测速源不变，priority 每级 10 分与健康度仍主导排序。客户端版本源列表在探测结果与健康徽标显示 `· N ms`。
- **FR-RT-14（下载中断部分文件落盘守卫）**：下载响应体在传输中失败、停滞超时、外部中止或提前关闭（无 `error`/`end`）时，客户端已接收并交给写流的字节必须在报错前经 transform 结束并等待写流 `finish` 落盘，`.part` 文件保留已接收字节供下一次 `Range` 续传；本地失败（字节上限超限、写盘错误、写流先于完成关闭）须销毁写流并等待描述符关闭后以错误结束，不得悬挂。须导出可复用的 `pipeResponseToFile(source, transform, writer)`，且不改变 `download()` 的错误码语义（中断仍为可重试的 `E_NETWORK`，超限仍为 `E_VALUE_INVALID`）；既有断点续传行为（`Range: bytes=N-`、校验通过后才在目标路径落盘）保持不变。
- **FR-HOST-01（宿主 0.3.0-rc.4 实测与 DSH_BIN 装配一致性）**：`scripts/check-dsh-compat.mjs` 的 tested 矩阵与 `VERIFIED_HOSTS` 增补已实测宿主 `0.3.0-rc.4`（`engines.dsh` 仍仅声明下限 `>=0.2.3-alpha.2`，不限制上界，新版本由运行时能力探测兜底）；`scripts/e2e-package.mjs` 须让 `DSH_BIN`（Node 脚本或 `.cmd`/可执行封装）同时作用于一次性 CLI 调用与后台 `dsh web` 服务进程，保证打包装配测试真正运行在指定宿主版本上。

## 附录 K：v0.9.78 本地存储失败语义与安装中止需求增补（R25）

- **FR-RT-15（本地存储失败语义与 `E_DISK_FULL` 合同闭环）**：落实接口契约与测试文档早已声明的 `E_DISK_FULL`（F10 磁盘满保留已有版本）并新增 `E_FS_WRITE_FAILED`。`download()` 在响应 `content-length` 已知且目的目录可用空间小于声明长度时，必须在写入 `.part`/目标文件前快速失败为 `E_DISK_FULL`（消息含 `need <N> bytes, <F> free`），取消响应体、不重试、不产生残留文件；可用空间探测须在请求在途并行启动，避免在响应头之后等待线程池 `statfs` 导致提前断连时已缓冲字节被丢弃（保持 FR-RT-14 的落盘语义）；探测抛错/不可用或未知长度（chunked）视为未知并跳过预检，由流式写入兜底。流式写入与目标发布的本地 errno 必须与网络错误分离：`ENOSPC`/`EDQUOT` 映射 `E_DISK_FULL`，`EACCES/EPERM/EISDIR/EROFS/ENOENT/ENOTDIR/EEXIST/EIO/EMFILE/ENFILE/EFBIG/ENAMETOOLONG/ELOOP/EBADF/EINVAL/EXDEV/EBUSY` 与写流提前关闭（`write stream closed before finish`）映射 `E_FS_WRITE_FAILED`，其余流错误仍为可重试的 `E_NETWORK`；`E_DISK_FULL` 与 `E_FS_WRITE_FAILED` 不得进入重试循环。解压归档时 `tar` 的磁盘满输出（错误码或 stderr 文本）映射为 `E_DISK_FULL` 并保留 `cause`，其余非 `EnvError` 仍为 `E_PROVIDER_FAILED`。须增量导出 `isDiskFullError`、`localWriteError`、`isFatalTransferError`，`download()` 提供可选 `diskFree` 探测注入点（默认使用 `statfs` 的 `bavail × bsize`，测试注入固定值）。
- **FR-RT-16（安装镜像循环的中止、致命错误与清理不掩盖原错）**：`envRuntime.install()` 内置下载的源循环在调用方中止（`signal.aborted` 或 `E_ABORTED`）、`E_DISK_FULL`、`E_FS_WRITE_FAILED` 时必须立即停止遍历剩余源，不得请求后续镜像或输出“源 X 失败，尝试下一个源”，并以原错误码包装为 `${id} ${version} 安装失败 (...)` 返回；校验失败、网络失败、`E_FS_REMOVE_FAILED` 等仍按既有策略回退下一源。每条源失败后的归档清理失败必须记录为 `${source.id}: 清理归档失败：<message>` 并继续上报原始错误，不得让清理异常掩盖首个失败原因。

## 附录 L：v0.9.79 残余边界收敛需求增补（R26）

- **FR-RT-17（目标目录与发布阶段的本地写失败分类）**：`download()` 在创建目标父目录与把 `.part` 发布为最终目标时的本地失败必须与 R25 的写流失败同构分类：`ENOSPC`/`EDQUOT` → `E_DISK_FULL`，其余 `LOCAL_WRITE_CODES` 白名单 errno（含 `EEXIST`/`ENOTDIR`/`ENOENT`/`EXDEV`/`EPERM` 等）→ `E_FS_WRITE_FAILED`（保留 `cause`），不得进入重试循环或误归 `E_NETWORK`；`removeFile(target)` 抛出的 `E_FS_REMOVE_FAILED` 原样上抛；不属于本地写白名单的错误（如 `ERR_INVALID_ARG_VALUE`）原样透传。须增量导出 `publishPartial(part, target)` 以显式承载“清理旧目标 → 重命名 `.part` → 未分类错误透传”语义，发布失败时不得删除 `.part`。
- **FR-RT-18（归档清单失败的错误语义）**：解压前 `tar` 列出条目失败（`tar` 缺失、归档损坏/非 gzip、超时、权限错误等）须映射为 `E_PROVIDER_FAILED`（消息 `cannot list archive <basename>: <message>`，保留 `cause`）；`EnvError` 原样透传；`E_ARCHIVE_UNSAFE` 仅由条目名检查（空/NUL、绝对路径、盘符、`..`）与逃逸符号链接检查抛出，不得用“归档不安全”表示工具执行失败。
- **FR-RT-19（半写锁文件清理与测试注入）**：`acquireFileLock` 在 `open(path, "wx", 0o600)` 成功之后写 owner 载荷或关闭句柄失败时，必须在重抛原错误之前尽力 `unlink` 自己刚创建的锁文件（清理失败也吞掉，不掩盖原错），避免遗留无 owner 的孤儿锁让后续调用者等待 `staleMs`（默认 30 s）或报 `E_STATE_LOCKED`；`FileLockOptions` 新增可选 `openFile` 测试注入点（默认 `fs/promises.open`），不得改变 `timeoutMs`/`staleMs`/`retryMs` 与 `releaseFileLock` 的令牌语义。
- **FR-OS-01（OS 盘点缓存失活扫描不污染缓存）**：`OsInventoryCache.run()` 的失败/空结果分支在扫描已被 `invalidate()` 或 `dispose()` 失活（`disposed || !attached`）时，不得写入 `failures`、不得删除 `entries` 中已发布的新快照，只向原调用者返回错误投影；正常在途失败仍写入 `failures` 并在重试窗口内对 `status()` 可见。
- **FR-RT-20（进程内串行锁槽位生命周期）**：`EnvRuntimeService` 的进程内串行锁 `lock(key, task)` 在最后一个排队任务结算（成功或失败）后必须从 `locks` Map 删除对应槽位，避免已关闭的运行时键或版本键在宿主生命周期内累积；同一键上的任务仍保持严格串行，前序失败不阻断后续任务。

## 附录 M：v0.9.80 运行时页体验、版本归属与无管理员路径需求增补（R27）

- **FR-RT-21（跨运行时版本归属隔离）**：`versionFromEnvValues` 的 PATH 版本推断必须按运行时族限定目录别名，不得使用与族无关的通用版本目录正则。内置族别名：node `node/nodejs/nvm/fnm/volta`、npm `npm`、pnpm `pnpm`、python `python/python3/cpython/pyenv/py`、java `java/jdk/jre/temurin/corretto/zulu/sdkman/graalvm`、maven `maven/apache-maven/m2`、gradle `gradle`、go `go/golang`、rust `rust/rustup/rustc/cargo`；自定义族回退为自身 `id`。目录名匹配不区分大小写且应在别名后的分隔边界结束（`^(?:aliases)(?:$|[-_.\d])`），避免 `PyCharm` 被 `py` 误命中；`underRoot`（`spec.root`、额外安装根、适配器解析根）仍作为独立命中条件。`versionFromEnvValues`、`current`、`currentMany` 与 `list` 在混合 PATH（如同时包含 `nvm/v22.22.1`、`nodejs/v24.14.0`、`Python312`、`apache-maven-3.9.9`、`go1.22.5`、`rust-1.80.0`）下必须只把各段归给对应族，npm/pnpm/java/maven/gradle 在无自身版本目录时不得报告 Node 或其它族版本。
- **FR-RT-22（默认 Home 变量 `工具名_HOME` 约定与迁移）**：内置运行时默认 Home 变量统一采用 `工具名_HOME` 约定：node `NODE_HOME`、npm `NPM_HOME`、pnpm `PNPM_HOME`、python `PYTHON_HOME`、go `GO_HOME`、rust `RUST_HOME`；Java（`JAVA_HOME`）、Maven（`MAVEN_HOME`）、Gradle（`GRADLE_HOME`）沿用行业标准名；go 的 `GOROOT={home}`、maven 的 `M2_HOME={home}` 与 Rust 适配器写入的 `CARGO_HOME`/`RUSTUP_TOOLCHAIN` 等辅助变量语义保持不变。对 v0.9.79 及更早版本的旧默认 `DSH_NODE_HOME`/`DSH_NPM_HOME`/`DSH_PNPM_HOME`/`DSH_PYTHON_HOME`/`DSH_GO_HOME`/`DSH_RUST_HOME`：①`managedSegments()` 重新激活时必须同时识别并清理旧变量引用的 PATH 段（原始引用、按当前 env 展开、按当前受管段展开三类形态），旧环境变量值本身不自动删除；②加载与读取 `runtime.json` 时剪除值等于当前内置默认 envKey 的冗余 `envKeyOverrides`（如旧版 Node `NODE_HOME` 覆盖），非冗余覆盖保留且后续保存不能复活旧覆盖；③工具层对固定 9 个 `DSH_*` 键的 `ctx.shellEnv` 受管桥必须保留（宿主只允许 `DSH_*` 键），优先取当前族 envKey 的值；④`runtime_set_root` 说明使用新示例（如 `NODE_HOME` 到 `NODEJS_HOME`），运行时编辑弹窗提供通用“改用 `<defaultEnvKey>`”入口与迁移提示。
- **FR-UI-03（运行时页版本交互与排版质量）**：运行时卡片拆分为头部（标题、标签）、根目录行（主根/回退根分行并以省略号截断，不撑破卡片）、标签区（Home 变量、附加/命令/PATH 优先/版本源独立 tag）与版本面板（当前版本高亮徽章与来源标签、“使用版本”按钮、已安装版本 chips：active 置顶带“当前”标签，点击任意 chip 直接打开切换弹窗，不再先弹一次确认；无已安装版本时显示空态与“安装版本”入口）；底部操作条将高频操作（版本/安装/源/安装根）与“更多”下拉（锁定/探测/编辑/注销）分离；补全卡片 foot 样式、响应式网格（最小 360px）与 active/hover 优先级，长标题/徽章可换行不溢出。切换弹窗展示目标作用域与 scope id、Home 变量与覆盖/默认状态、当前状态/锁定与安装根摘要，版本列表改为可单选列表（当前/内置/锁定标签），版本多于 6 个时可搜索过滤，并按所选作用域动态展示确认说明；安装弹窗提供最多 12 个远端候选快速填入。新增机器模式条、运行时页、变量页的用户作用域提示/切换入口（`data-testid="machine-user-scope"`、`machine-user-scope-hint`、`runtime-sys-scope-hint`、`runtime-user-scope-hint`、`os-switch-user-scope`）。
- **FR-OS-02（运行时与环境写入的非管理员路径）**：运行时安装根默认位于插件用户数据目录，不需要管理员；`runtime_use` 的 project/session/profile/dshGlobal/user 作用域与配置写入均不要求管理员，user 作用域在 Windows 写 HKCU 与用户 PATH、在 POSIX 写用户受管块；sys 作用域（Windows HKLM）继续要求管理员与机器级写入开关，属于 Windows 安全边界，不通过提权绕过。面板机器级写入条始终提供“改用用户作用域（无需管理员）”，运行时页在 sys 作用域显示提示并可切换到 user，变量页在系统值/只读提示中提供一键切换（同时回到可编辑 owned 视图并清筛选）；后端系统写入禁用/提权/同步不可写提示补充“使用用户作用域无需管理员”。宿主 `engines.dsh` 仍只声明下限且不限制上界。

## 附录 N：v0.9.81 宿主启动环境来源诊断与归档清理边界需求增补（R28）

- **FR-HOST-02（宿主启动环境只读来源诊断，v0.9.81 闭环）**：核心层须提供只读纯函数 `describeLaunchEnvironment(ctx, keys, options?)`，通过结构探测读取宿主可选的 `ctx.launchEnvironment`（`get`/`getFrom`）快照，只查询调用方给出的固定键名，绝不返回任何变量值。快照缺失或结构不可用时返回 `{ available:false, reason: "host_unavailable" | "invalid_snapshot" | "lookup_failed", keys: [] }`；可用时返回 `{ available:true, ssh?, keys }`，每个键包含 `{ key, found, source?, path?, reason? }`：`source` 仅允许 `process`/`project-env`/`user-env`，`path` 仅在项目/用户 `.env` 层且快照提供时返回；空字符串仍算已提供；单个键查询异常仅标记该键 `reason:"lookup_failed"`，不使整体失败。SSH 启动仅按进程层 `SSH_CONNECTION` 或 `SSH_TTY` 非空判定，项目/用户 `.env` 中的同名键不得影响结果。键名须满足可移植命名格式，Windows 按大小写不敏感去重，POSIX 保留大小写，最多查询 32 个键。宿主能力探测新增可选能力 `launchEnvironment`（`ctx.launchEnvironment get/getFrom`）：缺失时列入 `degraded`，不得阻断插件挂载，不新增宿主包导入或版本上界。`env_terminal action=read` 的 `hostShell` 须增加 `launchEnvironment`，固定查询 `DSH_HOME`、`PATH` 与运行时导出常量 `ADAPTER_COMMAND_ENV_KEYS` 的 8 个 `DSH_ENV_*_BIN` 键；工具描述说明只返回来源层与文件路径。终端页须渲染 `data-testid="terminal-launch-environment"` 卡片，展示可用/不可用/SSH 状态、键名、来源层与文件路径（未提供显示空态），任何路径下不得显示变量值；新增 `terminal.launch.*` 中英动态文案 14 组，静态 i18n 基线不增长。快照反映本次宿主启动时的分层结果，不随进程内写入实时变化；旧版宿主无该槽位时显示不可用说明并继续运行。
- **FR-RT-23（归档清理边界：不掩盖原错、不推翻已发布安装）**：`extractArchive` 须支持可选测试注入 `remove?: (path: string) => Promise<void>`（默认 `removeTree`）。单一顶层目录已成功 `rename` 到目标目录后，清理空 staging 目录失败只可忽略，不得把已完成的解压安装改判为失败；进入 catch 的解压失败须先捕获清理异常，原错误为 `EnvError` 时保留原码与 `details` 并以原错误为 `cause` 追加 `; staging cleanup failed: <message>`；原错误为磁盘满时保留 `E_DISK_FULL` 与既有消息前缀并追加清理说明；其余错误保留 `E_PROVIDER_FAILED` 并追加清理说明。无清理失败时错误码、消息与 `cause` 语义保持不变。`content-length` 缺失（chunked）时的盘前空间预检跳过、旧 `DSH_*_HOME` 变量值保留、Windows `sys` 需管理员继续作为已登记边界。
## 附录 O：v0.9.82 动态界面文案、原始字节下载与发布链路需求增补（R29）

- **FR-UI-04（英文界面动态模板文案闭环，v0.9.82 闭环）**：客户端所有含中文的模板字面量在英文 locale 下经 `translateText` 渲染后不得残留中文；覆盖版本计数组合（`N 已安装 · X/Y 可见`、`N 已安装 · X 可用`）、运行时更新确认、项目激活/删除、来源格式错误、锁文件预览与写入、版本列表截断、总览项目/系统域扫描与覆盖层导入等动态句式；归档签名/索引签名等固定标题沿用既有完整词条，内部可见 DOM 文本必须来自静态词典、`t()` 或 `text-more.ts` 规则。新增 `packages/client/test/i18n-templates.test.ts` 扫描所有客户端中文模板字面量（以 `1` 替换插值）断言英文翻译无 CJK 残留，并直测组合计数器、签名标签与长确认句式。静态词典基线保持 687 键 / 0 静态未命中 / 138 模板上界，不新增依赖。
- **FR-RT-24（下载原始字节一致性与未知长度磁盘余量，v0.9.82 闭环）**：所有归档下载请求必须发送 `Accept-Encoding: identity`（含续传 Range 请求；Node 24 对 Range 自动追加 identity 时允许重复值），不得透明解压后与预期校验和比对；若响应仍返回非 `identity` 的 `Content-Encoding`，必须在读取正文前取消并拒绝为 `E_NETWORK`，`details={status, contentEncoding, retryable:false}`，不重试同一响应但允许上层继续镜像回退，且不保留目标/`.part` 文件。`content-length` 缺失（chunked）时以 16 MiB 可用空间为安全余量：预检不足立即 `E_DISK_FULL`（不创建文件、不重试）；预检通过后每写入 4 MiB 采样一次可用空间，低于余量立即中止 `E_DISK_FULL` 并删除 `.part`；采样返回 `undefined` 时降级关闭监控并继续流式传输。已知长度预检与 ENOSPC 映射语义保持不变；chunked 无长度预检跳过的历史边界由本条收敛。
- **FR-TOOL-07（发布流水线门禁与标签提交溯源，v0.9.82 闭环）**：`.github/workflows/release.yml` 在打包与创建 GitHub Release 前必须执行 `pnpm gate`，并校验标签与 `VERSION` 及当前检出提交严格一致；`.github/workflows/publish.yml` 与 `release.yml` 在 tag 推送与 `workflow_dispatch` 时都必须检出目标标签提交（`ref: ${{ github.event.inputs.tag || github.ref }}`），断言 `HEAD == tag^{commit}`，禁止用默认分支最新提交替代标签提交发布；两工作流超时上限 45 分钟。v0.9.82 完备后推送 `main`/`v0.9.82` 标签并发布 npm `dsh-env-general@0.9.82` 与 GitHub Release，README 安装章节同步当前发布版本。
## 附录 P：v0.9.83 跨平台终端 profile 路径确定性（R30）

- **FR-TERM-04（终端 profile 检查按注入平台拼接路径，v0.9.83 闭环）**：`powershellProfileFiles(home, env, joinPath?)` 默认使用宿主 `join`，调用方可注入路径拼接函数；`inspectTerminalProfiles` / `terminalInventory` 在 `platform === "win32"` 时必须以 `win32.join` 生成 PowerShell 7 / Windows PowerShell 5.1 候选路径，确保非 Windows 宿主以注入 `platform: "win32"` 检查 Windows profile 布局时结果确定（与 Linux `pnpm gate` 一致），不得混用宿主分隔符。公开导出签名保持向后兼容（新增可选参数）；冻结既有安全边界与宿主契约：`engines.dsh` 仅下限 `>=0.2.3-alpha.2`、不设宿主版本上界，无新增宿主包依赖/API。发布验收：`pnpm gate` 须同时在 Windows 与 Ubuntu 通过，并完成沙箱、工具卡片、真机只读、宿主与 npm 单包装配验证；v0.9.82 首次 tag 推送因该缺陷在 Ubuntu gate 失败且未创建 GitHub Release，后由 v0.9.84 取代并发布（npm 0.9.82/0.9.83 未撤回的历史边界如实记录）。
## 附录 Q：v0.9.84 跨平台门禁收口与配置保存重试取消需求增补（R31）

- **FR-RT-25（配置保存冲突重试取消语义，v0.9.84 闭环）**：`EnvRuntimeService` 在 `resolveConfigConflict` 或 `discardConfigChanges` 被调用后，必须使此前排队或仍在途的配置保存重试链失效：新增内部 `saveRetryEpoch` 与 `cancelSaveRetry()`（递增 epoch、清除 timer）；`saveDoc()` 捕获本轮 epoch，失败回调只有在非配置冲突且 epoch 未变化时才可调度下一次重试；`scheduleSaveRetry(epoch)` 的 timer 回调首先校验 epoch，匹配才执行。任何旧重试不得在显式冲突处理之后重新写入旧文档或覆盖已解决选择；外部服务方法签名、错误码、持久文档格式保持不变。
- **FR-TEST-03（跨平台门禁测试确定性，v0.9.84 闭环）**：`pnpm gate` 必须同时在 Windows 与 Ubuntu/Linux 通过。平台相关测试须按宿主平台选择可读作用域与断言（`path-environment-r23` 非 Windows 用 user 作用域；`env-os` 使用 `process.platform`；`env-path-sync-r23` 的 Windows 专属 sys 写入在非 Windows 跳过）；网络失败冲刷测试不得依赖真实 socket 时序（使用受控流直接验证 `pipeResponseToFile`，续传首响应保留足够时序避免首块未达即断开）；Windows PowerShell 冒烟测试（`broadcastWindowsEnvironment` 与 `EnvSystemService` 默认平台接线）显式设置 20 秒超时，避免高负载下 5 秒默认超时 flake。测试不得降低功能断言或跳过 Windows 覆盖。
- **FR-TOOL-08（跨平台验证后发布与历史版本如实记录，v0.9.84 闭环）**：发布新版本前须在独立 Linux 环境对同一提交运行完整 `pnpm gate` 通过，并在 Windows 完成 `pnpm gate`、沙箱 97/97、工具卡片 17/17、真机只读 24/24、宿主与 npm 单包装配各 4/4；随后发布 npm 新版本、等待 registry 可见、清理失败标签并推送对应 tag，确保 `release`/`publish` 工作流成功且 GitHub Release 资产齐全。v0.9.82/v0.9.83 为历史 npm 构建（两次 tag 工作流均在 Ubuntu gate 失败且未创建 GitHub Release，granular token 受 403 2FA 策略限制不可 unpublish），不得在文档中宣称为当前发布版或已创建 GitHub Release；`engines.dsh` 保持下限-only、不设宿主版本上界，不新增管理员边界或宿主依赖。
## 附录 R：v0.9.85 边界语义闭环、模型校准与宿主契约复核需求增补（R32）

- **FR-PROJ-07（Windows 项目路径大小写折叠，v0.9.85 闭环）**：`projectMatches` / `matchProjectScope` / `globToRegExp` 在 Windows 下对存储 origin、cwd 与 glob 匹配统一折叠大小写（与 `keyId` / `normalizeSegment` 的平台语义一致），无 glob 时的目录前缀比较、带 glob 时的相对模式与绝对模式均不因盘符或目录大小写不同而漏配；POSIX 保持大小写敏感。三个函数增加可选 `windows` 参数（默认 `process.platform === "win32"`），公开签名向后兼容，使双平台分支可在任一宿主单测。
- **FR-PROJ-08（`.dshenv.toml` 解析期写入边界校验与有界读取，v0.9.85 闭环）**：`parseProjectFile` 的 `[env]` 值必须与 `env_set` / `env_import` 走同一 `validateValue` 规则（禁止 NUL、UTF-8 不超过 32,767 字节），违规在解析阶段以 `file:line: <原因>` 报 `E_VALUE_INVALID`，不得出现“预览成功、激活时在 `bindProject` 之后才失败”的不一致。`discoverProjectFile` 必须用 `statSync` 判定常规文件：同名路径为目录时跳过并继续向上查找；常规文件在 `readFileSync` 之前按 `size > 65,536` 拒绝，不得先把超大文件读入内存再校验。
- **FR-MERGE-02（引用展开深度上限，v0.9.85 闭环）**：`interpolateValues` 在既有“单值 64 步广度上限”之外增加 64 层嵌套引用深度上限；深度检查先于记忆化查询，保证超长无环链（A→B→C→…）无论 Map 迭代顺序都以 `E_REFERENCE_CYCLE`（`reference expansion exceeded 64 steps`）稳定失败，不得以原生 `RangeError` 栈溢出污染作用域读取；0–64 层链保持正常展开。
- **FR-OS-06（跨域合并与未解析 shell 键名的 Windows 大小写语义，v0.9.85 闭环）**：`mergeDomains(domains, windows?)` 在 Windows 下按平台优先级折叠跨域键名大小写：较晚域的同名键（如 user 的 `PATH`）必须删除较早域的不同拼写（sys 的 `Path`）并写入自身拼写，避免精确匹配读回机器级旧值；同一域内仅大小写不同的重复键保持原样，继续交由 `diffScopeWithOs` 以 `osDuplicates` 报告。`env_os action=import` 的未解析 shell 表达式判定使用纯函数 `osValueUnresolved(unresolved, key, windows)`，Windows 下 `Path` 未解析时导入 `PATH` 同样跳过并给出原因。
- **FR-DOC-03（需求数学模型与实现校准，v0.9.85 闭环）**：需求 §7.3.1 的 home 变量命名须与 v0.9.80 起的 `工具名_HOME` 约定一致（`NODE_HOME`…`RUST_HOME`，并注明旧 `DSH_<RUNTIME>_HOME` 迁移口径）；需求 §7.6 镜像评分须写明当前 `sourceScore` 公式（未探测 70 / stale 55 / 失败 20 / `ok` 20+80·confidence、priority×10 截断 [0,100]、defaultMirror +10、延迟 0–5 分、confidence/latency EMA 0.7/0.3），不得保留与实现不符的加权公式。
- **FR-HOST-03（宿主契约与社区 KB 复核，v0.9.85 闭环）**：每轮复核 `dsh-plugin-dev-kb` 与 `dsh-plugin-git-dev-kb` 的版本/变更并记录于研究 07；确认 `engines.dsh` 保持下限-only `>=0.2.3-alpha.2` 且不限制上界符合官方“SemVer 范围准入”规则（不匹配才拒绝）；核对宿主 `snapshotJsonValue` 无损 JSON 约束与工具层 `asJson` 边界一致，无新增宿主包依赖/API/工具 schema/持久格式变更；发布动作（npm/GitHub Release/tag）须用户显式确认，本轮仅本地版本同步 `0.9.85`。

## 附录 S：v0.9.86 安全边界、解析鲁棒性与状态一致性需求增补（R33）

- **FR-MERGE-03（引用展开输出上限，v0.9.86 闭环）**：`interpolateValues` 在“单值 64 步、嵌套 64 层”之外必须限制展开结果大小：单值展开后的 UTF-16 长度不得超过 `MAX_EXPANDED_CHARS = 262,144`（256 × 1024）。拼接子引用前先按 `prefix + nested + suffix` 预测长度，超限立即抛 `E_VALUE_INVALID`（`interpolated value exceeds 262144 characters`），不得先构造指数级字符串；合法嵌套展开与秘密污点传播保持不变。
- **FR-IO-01（文档解析统一剥离首部 UTF-8 BOM，v0.9.86 闭环）**：`parseEnvFile`、`parseProjectFile`、`parseRuntimeLock` 与 `parseVersionFile`（覆盖 `.nvmrc`、`.node-version`、`package.json`、`global.json`、mise 等格式及 `scanVersionFiles` 目录扫描）在解析前仅剥离字符串首部一个 U+FEFF；值内部出现的 U+FEFF 不得被删除。
- **FR-PROJ-09（项目名长度上限，v0.9.86 闭环）**：`parseProjectFile` 对 `[project].name` 清洗（去控制字符/首尾空白）后限制为 128 个字符；超限以 `E_VALUE_INVALID` 的 `file:line:` 诊断失败，避免 64KB 标记生成超长 `project:<name>` 作用域 ID 与界面标签。
- **FR-SIG-05（阈值签名物理公钥去重，v0.9.86 闭环）**：`signatureKeyList` 必须对每个公钥计算 SPKI DER 的 SHA-256 指纹并拒绝任意两条目（含主 `publicKey` 与 `publicKeys`、不同 id 或不同编码 raw/PEM）指向同一物理公钥，报 `E_SIGNATURE_INVALID`（`duplicate signature public key`）；阈值验签的签名者身份 `keyIdentity` 恒为 `fp:<fingerprint>`，不得使用可自定义的 key label。这样同一把密钥改两个名字也无法满足 threshold=2。
- **FR-RT-26（下载与归档暂存加固，v0.9.86 闭环）**：`Content-Length` 仅接受纯十进制非负安全整数，其余视为未知并启用 16 MiB 磁盘余量预检与流式监控；错误/超限消息中的 URL 标签使用 `archiveNameFor(url, "download")`，不得把 query/fragment 中的签名令牌带入日志；`206` 必须校验 `Content-Range` 起始与总长（未请求 Range 或重启后必须覆盖 `0..total-1`，续传必须从当前 `.part` 长度到 EOF，格式非法或范围不符时拒绝/重启）；已有 `.part` 大于 `maxBytes` 时在发请求前删除并归零；归档解压暂存目录改用 `mkdtemp` 独占随机创建（`.<target>.staging-XXXXXX`），不得使用可预测的 `pid + Date.now()` 路径；签名下载的 `Content-Length` 同样严格解析。
- **FR-RT-27（版本目录名长度与 GVM 默认标记，v0.9.86 闭环）**：`isSafeVersion` 限制目录名长度 `<= 128` 字符（保留首字符字母数字与禁 `..` 规则）；`parseGvmRemote` 识别 GVM 的 `=>` 默认标记行（同时兼容 `->` 与 `*`），不得只解析 `=` 而漏掉当前默认版本。
- **FR-OS-07（Windows `reg.exe` 输出编码健壮性，v0.9.86 闭环）**：`reg.exe` 以 `encoding: "buffer"` 读取原始字节并由 `decodeRegistryOutput` 解码：支持 UTF-16LE BOM、UTF-8 BOM、严格 UTF-8，失败后用 GBK 严格解码，再兜底 latin1；写入回读与错误分类（含“拒绝访问”等本地化信息）均使用解码后的文本。实测 CP936 控制台输出 `中文路径 测试` 不再出现 U+FFFD 或乱码导致回读失败。
- **FR-SEC-04（Vault ref 无碰撞与旧引用轮换兼容，v0.9.86 闭环）**：`vaultRef(scope,key)` 在可读前缀 `DSH_ENV_<SCOPE>_<KEY>` 后追加 `SHA-256(scope + "\0" + key)` 前 8 位大写十六进制（满足宿主 `CredentialRef` POSIX 环境变量名语法），保证 `A-B` 与 `A_B`、`profile:work`+`X` 与 `profile`+`work_X` 等不再共享同一密钥；`env_vault_set` 对已有 `ref` 条目沿用其已存 refId（升级后轮换不产生孤儿密钥），读取旧状态暂时失败时使用新 ref 并把状态错误交由 apply/cleanup 处理。
- **FR-SRC-04（源 URL 严格校验，v0.9.86 闭环）**：`addSource` 用 `new URL(source.url)` 解析并要求协议为 `http:` 或 `https:`，拒绝仅以正则前缀可过但实际非法的 URL，错误仍为 `E_VALUE_INVALID`。
- **FR-HOST-04（宿主与社区 KB 复核，v0.9.86 闭环）**：复核 `dsh-plugin-dev-kb@1.9.0`（KB 同步 2026-12-13，上游 commit `bb6cdc3`）与 `dsh-plugin-git-dev-kb@0.14.0`（`verifiedAgainst 0.3.0-rc.2`、`builtAt 2026-12-12T18:13:11.686Z`）及官方 registry（`@deepseek-ai/dsh` latest 仍为 `0.3.0-rc.4`）；`CredentialRef` 语法（POSIX 环境变量名）、工具输出 `snapshotJsonValue` 无损 JSON 约束均与当前实现一致；`engines.dsh` 保持只声明下限 `>=0.2.3-alpha.2`、不设上界，无新增宿主包依赖/API/工具 schema。发布动作（npm/GitHub Release/tag）须用户显式确认，本轮仅本地版本同步 `0.9.86`。

## 附录 T：v0.9.87 解析边界、受管块、快照清理与锁/下载校验需求增补（R34）

- **FR-IO-02（`.env` 引号跨行与诊断，v0.9.87 闭环）**：`parseEnvFile` 必须支持单引号与双引号值跨物理行：输入先归一 CRLF/CR 为 LF，引号内保留真实换行，首行赋值后的尾随空格不被预先裁剪，双引号转义仅解码 `\\n`、`\\r`、`\\t`、`\\"`、`\\\\`（行尾孤立反斜杠按字面保留且不吞换行）；闭合引号后仅允许空白或 `#` 注释，否则报 `line <起始行>: unexpected text after closing quote`；文件结束仍未闭合报 `line <起始行>: unterminated quote`。未加引号值继续支持行内 ` #` 注释（要求注释前有空白）并去除尾部空白；首行前导空白与 `export KEY=...` 兼容。
- **FR-PROJ-10（`.dshenv.toml` 重复表头与空数组项，v0.9.87 闭环）**：重复的 `[project]` 或 `[env]` 表头报 `duplicate table header: [<name>]`；字符串数组分隔时逗号间的空项（`,,`、前导逗号、`[ , ]`）报 `empty item in string array`，但合法尾逗号（`[a,]`）继续接受；`globs` 的每一项必须非空（保留引号包裹的空串检测），数组内空项报 `globs entries must not be empty`，不得静默过滤后改变项目匹配范围。
- **FR-PROJ-11（项目删除快照 blob 清理路径，v0.9.87 闭环）**：`removeProjectEntries` 必须按被删除快照记录的摘要调用 `snapshotBlob(snapshot)`（即 `snapshots/<digest>.json`）删除 blob，不得按短引用 `snapshots/<ref>.json` 删除；返回的 `snapshots` 计数仍等于被删除快照数量，单个 blob 删除失败仅进入 `warnings` 且消息引用该快照 `ref`。
- **FR-TERM-06（POSIX profile 多受管块合并、折叠写回与盘点，v0.9.87 闭环）**：`splitBlock` / `renderProfileText` 必须识别并合并所有完整 managed block：同一变量重复出现以后写块的值覆盖先写块；移除 managed 配置时删除所有完整块并保留块间与周边用户文本；未闭合起始标记按普通文本原样保留；写回时折叠为单个规范块，旧重复块中的过期变量不得残留；空 profile 首次写入以 `# >>> dsh-env-general >>>` 开头、不产生前导空行。`inspectManagedBlock` 扫描全部完整 managed block 累加 `managedKeys`，不被第一个块遮蔽，未闭合块不计入。
- **FR-TOOL-09（`env_bundle` 行形状防御校验，v0.9.87 闭环）**：工具 schema 先以 `INVALID_ARGS` 拒绝非对象行、非字符串 `key` 或非字符串 `value`；执行体调用模块级 `parseBundleChanges` 再校验一次，直接/内部调用者遇到非法形状抛 `E_VALUE_INVALID`（消息指出 `changes[<i>]` 字段）且不得触碰 core 状态。合法行支持 `key` 必填、`value` 可省、`kind`/`strategy`/`priority` 透传；`strategy=mask` 生成空值 mask 条目。工具名、参数 schema 与输出结构不变。
- **FR-RT-28（runtime lock URL 与读取体积边界，v0.9.87 闭环）**：`parseRuntimeLock` 对可选 `url` 使用共享 `hasControlCharacters` 拒绝 C0/DEL 控制字符，并以 `new URL` 严格解析要求绝对 `http:`/`https:` 且 hostname 非空；通过校验后保留原始 URL 字符串（不改写大小写或转义）。`readRuntimeLock` 在 `readFile` 前 `stat(file)`：非普通文件（目录、FIFO 等）报 `lock file is not a regular file`，大小超过 `MAX_LOCK_BYTES = 2 × 1024 × 1024` 报 `lock file exceeds 2097152 bytes`，二者均为 `E_VALUE_INVALID`，避免把任意大文件或设备流读入内存。
- **FR-RT-29（下载入口、原子发布与归档条目加固，v0.9.87 闭环）**：`download()` 在发起网络前校验 URL：含控制字符报 `download URL must not contain control characters`，不可解析报 `download URL must be an absolute URL`，协议非 http/https 或 hostname 为空报 `download URL must use http or https`，错误码统一 `E_VALUE_INVALID`。`publishPartial` 先将 `.part` 直接 `rename` 到目标实现原子替换，仅当目标已存在且失败码为 `EEXIST`/`EPERM`/`EACCES`/`EISDIR`/`ENOTEMPTY`/`EBUSY` 时回退为先删目标再 `rename`；目标为目录时仍以既有 `E_FS_REMOVE_FAILED` 失败契约收敛，不得先删旧文件导致中断窗口。`assertSafeEntryName(name, windows?)` 拒绝 C0/DEL 控制字符；Windows 下额外拒绝部件尾部点/空格、冒号（盘符/ADS）、保留设备名 `CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9`（大小写不敏感，含带扩展名或前导空白形式），错误消息以 `unsafe archive entry` 开头并保留 `absolute`/`parent-directory` 等既有子串。`listArchiveEntries` 不得整行 `trim()`，仅拆分 CRLF/LF，保留带首尾空格的文件名，避免与解包校验名不一致。
- **FR-SRC-07（版本索引 URL scheme 过滤与相对行解析，v0.9.87 闭环）**：`parseIndex` 产出的每一行 URL 必须经 `normalizeIndexUrl`：含控制字符的丢弃；绝对 URL 或协议相对 URL 必须是 `http:`/`https:` 且 hostname 非空，否则丢弃（如 `file:`、`ftp:`、`data:`）；相对行在提供 `sourceUrl` 时按 `new URL(value, sourceUrl)` 解析为绝对 URL，无 `sourceUrl` 的直接解析夹具调用保留相对字符串（`download()` 仍在传输前拒绝）；绝对合法 URL 保持原始字符串不变。`pushRow` 行数上限与错误码不变。
- **FR-HOST-05（宿主与社区 KB 复核，v0.9.87 闭环）**：复核本机 DSH 桌面版 0.3.0-rc.4（cordis 4.2.1）、`dsh-plugin-dev-kb@1.9.0`（同步 2026-12-13，commit `bb6cdc3`）与 `dsh-plugin-git-dev-kb@0.14.0`（`verifiedAgainst 0.3.0-rc.2`，30 条），无新增宿主 API 破坏性变更；`engines.dsh` 保持只声明下限 `>=0.2.3-alpha.2`、不限制上界，无新增宿主包依赖/API/工具 schema/错误码/持久格式。共享内部模块 `runtime/src/url-safety.ts` 的 `hasControlCharacters` 不进入包索引导出面；发布动作（npm/GitHub Release/tag）须用户显式确认，本轮仅本地版本同步 `0.9.87`。

## 附录 U：v0.9.88 更新兼容与仓库根直装门面需求增补（R35）

- **FR-PKG-01（仓库根可更新门面，v0.9.88 闭环）**：仓库根 `package.json` 必须作为 `private` 的 `dsh-env-general` 可安装包存在：`version` 随 `VERSION` 同步；声明 `dsh.manifestVersion=1`、`dsh.bundle.patch=./github-package/cordis.patch.yml`；五个 `dependencies` 必须为 `file:github-package/vendor/dsh-env-{client,core,runtime,system,tools}`，不得含 `workspace:`；`peerDependencies` 与 `engines.dsh` 保持与公开包一致的仅下限 `>=0.2.3-alpha.2`。目的：当 `dshmarket` 等更新方把旧式 `git+https://...#<sha>&path:/github-package` 更新目标降级为仓库根 `github:xuanyuanchumo/dsh-env-general` 时仍装配同一 bundle。
- **FR-UPD-01（安装源双入口兼容，v0.9.88 闭环）**：继续保留精简自包含直装入口 `github:xuanyuanchumo/dsh-env-general#path:/github-package`，同时支持仓库根入口 `github:xuanyuanchumo/dsh-env-general`；两者安装后包名 `dsh-env-general`、版本一致、`health` 与 `overview` 行为一致，不引入 `prepare`/`build` 安装期脚本。
- **FR-PKG-02（门禁与版本校验，v0.9.88 闭环）**：`sync-version` 与 `check-doc-numbers` 校验根清单 + 六个包清单版本一致；`check-dsh-compat` 将根门面纳入下限-only 与 peer 范围检查；`check-publish-surface` 与 `build-github-package` 校验根门面字段、bundle patch、五个 vendor 依赖及子目录产物一致性；`e2e-package` 支持 `--git <target>` 直接验证 GitHub 目标装配与健康接口。
- **FR-HOST-06（宿主复核，v0.9.88 闭环）**：DSH 桌面版仍为 `0.3.0-rc.4`，无新增宿主 API 破坏性变更；`engines.dsh` 仍不限制上界，44 工具与 UI/i18n 不变。

## 附录 W：v0.9.90 单写者锁 PID 复用自愈与宿主非致命降级（R37）

- **FR-LOCK-01（PID 复用识别，v0.9.90 闭环）**：`packages/core/src/owner.ts` 判定 `.dsh-env.owner` 的 stale 状态时，若记录 pid 仍存在且非本进程，必须查询该 pid 的真实 OS 进程创建时间并与记录的 `startedAt` 比较（容差 5 秒）；两者不符即视为记录属主已退出且 pid 已被无关进程复用，删除陈旧标记并重新获取租约。OS 探测失败、超时、权限不足或平台不支持时返回“不确定”，必须保守视为仍存活（`E_STATE_LOCKED`），绝不能误抢活锁；同进程标记复用、pid 不存在与畸形标记宽限期语义保持不变。
- **FR-LOCK-02（跨平台探测边界，v0.9.90 闭环，v0.9.91 优化）**：Windows 通过系统自带 Windows PowerShell 调用 .NET `Process.GetProcessById(pid).StartTime` 并输出 UTC ISO（R39 起替代 `Get-CimInstance Win32_Process` 的 `CreationDate`，避免 WMI 冷启动在繁忙主机上超过探测预算）；Linux 读取 `/proc/<pid>/stat` 与 `/proc/uptime`；其它 POSIX 平台用 `ps -o lstart= -p <pid>`。探测仅在标记 pid 存活且不是本进程时执行，使用 5 秒超时与 4 KiB 输出上限；调用失败不得中断锁获取，只能回落到保守存活判断。
- **FR-HOST-08（宿主启动非致命降级，v0.9.90 闭环）**：DSH 会把插件 `apply()` 的 reject 当作 fatal load failure，导致整个桌面应用无法启动。`packages/core/src/index.ts` 的 `apply()` 仅捕获 `E_STATE_LOCKED`：记录不含敏感值的告警并返回成功，让宿主继续启动；`envCore` 保持未初始化，后续工具调用与面板请求统一返回 `E_STATE_LOCKED`（fail-closed，不提供读/写半可用状态）。其它初始化错误（如状态文档损坏、journal 断号）仍原样抛出，不掩盖真实损坏。
- **FR-UX-03（多窗口提示与诊断回执，v0.9.90 闭环）**：错误消息保留持有者 pid、启动时间与标记路径，提示关闭另一个 DSH 窗口并在确认进程退出后删除标记；真实故障复盘：崩溃日志 `crash-2026-12-22T16-00-03-619Z-host.log` 显示旧标记 `pid=48948, startedAt=2026-12-22T12:09:31.507Z` 在系统重启复用后被 `ZFGameBrowser.exe`（创建于 14:42:37Z）占用，旧实现仅用 `process.kill(pid, 0)` 判活而误判为活锁，`EnvService.init` 抛出 `E_STATE_LOCKED` 使宿主 fatal；修复后同一真实记录在沙箱复现中可自动接管，陈旧标记已按 token 校验后清理。
- **FR-HOST-09（兼容与安全边界，v0.9.90 闭环）**：不新增宿主 API、工具（仍 44）、工具 schema、错误码、诊断码、持久化格式或配置项；`engines.dsh` 保持下限-only `>=0.2.3-alpha.2`、不限制上界。`apply()` 只捕获 `E_STATE_LOCKED`，不放宽 `assertHostContract` 或其它初始化错误；探测命令不含用户输入（pid 为整数），不读取/输出环境变量或密钥；不改变 `singleWriter:false` 与 `deps.store` 逃生口语义。

## 附录 V：v0.9.89 用户环境变量 PATH 实时生效需求增补（R36）

- **FR-PATH-01（用户/系统 PATH 写后实时生效，v0.9.89 闭环）**：当 `user` 或 `sys` 作用域的 PATH 经写前门禁、快照、Provider 写入、回读校验与失败回滚全部成功后，插件必须把本次变更增量同步到当前 DSH 进程的 `process.env.PATH`，使模型 Shell（`dsh-pwsh-local`/`dsh-bash-local`）与后续子进程无需重启即可继承新 PATH。同步必须满足：① 只写 PATH 键，不触碰其他变量、密钥或 `DSH_*`；② 不整体重建宿主 PATH，保留 launcher 注入项、另一作用域与未知段；③ 仅由显式传入 `hostEnv` 的插件 `apply()` 启用（库调用与单测默认不触碰真实进程环境）；④ OS 写入失败、回滚或异常时不得修改宿主环境，同步异常只降级为 `livePath.reason="apply-failed"` 告警。
- **FR-PATH-02（增量 PATH 规划算法与有界展开，v0.9.89 闭环）**：`packages/system/src/host-env.ts` 提供纯函数 `planHostPathSync`/`applyHostPathPlan`/`syncHostPath`。支持 Windows `%VAR%` 与 POSIX `$VAR`/`${VAR}` 有界展开（最多 8 轮、结果上限 65536 字符）；Windows 识别 `%PATH%`、POSIX 识别 `$PATH`/`${PATH}` 锚点决定前置/后置，缺省时 Windows `user` 追加、`sys` 前置、POSIX 追加；未解析变量段跳过并产生告警。删除依据 prior/next 计数差，Windows `user`/POSIX 从尾部、`sys` 从头部扫描，必须保护系统关键 PATH 段（`%SystemRoot%`/`C:\Windows`/`/usr/bin` 等）、另一作用域仍提供的段，并去重；可补回宿主缺失但 OS 已存在的旧段。报告仅含 `{updated, added, removed, reason?, warnings?}` 计数与稳定 reason，不泄露具体路径值。
- **FR-PATH-03（OS 已一致时的补缺与同步链路透传，v0.9.89 闭环）**：`EnvSystemService.reconcileHostPath(scope)` 读取当前 OS PATH，以空 before 补缺方式同步到宿主进程，不写 OS；`syncSystemScope` 在本次请求了有效 PATH 且 OS 无需写入（已一致或合并告警）时调用它，使 DSH 启动早于 OS 修改的过期 PATH 也能补回。`SystemWriteReport`、`SystemRestoreReport` 与 `ScopeSyncResult` 新增可选 `livePath`；`SystemTarget` 新增可选 `reconcileHostPath?`，保持旧目标与旧宿主能力探测的结构化降级。PATH 删除仍只从插件作用域 detach、不清空 OS PATH（R23 边界不变）；历史真实 `HKCU\Environment\Path` 缺失不自动还原。
- **FR-UX-02（边界说明与完成提示，v0.9.89 闭环）**：`PATH_INJECTION_BOUNDARY.allowed` 保持 `false`（针对 `ctx.shellEnv`，仍拒绝 PATH），仅更新 `options[0]` 说明“校验写入后增量同步当前 DSH 进程 PATH，无需等待重启”；终端页 `terminal.path.reason/opt1` 中英文同步；`env_apply` 计划完成 Toast 展示“已同步当前 DSH 进程 PATH”（`plan.committed`/`plan.livePathSynced` i18n 键，中英双语）与最多 2 条告警，不新增工具、不改工具 schema。
- **FR-HOST-07（宿主能力复核与兼容边界，v0.9.89 闭环）**：复核 DSH 0.3.0-rc.4 源码：模型 Shell 工具每次把 `ctx.shellEnv.collect(exec)` 作为 `dshEnv`（仅允许 `DSH_[A-Z][A-Z0-9_]*`，PATH 被拒）；`dsh-app-boot` 的 `.env` 禁止名单含 PATH；`dsh-pwsh-local`/`dsh-bash-local` 合并 `scrubbedParentEnv()` + `spec.env` + `spec.dshEnv`，`dsh-subprocess` 每次 spawn 从 `process.env` 复制并保留普通 PATH；`dsh-launch-environment` 是不可变启动快照；宿主没有更新 `process.env` 的官方 API，`app.relaunch()` 继承当前 `process.env`。因此插件不调用宿主内部 API、不注入 `.env`、不绕过 `ctx.shellEnv`，仅维护自身宿主进程的 PATH。`engines.dsh` 保持仅下限 `>=0.2.3-alpha.2`、不限制宿主上界；无新增错误码、诊断码、持久化格式或宿主依赖。

## 附录 X：v0.9.91 统一诊断日志、失败审计、健康检查与错误追踪（R39）

- **FR-OBS-01（统一诊断与有界资源，v0.9.91 闭环）**：`packages/core/src/diagnostics.ts` 提供 `CoreDiagnostics` 与 `FileDiagnosticSink`：内存环形缓冲日志 200 条、失败 50 条、错误 10 条，异步待写队列 200 条（溢出计入 `dropped`）；落盘到 `<dataDir>/logs/plugin-YYYY-MM-DD.ndjson`（初始化成功后裁剪保留最新 7 个日文件）与 `<dataDir>/audit/failures-YYYY-MM.ndjson`。所有落盘为尽力追加：写入失败记录到有界错误环并按 1s–60s 指数退避重试（timer `unref()`），不向业务调用抛错，`dispose()` 清理计时器且仅等待在途写入，不拖住宿主 teardown。
- **FR-OBS-02（失败审计与 traceId 闭环，v0.9.91 闭环）**：工具包装器、HTTP 路由、运行时后台任务与核心生命周期失败统一写入失败审计，仅含 `ts/traceId/source/op/code/message/scope/keys`（键名去重、最多 20 个，绝不接受变量值）。`traceId` 优先复用宿主 `exec.callId` 并校验格式，否则生成 16 位小写十六进制；`EnvError` 以幂等方式合并 `details.traceId`（保留 code/message/cause/details）；错误响应、健康检查、失败审计、诊断日志与反馈诊断文本使用同一 trace 语义；同一错误经工具到 HTTP 不重复记录。
- **FR-OBS-03（健康检查与降级语义，v0.9.91 闭环）**：`EnvService.healthSnapshot()` 返回 `status: ok|degraded|locked`、`state: starting|ready|locked|failed`、`ready/warnings/error/auditArchive/diagnostics`；`E_STATE_LOCKED` 保持 `locked`，其它初始化失败为 `failed` 且状态 `degraded`，审计归档未恢复/pending/错误或诊断落盘错误时降级。`EnvRuntimeService.healthSnapshot()` 返回任务计数与脱敏后的持久化告警。`/api/dsh-env/health` 保留旧字段并增量返回健康/诊断摘要（HTTP 200、顶层 `ok:true`）；host 能力探测失败只返回通用告警并写脱敏诊断，不向 HTTP body 泄漏原始错误；旧 core/runtime/test double 缺少可选方法时结构化降级。
- **FR-OBS-04（诊断脱敏与文件权限，v0.9.91 闭环）**：诊断文本先按码点去除/折叠控制字符与换行并截断，先脱敏 `Bearer <token>`，再脱敏 `authorization/token/secret/password/passwd/api_key/access_key/cookie/credential` 的 `key[:=]value` 形态；`FileDiagnosticSink` 路径逐段校验白名单防目录穿越，新文件 `0600`、父目录 `0700`，`durable` 选项支持 fsync。显式注入 store 的测试/自定义后端默认不落盘诊断，真实宿主服务默认启用，可用 `persistDiagnostics:true` 显式开启。
- **FR-OBS-05（工具、运行时与 UI 诊断体验，v0.9.91 闭环）**：`env_diagnose` 在保持原返回 schema 的前提下增量提供可选 `health`/`failures`/`logs`；`RuntimeJobView.logTail` 最多 24 行 × 300 字符（进度/失败/取消追加并脱敏截断，恢复与外部同步同样校验截断）；反馈弹窗异步读取 `/health` 展示健康摘要，诊断文本仅追加 `Health` 与 `Last error: <code>, trace <id>` 行，不复制原始错误或敏感值。
- **FR-HOST-10（兼容与安全边界，v0.9.91 闭环）**：不新增工具/schema/错误码/诊断码/持久化状态字段/配置项；`engines.dsh` 保持下限-only `>=0.2.3-alpha.2`、不限制宿主上界；核心 disposer 仍为同步且不新增阻塞性异步 I/O；诊断流与状态 journal/audit 归档分离，不影响快照/日志段语义。

## 附录 Y：v0.9.92 诊断脱敏、失败审计保留与运行时卸载生命周期闭环（R40）

- **FR-OBS-06（复合密钥名与结构化凭据脱敏，v0.9.92 闭环）**：`sanitizeDiagnosticText` 除原有精确敏感键外，必须覆盖真实环境常见的带前缀/复合密钥名（如 `GITHUB_TOKEN`、`OPENAI_API_KEY`、`client_secret`、`access_token`、`AWS_SECRET_ACCESS_KEY`、`AWS_ACCESS_KEY_ID`、`SECRET_KEY`、`MY_PASSWORD`、`X-API-Key`）、JSON 引号键（`"password": "..."`）、短 `Bearer` 令牌（`Authorization: Bearer abc` 等不足 8 字符的令牌也不得泄露）与 URL 内嵌凭据（`scheme://user:pass@host` 脱敏为 `scheme://[redacted]@host`）。复合键名以整个标识符左边界约束，不得误伤普通单词（如 `monkey=banana`）；脱敏后保留键名以便排障，值一律替换为 `[redacted]`；诊断日志、失败审计、运行时 `logTail`、HTTP 失败字段与持久化告警共用同一实现。
- **FR-OBS-07（失败审计月度保留上限，v0.9.92 闭环）**：`CoreDiagnostics.pruneFailures(keep = 12)` 仅匹配 `audit/failures-YYYY-MM.ndjson`，按月份升序删除最旧文件以保留最新 `keep` 份（`keep` 下限 1），非审计文件与其它目录不受影响；`EnvService.init()` 就绪后与 `pruneLogs()` 一并异步调用，不阻塞就绪；裁剪失败进入有界失败错误环（`audit/failures-prune`，消息受同一脱敏/截断约束），不向业务或健康检查抛错。更早月份由运维归档，不再无界增长。
- **FR-RT-30（运行时服务卸载生命周期与持久化收敛，v0.9.92 闭环）**：`RuntimeJobs.shutdown(reason)` 必须中止并标记本进程拥有的运行中任务为 `interrupted`（错误码 `E_JOB_INTERRUPTED`，清空进度，logTail 追加脱敏的 `interrupted: <reason>`），迟到的成功/失败结算仅在 `status === "running"` 时才可改写状态，不得覆盖 `interrupted`/`killed`，也不得触发失败审计；恢复的外来任务不受影响。`EnvRuntimeService.dispose()` 幂等且同步：置 `disposed`、取消保存重试计时器、调用 `jobs.shutdown("plugin unloaded")`，之后 `saveDoc()` 以 `E_ABORTED` 拒绝写入；`packages/runtime/src/index.ts` 通过 `ctx.effect` 绑定插件纤维清理，避免热重载后旧实例覆盖新实例 `runtime.json`。持久化写入/改名失败必须清理 `.tmp-*` 临时文件；损坏 `runtime.json` 时 `loaded` 拒绝不得产生 `unhandledRejection`，首个等待方仍收到原始 `SyntaxError`。
- **FR-PROJ-12（项目文件 `[env]` 原型安全与合法键支持，v0.9.92 闭环）**：`parseProjectFile` 内部使用空原型映射判重与写入，使 `constructor`/`toString`/`hasOwnProperty`/`__proto__` 等合法 POSIX 环境变量名可正常解析、不被误报 duplicate、不被静默丢弃；返回的 `env` 为普通对象且字面 `__proto__` 作为自有数据属性保留，不改变 `Object.prototype`、不产生原型污染；真实重复键（含上述名称）仍以 `E_VALUE_INVALID` 拒绝。
- **FR-HOST-11（兼容与安全边界，v0.9.92 闭环）**：不新增工具（仍 44）、工具 schema、错误码、诊断码、状态持久化字段、配置项或 UI/i18n 改动；`engines.dsh` 保持 `>=0.2.3-alpha.2` 下限-only、不限制宿主上界；脱敏仅增强日志/审计可读性与安全性，不改变诊断文件路径与 NDJSON 字段；v0.9.92 仅按分支规范推送/合并，不发布 npm/GitHub Release/tag。

## 附录 Z：v0.9.93 模块边界拆分、文件规模门禁与运行时缓存释放（R41）

- **FR-ARCH-01（职责边界与模块拆分，v0.9.93 闭环）**：`packages/runtime/src/service.ts` 必须把配置 Schema、默认运行时、配置三方合并/冲突解析拆至 `config.ts`，把跨平台常量与进程探测工具拆至 `platform.ts`；`packages/client/src/index.ts` 只保留配置、兼容导出与 `apply()`，HTTP、视图、路由、结构接口、版本与配置分别落在 `http.ts`/`views.ts`/`routes.ts`/`faces.ts`/`meta.ts`/`config.ts`；`packages/tools/src/env-tools.ts` 的共享支撑函数与项目/vault 工具分别拆至 `env-tool-support.ts`/`env-project-vault-tools.ts`。拆分必须保留原模块导出面与既有导入路径，工具数量（44）、名称、顺序与参数 schema 不变，面板行为与 HTTP 路由契约不变。
- **FR-ARCH-02（文件规模回归门禁，v0.9.93 闭环）**：`scripts/check-file-sizes.mjs`（`pnpm size:check`）对 `packages/*/src/**/*.ts(x)` 统计物理行数并纳入 `pnpm gate`；默认预算 1400 行，超限必须沿职责边界拆分模块；`runtime/src/service.ts` 与 `core/src/service.ts` 作为有状态编排器登记过渡基线（只减不增，调整须在设计与审计文档记录理由）；`--report` 提供 Top 15 与基线余量；构建产物 `packages/client/client.js`、测试文件、`node_modules`/`lib`/`coverage` 不纳入守卫。
- **FR-RT-31（运行时卸载缓存释放，v0.9.93 闭环）**：`EnvRuntimeService.dispose()` 除幂等置 disposed、取消保存重试计时器与 `jobs.shutdown("plugin unloaded")` 外，必须同步清空 `adapterCache`/`rootCache`/`installedCache`/`locationCache`/`versionPathCache`/`indexCache`/`indexInflight`/`sourceHealth` 等读侧缓存，防止热重载/卸载后旧实例继续持有探针、安装目录、索引与健康记录；自清理的串行锁队列不在 dispose 时破坏。
- **FR-HOST-12（兼容与安全边界，v0.9.93 闭环）**：不新增工具（仍 44）、工具 schema、错误码、诊断码、状态持久化字段、配置项或 UI/i18n；不改变宿主安全/性能/渲染边界，不新增宿主内部 API 依赖；`engines.dsh` 保持 `>=0.2.3-alpha.2` 下限-only、不限制宿主上界；`scripts/check-doc-numbers.mjs` 的 `TOOL_NAMES` 白名单校验随模块拆分同步指向 `packages/client/src/http.ts`；v0.9.93 仅按分支规范推送/合并，不发布 npm/GitHub Release/tag。

## 附录 AA：v0.9.94 模块边界二阶段拆分与规模预算收紧（R42）

- **FR-ARCH-03（运行时读侧领域拆分，v0.9.94 闭环）**：`packages/runtime/src/service.ts` 的来源索引缓存/在途去重/来源健康与延迟评分必须收敛到 `source-index.ts` 的 `SourceIndexStore`（通过 `SourceIndexHost` 注入配置、文档、锁与保存回调），来源输入校验规范化落在 `source-validation.ts`，PATH 激活分段纯计算落在 `activation-path.ts`，下载错误分类落在 `download-errors.ts`，归档安全校验与解压落在 `archive.ts`；`download.ts` 继续 re-export 既有归档/错误符号保持兼容，`service.ts` 通过委托调用保持行为与公共导出不变。
- **FR-ARCH-04（服务契约与工具装配拆分，v0.9.94 闭环）**：`packages/core/src/service.ts` 与 `packages/system/src/service.ts` 将 `Config` 接口/Schema 与公共依赖/视图/报告类型迁至各自 `service-contract.ts` 并在原入口显式 re-export；`packages/tools/src/runtime-tools.ts` 与 `env-tools.ts` 只保留工具装配顺序，25 个运行时工具与 19 个环境工具按领域落在 `runtime-tools-{common,install,path,registry}.ts` 与 `env-{core,mutation,audit}-tools.ts`，工具名称、顺序与参数 schema 严格不变。
- **FR-ARCH-05（客户端外壳拆分，v0.9.94 闭环）**：`packages/client/src/client/app.ts` 只保留状态、动作与页面路由选择，header/操作区/tabs/错误与冲突面板/作用域条/页面容器/全部 modal/Toast 外壳渲染迁至 `app-shell.ts`；`packages/client/client.js` 由构建确定性重建并保持行为与首屏性能不退化。
- **FR-ARCH-06（规模预算收紧，v0.9.94 闭环）**：`scripts/check-file-sizes.mjs` 默认预算由 1400 行收紧为 1100 行；过渡基线 `runtime/src/service.ts` 4000、`core/src/service.ts` 2850，只减不增；新增/拆分模块必须落入清晰领域边界且不得通过注释、生成文件或移动逻辑规避预算；`--report` 继续输出 132 个源码文件 Top 15 与基线余量。
- **FR-HOST-13（兼容与安全边界，v0.9.94 闭环）**：不新增工具（仍 44）、工具 schema、错误码、诊断码、状态持久化字段、配置项或 UI/i18n；不改变宿主安全/性能/渲染边界与 `engines.dsh` 下限-only 无上界策略；`SourceIndexStore` 保持 TTL、in-flight 去重、manifest sequence 防重放、来源健康/EMA/评分/延迟探测与 `dispose()` 释放语义；v0.9.94 仅按分支规范推送/合并，不发布 npm/GitHub Release/tag。
## 附录 AB：v0.9.95 全仓 500 行标准拆分与兼容收口（R43）

- **FR-ARCH-07（服务门面与领域模块拆分，v0.9.95 闭环）**：`packages/runtime/src/service.ts`（3991→75 行）只保留薄门面与委托装配，拆为 `service-base.ts`（生命周期/状态）、`service-api.ts`（公共方法声明）及 persistence/config/sources/versions/updates/install/jobs/activation/path-activation/path-settings/path-scan/runtime-detect/lock 领域模块；`sources.ts`、`signature.ts`、`download.ts`、`config.ts`、`version-files.ts`、`types.ts`、`pathprobe.ts`、`adapters.ts` 按解析、格式、签名、传输、配置、类型与适配器职责继续拆分并保留原入口兼容导出。`core/src/service.ts`（2842→62）与 `system/src/service.ts`（921→57）同样收敛为薄门面 + 领域模块；`store.ts`/`diagnostics.ts`/`snapshot.ts`/`safety.ts`/`posix.ts`/`terminal.ts` 按规范化、格式化、编解码、存储、校验与 profile 职责拆分。
- **FR-ARCH-08（工具与客户端全量拆分，v0.9.95 闭环）**：`tools/src/env-tool-support.ts`/`env-core-tools.ts`/`runtime-tools-registry.ts` 拆出参数校验模块、单领域工具模块与装配 barrel，44 工具名称/顺序/schema 不变；`packages/client` 17 个超过 500 行的源码文件全部按视图、动作、弹层、hook、词表与反馈流职责拆分，兼容 re-export/组合顺序与原 DOM 结构保持不变，`client.js` 由构建确定性重建。
- **FR-ARCH-09（500 行单文件预算与零基线，v0.9.95 闭环）**：`scripts/check-file-sizes.mjs` 默认预算由 1100 行收紧为 500 行并移除 runtime/core `service.ts` 过渡基线；全部 243 个源码文件通过（最大 `packages/client/src/client/pages/overview.ts` 496 行），不通过注释、生成文件或跨模块移动规避预算；脚本与 `pnpm size:check` 继续作为 `pnpm gate` 强制门禁。
- **FR-ARCH-10（兼容、测试与门禁收口，v0.9.95 闭环）**：新增 4 个包 7 例架构回归测试锁定门面委托完整性、diagnostics/store/snapshot/POSIX/views/runtime-sources 兼容导出同一性与 i18n/text 汇编顺序；清理拆分遗留的未使用导入/参数与门面声明合并告警，五包 `vp check` 0 error / 0 warning；总测试 1417 例 / 118 文件，覆盖率与沙箱/真机/打包/PATH 热传播回执见测试报告 §2.113。
- **FR-HOST-14（宿主兼容与安全边界，v0.9.95 闭环）**：不新增工具（仍 44）、工具 schema、错误码、诊断码、状态持久化字段、配置项或 UI/i18n；不改变宿主安全/性能/渲染边界与 `engines.dsh` 下限-only 无上界策略；`EnvRuntimeService.dispose()` 幂等与缓存释放语义不变；v0.9.95 仅按分支规范推送/合并，不发布 npm/GitHub Release/tag。

## 附录 AC：v0.9.96 手写测试与脚本统一 500 行拆分（R44）

- **FR-ARCH-11（测试与脚本统一 500 行预算，v0.9.96 闭环）**：单文件 500 行预算从 `packages/*/src` 扩展到 `packages/*/test` 与 `scripts`，`scripts/check-file-sizes.mjs` 扫描全部 434 个手写文件（243 源码 + 160 测试/support + 31 脚本），统一预算 500 行、零基线；最大 498 行（`packages/runtime/test/runtime-lock.test.ts`）。
- **FR-ARCH-12（测试按领域与阶段拆分，v0.9.96 闭环）**：18 个超限测试文件拆为 33 个新测试文件（总 151 个测试文件），抽取 9 个非 `.test.ts` 共享 fixture/support 模块（client 2、runtime 3、system 1、tools 3）；原测试名称、断言、用例数（1417）不变，共享资源清理保持原路径；修复拆分中的导入/引用/括号问题，恢复既有 `project-watch.test.ts` 并将拆分 watcher 用例落在 `project-file-watch.test.ts`。
- **FR-ARCH-13（E2E 与基准脚本模块化，v0.9.96 闭环）**：`scripts/e2e-sandbox.mjs` 1451 行拆为入口 + 6 个支撑/步骤模块，`scripts/first-screen.mjs` 521 行拆为入口 + `first-screen-helpers.mjs`；检查点顺序、数量与结果协议保持不变，脚本总数 24→31。
- **FR-COMPAT-17（兼容、质量与安全边界，v0.9.96 闭环）**：无新增工具（仍 44）/schema/错误码/诊断码/持久化字段/配置项/UI-i18n；公共导出、HTTP 路由、UI/宿主/持久化与 `dispose()` 语义不变；`engines.dsh` 保持 `>=0.2.3-alpha.2` 下限-only、无上界；五包 `vp check` 0 error / 0 warning，`pnpm gate` 与沙箱 97/97、工具卡片 17/17、首屏、真机 24/24、打包 4/4、PATH 热传播 6/6 全部通过；v0.9.96 仅按分支规范推送/合并，不发布 npm/GitHub Release/tag。

## 附录 AD：v0.9.97 版本请求解析、源序列边界与安装体验收口（R45）

- **FR-RT-32（版本请求解析契约，v0.9.97 闭环）**：`parseExactVersion(text)` 必须锚定完整 semver（可选 `v` 前缀、预发布与 build metadata）并只用于区分精确版本；`parseVersion` 保持命令输出/索引文本的宽松提取语义。原生安装对精确版本短路，其余版本请求（`^1.2.0`、`~1.2.0`、`>=1.2.0 <1.3.0`、`1.2.0 - 1.2.3`、`2.x`、`18`、`lts/latest/stable`）必须交给 `selectVersion` 在候选列表中按最高稳定版本解析；外部管理器回退内置下载同样只对严格精确版本短路，其余请求走 `selectVersion`；无法解析时沿用 `E_VERSION_NOT_FOUND`，不新增错误码。
- **FR-RT-33（精确版本接口收紧，v0.9.97 闭环）**：`runtime_use`、`runtime_remove`、`runtime_lock` 只接受精确版本（允许前后空白、`v` 前缀与 build metadata 归一化），范围符号（`^`/`~`/比较符/连字符）、通配与夹带文本（如 `foo-1.2.3`）必须返回 `E_VERSION_NOT_FOUND`，禁止静默截取首个 semver 后误切换/误删/误锁；`lockVersion` 不再在解析前按 adapter kind 分支。
- **FR-SRC-08（manifest 序列清理边界，v0.9.97 闭环）**：`SourceIndexStore.forgetSequences(runtimeId, sourceId?)` 删除 `indexSequences` 时，带 `sourceId` 必须匹配 `${runtimeId}|${sourceId}|`，不带时匹配 `${runtimeId}|`；source id 前缀关系（`foo` 与 `foobar`）不得造成误删，其他源与已接受序号的重放保护必须保持；所有删除仍经既有 `host.lock`/`saveDocument` 串行落盘。
- **FR-UI-05（安装弹窗范围与预发布体验，v0.9.97 闭环）**：安装弹窗文案与占位符必须说明精确版本与范围示例（`24.x`、`>=20 <22`、`^20.0.0`、`~20.11.0`、`lts/latest/stable`），空输入校验文案为“请输入版本号或版本范围”；新增“包含预发布版本”复选框，勾选后以 `runtime_versions({ runtimeId, prerelease: true })` 重新查询；候选 chip 通过纯函数 `installVersionTags` 展示 LTS codename/flag、非 `latest` channel 与预发布标签；新增中文文案必须补齐英文词典，不新增 API 字段/持久化字段。
- **FR-TEST-07（覆盖率棘轮与测试确定性，v0.9.97 闭环）**：`scripts/check-doc-numbers.mjs` 必须解析五包 `vite.config.ts` 覆盖率阈值并校验不低于 90/85/90/90（语句/分支/函数/行），且与测试报告的“覆盖率阈值（语句/分支/函数/行）”登记行逐项一致；`change-feed-waiters.test.ts` 的时基用例使用 fake timers 与注入 `statFile` 驱动，不依赖真实 sleep，避免并行覆盖率负载抖动；单文件 500 行预算覆盖 src/test/scripts 保持零基线。
- **FR-COMPAT-18（发布、兼容与安全边界，v0.9.97 闭环）**：不新增工具（仍 44）/schema/错误码/诊断码/持久化字段/配置项；公共导出、HTTP 路由、UI 其余行为、宿主安全/性能/渲染边界与 `dispose()` 幂等/缓存释放语义不变；`engines.dsh` 保持 `>=0.2.3-alpha.2` 下限-only、无上界；测试通过后按发布流程推送 `v0.9.97` tag，触发 GitHub Release 与 npm 发布并在发布后校验可见性。
