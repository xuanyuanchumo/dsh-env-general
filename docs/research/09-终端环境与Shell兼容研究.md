# 09 终端环境与 Shell 兼容研究（v0.9.70）

- 研究日期：2026-12-18
- 研究对象：DSH 宿主提供的模型 shell、交互终端与子进程环境边界，以及本项目在 Windows / POSIX 上维护和读取的终端环境
- 证据来源：`@deepseek-ai/dsh-shell-env`、`dsh-pwsh-local`、`dsh-bash-local`、`dsh-terminal-bash`、`dsh-subprocess`（0.2.3-alpha.4 / 0.3.0-rc.2 安装包源码与 README）；本机 Windows 11 终端与配置文件

## 1. 宿主终端启动链（事实）

| 宿主能力 | 启动方式 | 是否读取用户 rc/profile | 关键环境处理 |
| --- | --- | --- | --- |
| 模型 shell（PowerShell）`dsh-pwsh-local` | 每次调用新起 `pwsh -NoLogo -NoProfile -NonInteractive -Command <cmd>` | 否 | 解析顺序为显式 `pwshPath` → 已知安装路径 → `PATH` → Windows PowerShell 5.1 兜底；覆盖 `NO_COLOR=1`、`PAGER=cat`、`GIT_PAGER=cat`；固定 UTF-8 输出 |
| 模型 shell（bash）`dsh-bash-local` | 仅 POSIX；每次新起 `bash -c <cmd>` | 否 | 默认 `NO_COLOR=1`、`TERM=dumb`、`PAGER=cat`、`GIT_PAGER=cat` |
| 交互 PTY 终端 `dsh-terminal-bash` | bash 默认 `--noprofile --norc -i`；pwsh 默认 `-NoLogo -NoProfile` | 否 | 由宿主显式配置才改变启动参数 |
| 子进程环境 `dsh-subprocess` | `scrubbedParentEnv()` 先丢弃继承的 `DSH_*` 与名称匹配 `KEY/PASSWORD/SECRET/TOKEN` 的键 | — | 合并顺序：清洗后的父环境 → 调用方 `env` → `dshEnv` |
| 环境贡献者 `dsh-shell-env` | 插件注册全大写 `DSH_*` 键并声明完整键集合与描述 | — | 内置 `DSH_HOME`、`DSH_SHELL`、`DSH_SESSION_ID`、`DSH_PROFILE`、`DSH_PROFILE_DIR`、`DSH_INSTALL_DIR`、`DSH_NODE_EXECUTABLE` 为保留键；`collect()` 同步返回冻结快照 |

结论：

1. DSH 模型 shell 与交互 PTY 都是 **profile-free 的干净启动**，不会读取注册表/profile 里的变量，只继承宿主进程启动时的清洗环境（含 `PATH`）、单次调用 `env` 以及 `dshEnv`。
2. 本项目写入注册表或 shell profile 对 **之后新启动的独立终端** 与 **重启后的宿主进程** 生效；宿主不会热更新正在运行的 `process.env`。R36（v0.9.89）起，插件在 OS PATH 经门禁写入并回读校验成功后，主动**增量同步当前 DSH 进程的 `process.env.PATH`**（仅 PATH，见 §7），因此当前 DSH 内 profile-free 的模型 Shell 与后续子进程无需重启即可继承新 PATH。
3. 本项目管理的 `DSH_NODE_HOME` 等 `DSH_*` 变量若由子进程继承，会被 `dsh-subprocess` 清洗掉；`ctx.shellEnv` 贡献者只能注册 `DSH_*` 键，无法注入 `PATH` 或其他前缀。v0.9.70 已通过该官方通道注入受管 `DSH_*` 安装根（见 §5），但 `PATH` 仍不可经 `ctx.shellEnv` 注入，宿主仍是 `PATH` 命名空间的权威。
4. 依赖宿主 shell 自动看到插件所有变量的能力（例如切换后当前模型 Shell 立即看到任意用户变量）不在 `profile-free` 契约内；R36 起 PATH 由插件受控同步到当前 DSH 进程立即生效，其他用户变量仍需新开终端、重启宿主或由项目/会话层在工具调用时显式注入。

## 2. 本机终端面（事实）

- Windows PowerShell 7：`C:\Program Files\PowerShell\7\pwsh.exe`。
- Windows PowerShell 5.1：`C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe`。
- Git Bash：`D:\Git\bin\bash.exe`、`D:\Git\usr\bin\bash.exe`、`D:\Git\bin\sh.exe`；`System32\bash.exe` 为 WSL 入口，本机 `wsl -l -q` 仅有 `docker-desktop`。
- cmd.exe：不主动读取 profile，启动时继承父进程环境与注册表；注册表写入后由 `WM_SETTINGCHANGE` 广播通知新进程。
- PowerShell profile 候选：`Documents`、`OneDrive\Documents`、`USERPROFILE\Documents` 下的 `WindowsPowerShell\profile.ps1`、`WindowsPowerShell\Microsoft.PowerShell_profile.ps1`、`PowerShell\profile.ps1`、`PowerShell\Microsoft.PowerShell_profile.ps1`。
- POSIX shell 启动文件：登录 shell 读取 `~/.profile`（存在时可能改读 `~/.bash_profile`/`~/.bash_login`/`~/.zprofile`）；交互非登录 bash 读取 `~/.bashrc`；zsh 读取 `~/.zshrc`；fish 读取 `~/.config/fish/config.fish`。

## 3. 缺口与实现决策（v0.9.69）

| 缺口 | 旧行为 | 新实现 | 取舍与边界 |
| --- | --- | --- | --- |
| Windows `shell` 域不可用 | Windows 的 `capabilities().reads` 只有 `user/sys/volatile`，shell 域返回“无等价配置域” | Windows 也可读 `shell` 域：静态解析 Git Bash rc 与 PowerShell 5.1/7 profile；只读、按文件顺序覆盖、pwsh 7 最后胜出 | 注册表仍是 Windows 写入权威；不写 PowerShell profile，避免与用户手工配置和注册表双写冲突 |
| POSIX 只维护 `~/.profile` | 只写 `~/.profile`，交互非登录 shell 与其他登录 shell 可能读不到 | `~/.profile` 始终写；对 **已存在** 的 `.bash_profile`、`.bash_login`、`.bashrc`、`.zprofile`、`.zshrc`、`.config/fish/config.fish` 同步受管块 | 不新建原本不存在的 rc 文件，避免改变用户 shell 启动链；已有文件保留块外文本与权限 |
| fish 语法 | 仅 POSIX `export`/单引号 | 新增 fish 方言：`set -gx K value`；PATH 使用 `$VAR` 双引号拼接；字面量单引号转义；读取端可反向解码引号、转义与 `{ $VAR }` 形式 | 本机未安装 fish，语法由单测与往返用例验证，尚未真机执行 fish |
| Windows shell 采样 | Windows 直接拒绝 | 支持 PowerShell 采样：`-NoLogo -NoProfile -NonInteractive -Command` 输出 UTF-8 NUL 分隔 `KEY=VALUE`；`login` 模式省略 `-NoProfile`；最小化子环境 | 默认仍关闭；仅显式 `sampleShell: true` 才执行 |
| Windows 采样 shell 解析 | 只查 POSIX 绝对路径 | 按 `ProgramFiles` 下 PowerShell 7 / 7-preview / x86 与系统 Windows PowerShell 顺序解析；POSIX 仍只用绝对候选且不读 `PATH` | 不新增 `pwsh` 以外的任意命令执行面 |
| 默认读取域 | `env_os` 在 Windows 默认不读 shell | 默认域跟随宿主 `capabilities().reads`，Windows 为 `user+sys+volatile+shell`，POSIX 为 `user+shell` | 用户仍可用 `domains` 参数缩小集合 |
| 外部取消错误分类 | 等待响应头期间外部 abort 被包装为 `E_NETWORK` | 外部取消统一为 `E_ABORTED`（请求头与响应体阶段一致） | 停滞超时仍为 `E_NETWORK` 的 `download stalled` |

## 4. 验证与剩余边界

- 单测/覆盖率：`system` 126 例（新增跨 shell profile、PowerShell 解析、Windows shell 域、最小环境、采样与域接线用例），`tools` 102 例（默认域与 shell 行）。
- 真机：Git Bash 实际 source 含受管块的 `.profile`/`.bashrc`/`.zshrc`，导出值正确；PowerShell 采样在本机返回 PATH；`verify:real` 22/22（新增 Windows shell 域与 PowerShell 采样两项，inventory 4/4 域）；`pnpm gate`、沙箱 80/80、工具卡片 17/17、真实配置 11/11、单包 npm 打包装配 4/4、首屏 `errors=0` 全部通过。
- 观察到的 PATH 差异：本机 `NVM_HOME=D:\JetBrains\nvm` 存在，但当前终端 PATH 只有 `D:\JetBrains\nodejs` 符号链接、没有 `D:\JetBrains\nvm`；因此 `nvm` 适配器自动探测退回 native，显式把 nvm 目录加入 PATH 后恢复 nvm/auto。这印证了不同终端启动链继承的 PATH 会直接改变运行时探测结果。
- 剩余边界：fish 未安装，未做真机 source 验证；`ctx.shellEnv` 贡献者在 v0.9.70 已实现（仅 `DSH_*`，同步快照与冲突降级见 §5），`PATH` 仍不可经 `ctx.shellEnv` 注入；宿主不读取 profile 的启动模式不会因插件写 OS 而由宿主热更新；R36 起插件在写 OS PATH 校验成功后增量同步当前 DSH 进程 PATH（见 §7）；Windows shell 域只读。
## 5. v0.9.70 PATH 不可注入研究、受管注入与宿主终端管理

### 5.1 为什么 PATH 不可注入（宿主源码取证）

| 宿主模块 | 事实 | 对 PATH 的含义 |
| --- | --- | --- |
| `dsh-shell-env` | `ShellEnvRegistry.register({ name, variables, resolve })` 要求变量键为全大写 `DSH_[A-Z0-9_]*`，并拒绝 `DSH_HOME/DSH_SHELL/DSH_SESSION_ID/DSH_PROFILE/DSH_PROFILE_DIR/DSH_INSTALL_DIR/DSH_NODE_EXECUTABLE` 保留键；`collect(execution)` 同步合并 builtins 与 contributors 并冻结返回 | 命名空间限制写死了 `DSH_*`，`PATH` 无法注册，也不存在任意前缀贡献者入口 |
| `dsh-tool-bash` / `dsh-tool-pwsh` | 模型 Shell 工具调用时只把 `ctx.shellEnv.collect(exec)` 作为 `dshEnv` 传给执行器，工具 schema 没有任意 `env` 参数 | 模型 Shell 的变量入口被收敛为受管 `dshEnv` 快照，插件没有可把 `PATH` 传入本次调用的官方通道 |
| `dsh-pwsh-local` / `dsh-bash-local` | 执行时合并 `{ ...ENV_OVERRIDES, ...spec.env, ...spec.dshEnv }`，并以 profile-free 参数启动 | 即使注册了同名键，`dshEnv` 也只能来自校验后的 `DSH_*`；启动仍不加载 profile |
| `dsh-subprocess` | `scrubbedParentEnv()` 清洗继承的 `DSH_*` 与 `KEY|PASSWORD|SECRET|TOKEN` 键，但保留普通 `PATH` | 进程级 `PATH` 来自宿主启动环境，子进程清洗不会把它替换成插件值 |
| `dsh-app-boot` | 启动 `.env` 加载禁止名单明确包含 `PATH`、`HOME`、`NODE_OPTIONS`、`LD_PRELOAD`、`PYTHONPATH` 等 | 也不能借启动 `.env` 注入 `PATH` |

结论：**管理状态显示允许注入**，指的是插件可以写 OS 用户/系统注册表、POSIX 受管块并维护“用户作用域 PATH 账本”（这些是操作系统/终端事实）；**模型 Shell 本次调用的环境注入**只允许 `ctx.shellEnv` 贡献的 `DSH_*` 受管快照，`PATH` 既不在命名空间内，也不在 `.env` 启动名单内，更不存在工具级 `env` 参数。因此“管理状态允许”与“PATH 不可注入”并不矛盾，而是两个不同层面的权限边界。

### 5.2 受管注入实现（`packages/tools/src/shell-env.ts`）

- 固定 9 个内置运行时映射（键名在注册时固定，不能动态增删）：`go→DSH_GO_HOME`、`gradle→DSH_GRADLE_HOME`、`java→DSH_JAVA_HOME`、`maven→DSH_MAVEN_HOME`、`node→DSH_NODE_HOME`、`npm→DSH_NPM_HOME`、`pnpm→DSH_PNPM_HOME`、`python→DSH_PYTHON_HOME`、`rust→DSH_RUST_HOME`。`JAVA_HOME` 等标准键不会也不能经该通道注入，统一用 `DSH_*` 镜像。
- `pickRuntimeShellEnv` 对每个族优先取运行时当前 `envKey`（因此用户把 Node 的 Home 变量改为 `NODE_HOME` 后仍能注入 `DSH_NODE_HOME`），回退固定 `DSH_*` 键；跳过 `secret`、`ref` 与空值；`report().declared` 返回全部声明项与已解析活动根，`values` 仅在启用且已注册时返回快照。
- `RuntimeShellEnvBridge` 注册 `dsh-env-general` 贡献者：`resolve()` 是宿主契约要求的同步函数，读取内存快照；快照在启动、`env/changed`、`runtime/activated`、`runtime/installed`、`runtime/removed`、`runtime/removed-family`、`runtime/path-settings` 事件与超过 1 秒 TTL 的读取时刷新（单飞、永不 reject）。错误记录在 `lastError`，保留旧快照。
- 降级：宿主无 `ctx.shellEnv` → `reason:"host_unavailable"`；注册冲突按错误文本归一为 `name_conflict`/`key_conflict`/`registration_failed`，插件其余功能不受影响；配置 `shellEnvContribution`（volatile，默认 `true`）关闭时 `resolve()` 返回 `{}` 且 `report().values` 为空。
- 生命周期：桥与 44 个工具注册在同一个 `ctx.effect` 中清理，dispose 后 `resolve()` 返回 `{}` 并释放贡献者与事件订阅。
- `PATH_INJECTION_BOUNDARY` 以结构化常量提供给 `env_terminal` 与终端页：`{ key:"PATH", allowed:false, namespace:"DSH_*", reasonCode:"host_managed_namespace", options:[...] }`，三条可行方式为：改 OS 用户/系统 PATH 或 POSIX 受管块（校验写入后插件增量同步当前 DSH 进程 PATH，无需等待重启）；在宿主设置中选择 Shell 可执行文件（若执行器暴露路径字段）；使用 `DSH_*` 受管变量提供运行时安装根。`ctx.shellEnv` 仍拒绝 PATH（v0.9.89 更新说明文案，见 §7）。

### 5.3 宿主设置写入与终端管理（`core/live-config`、`system/terminal`、`system/service`）

- `updateOwnVolatileSettings(ctx, patch)` 通过宿主 `ctx.settings.describe()/mutate(ns, ops, expectedRevision)` 持久化插件自身 volatile 字段；命名空间优先取 `ctx.fiber.entry.options.id`，缺失时从嵌套入口 id（如 `include:dsh-env-tools`）剥离父前缀。缺失服务/命名空间/空补丁/describe 失败/写入失败分别返回结构化 `reason`（`host_settings_unavailable`/`namespace_unavailable`/`namespace_not_exposed`/`settings_describe_failed`/`settings_write_failed`/`empty_patch`），`SETTINGS_CONFLICT` 时重新 describe 并重试一次，成功带 `reason:"revision_refreshed"`，再次失败返回 `settings_conflict` + `conflict:true`。
- `packages/system/src/terminal.ts` 只读盘点：`detectTerminalShells`（Windows：PowerShell 7/preview、Windows PowerShell 5.1、Git Bash（标准路径 + 从 PATH 目录中的 `git.exe` 推导根）、WSL bash、cmd；POSIX：bash/zsh/fish/sh/dash 与 `$SHELL`）只做 `access` 探测、不执行任何用户命令；`inspectTerminalProfiles` 返回启动文件分组/存在/可读/受管块键数，**永不返回值**；Windows 启动文件只读，POSIX `.profile` 即使不存在也列出为默认写入目标。
- `EnvSystemService.terminalInfo()` 返回平台、shells/profiles、`sampling:{enabled,mode,capable,shell}`、能力读写域、`profileWritable` 与可选 `error`；`sampleTerminal()` 仅在 `sampleShell:true` 时执行固定采样，只返回 `{ sampled, mode, shell, count, truncated, pathSegments }`，关闭时 `{ sampled:false, reason:"disabled", mode }`；`configureSampling({enabled,mode})` 经 `updateOwnVolatileSettings` 写 `sampleShell`/`shellSampleMode` 并在更新后 `invalidate()`。`shellSampleMode` 改为 volatile，与 `sampleShell` 一同在宿主 Settings 页可编辑。
- 工具：新增第 44 个工具 `env_terminal`（`action=read/sample/configure`）。`read` 返回 `{ action, terminal, hostShell:{ shellEnv, pathInjection } }`；`sample` 返回采样摘要与提示；`configure` 支持 `samplingEnabled`/`samplingMode`/`shellEnvContribution`，返回 `{ action, updated, results[], sampling, shellEnv }`，缺少配置项、非法 action 或 mode 抛 `E_VALUE_INVALID`。客户端 `callTool` 仅把 `action=configure` 视为写工具以清读缓存并唤醒订阅者。
- 面板：新增「终端」页签（`app.tab.terminal`，位于 PATH 后），包含 PATH 边界说明卡、宿主模型 Shell 环境卡（贡献者/命名空间/活动变量表/开关/失效降级提示）、Shell 采样卡（目标 Shell/开关/clean-login 模式/立即采样仅在三层就绪时可用/结果与失败态）、检测到的终端表与终端启动文件表（分组/路径/存在与可读/受管块键数/Windows 只读标注），支持 `onOpenSystemValues` 跳转变量页系统值；错误与探测失败分 banner 提示，配置成功清除旧采样结果，全部文案中英双语。
- 兼容与边界：宿主 `engines.dsh` 仍只声明下限 `>=0.2.3-alpha.2`，不限制上界；缺少 `ctx.shellEnv` 或 `ctx.settings` 时所有新能力降级为结构化原因且不影响其余 43 个既有工具与页面；Windows 终端启动文件保持只读；`PATH` 不可经 `ctx.shellEnv` 注入。R36 起经 OS 写入校验成功后可增量同步当前 DSH 进程 PATH（见 §7）。
## 6. v0.9.80 默认 `工具名_HOME` 与 `ctx.shellEnv` 固定 `DSH_*` 桥的关系

- 背景：R27 将内置族默认 Home 变量统一为 `工具名_HOME`（node `NODE_HOME`、npm `NPM_HOME`、pnpm `PNPM_HOME`、python `PYTHON_HOME`、go `GO_HOME`、rust `RUST_HOME`；java/maven/gradle 保持 `JAVA_HOME`/`MAVEN_HOME`/`GRADLE_HOME`），但宿主 `dsh-shell-env` 仍只允许 `DSH_*` 键（见 §5.1）。
- 两层职责：① OS/终端/项目环境与运行时激活写入的 Home 变量使用标准 `工具名_HOME` 名称（`runtime_use` 写 `spec.envKey`、`managedSegments` 清理旧 `DSH_*_HOME` PATH 引用、`normalizeDoc` 剪除冗余覆盖），方便用户在普通终端与 `.env` 中识别；② 宿主模型 Shell 的 `ctx.shellEnv` 桥（`packages/tools/src/shell-env.ts`）仍注册固定 9 个 `DSH_*` 键，`pickRuntimeShellEnv` 优先读取当前族 `envKey` 的受管值，因此标准默认名生效后模型 Shell 仍能通过 `DSH_*` 快照看到同一安装根。
- 终端行为不变：`dsh-pwsh-local`/`dsh-bash-local`/`dsh-terminal-bash` 仍是 profile-free 启动，不读取注册表/用户 profile；其他非 PATH 变量仍需新开终端或重启宿主生效。标准 `NODE_HOME`/`PYTHON_HOME` 等不落入宿主 `BOOTSTRAP_PREFIXES`（`DSH_`/`XDG_`/`DYLD_`/`BASH_FUNC_`），项目 `.env` 使用这些名称不会触发 `.env` bootstrap 拒绝（`PATH`/`HOME`/`NODE_OPTIONS` 等 `BOOTSTRAP_NAMES` 仍受限制）。
- `PATH` 仍不可经 `ctx.shellEnv` 注入，结论同 §5.1；无管理员路径与用户作用域边界见研究 10 §17；R36 的宿主进程 PATH 增量同步见 §7。

## 7. v0.9.89 用户 PATH 实时生效（R36）

- **根因**：模型 Shell 每次 profile-free 启动，仅以 `ctx.shellEnv.collect(exec)`（`DSH_*`）为 `dshEnv`；`dsh-subprocess` 的 `scrubbedParentEnv()` 每次从当前 DSH 进程 `process.env` 复制（保留普通 PATH）；宿主无更新 `process.env` 的官方 API，`app.relaunch()` 继承旧 `process.env`。所以只写 OS 注册表/profile 时，当前 DSH 及模型 Shell 仍继承启动时的旧 PATH，表现为“用户环境变量 PATH 无用”。
- **实现**：`packages/system/src/host-env.ts` 纯函数增量同步（Windows `%VAR%`/POSIX `$VAR` 有界展开、`%PATH%`/`$PATH` 锚点定位、系统关键段/otherScope/launcher 段保护、重复计数、未解析段跳过告警、值无关报告）；`EnvSystemService` 仅在显式传入 `hostEnv`（插件 `apply()` 传 `process.env`）时，在 OS 写入/回滚校验成功后同步，并提供 `reconcileHostPath` 在 OS 已一致但进程 PATH 过期时补缺；`syncSystemScope` 透传 `livePath`。
- **边界**：只改 PATH 不传播其他变量/密钥/`DSH_*`；OS 失败不改宿主环境；`ctx.shellEnv` 仍拒绝 PATH、不写 `.env`、不调用宿主内部 API；插件卸载不回滚进程环境；POSIX 受管块仍以 `$PATH` 锚点保留用户既有段。
- **验证**：新增 15 例单测（`path-live-r36.test.ts`）与独立子进程 E2E `scripts/e2e-path-live.mjs`（`pnpm verify:path-live`）；测试总数 1349 / 107 文件；Windows 与 Linux VM 门禁及 POSIX 子进程继承验证通过（详见测试报告 §2.106）。
