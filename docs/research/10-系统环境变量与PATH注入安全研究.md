# 10 · 系统环境变量与 PATH 注入安全研究

> 版本：v0.9.71 · 日期：2026-12-18
> 范围：本插件对 Windows 注册表环境、POSIX shell 启动文件的读写，以及 PATH 账本与宿主 `DSH_*` 注入面。
> 结论先行：**插件永远不追求“能写一切”，而是保证“写错也伤不到机器”**。本轮把原先分散在 provider 内的零散校验，收敛为一条可测试的写入门禁（`packages/system/src/safety.ts`），并在 `env_os safety` 与面板上暴露只读安全姿态。

## 1. 结论摘要

1. **PATH 注入到模型 shell 在宿主层被双重封死**：`ctx.shellEnv.register` 只接受全大写 `DSH_*`，拒绝 7 个保留键；模型 Shell 工具只把 `ctx.shellEnv.collect(exec)` 作为 `dshEnv` 传入，没有任意 `env` 参数；`dsh-app-boot` 的 `.env` 禁止名单包含 `PATH`。因此本插件的 PATH 能力只作用于**操作系统会话**，不会成为模型进程的 PATH 注入通道。
2. **真正的风险在 OS 写入本身**：删掉 `SystemRoot`/`ComSpec`、清空 PATH、丢失 `%SystemRoot%\system32`、写入相对段或 `%TEMP%`、超长截断、引号/控制字符破坏 `reg.exe` 与 shell profile。
3. 本轮新增 **10 条写入不变量** 与 **8 类 PATH 风险识别**，全部在写入前同步执行、失败即中止，不产生部分写入；provider 的写后回读与失败回滚保持为第二道闸。
4. 安全冗余按 **6 层纵深**组织：权限与范围 → 输入校验 → 结构不变量 → 平台转义 → 写后校验/回滚 → 审计与可观测。任一层失效，下一层仍能兜住。
5. 残余风险主要集中在：无持久化 OS 快照、无跨进程写锁、非 PATH 值的 `%VAR%` 类型推断、管理员恶意操作、以及 POSIX 多文件写入的非原子性。

## 2. 资产、信任边界与对手模型

### 2.1 资产

| 资产 | 位置 | 被破坏的后果 |
| --- | --- | --- |
| 机器环境块 | `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment` | 全机新进程启动失败、系统工具找不到 |
| 用户环境块 | `HKCU\Environment` | 当前用户新终端损坏，登录脚本异常 |
| PATH 顺序 | 上述两处 + `~/.profile` 等 | 命令劫持：攻击者目录先于系统目录被命中 |
| shell 启动文件 | `~/.profile`、`~/.bashrc`、`~/.zshrc`、`~/.config/fish/config.fish` | 每次登录执行任意代码 |
| 秘密值 | 插件作用域、vault、审计 | 凭据泄漏 |
| 宿主注入面 | `ctx.shellEnv`、`.env`、子进程环境 | 模型/子进程被投毒 |

### 2.2 信任边界

```
用户/模型工具 → 插件计划(plan) → 作用域状态 → 系统 provider → OS
                     │                │              │
                     │                │              └─ reg.exe / 文件写入（受 guard 约束）
                     │                └─ 快照、journal、owner 锁
                     └─ 审批、dry-run、diff、secret 掩码
宿主：ctx.shellEnv（仅 DSH_*） / .env（禁 PATH） / subprocess（清洗）
```

- **模型不是可信输入源**：模型可以构造任意键值和 PATH 字符串，因此所有校验必须在写入边界完成，不能依赖上层“应该已经校验过”。
- **本机其他进程不是可信的**：PATH 里的目录可能被替换、可能是 junction/symlink、可能 world-writable；报告层只提示，不自动“修复”。
- **管理员会话是最高权限**：`sys` 写入要求面板会话级开关 + 提权，插件不做自动提权，只给 `Start-Process -Verb RunAs` 引导。

### 2.3 对手模型（STRIDE 精简）

| 威胁 | 具体手法 | 现有/新增缓解 |
| --- | --- | --- |
| 篡改 | 把 `%TEMP%`、下载目录、相对路径塞进 PATH 前置位 | 新增段必须是绝对路径；禁止 `%VAR%` 新段；staging 目录报告为 warn |
| 篡改 | 删除 `SystemRoot`、`ComSpec`、`HOME` | 关键变量保护（不可改、不可删；同值重写放行） |
| 篡改 | 清空/截断 PATH，丢系统目录 | 空 PATH 拒绝、32 KiB 上限、关键目录保留校验、8 KiB 警告 |
| 注入 | 值里带换行/控制字符，破坏 profile 或 `reg.exe` 参数 | 控制字符拒绝（`E_VALUE_INVALID`） |
| 注入 | POSIX PATH 段含 `$(...)`/反引号 | 新增段拒绝命令替换；`shellWord` 只放行 `$NAME`/`${NAME}` |
| 注入 | Windows 段含引号、`\\?\`、`..` | 新增段拒绝引号、设备命名空间、`..` |
| 提权 | 未提权时尝试写 HKLM，留下半写状态 | `machineWriteAllowed` 会话门 + 权限错误分类 + 失败回滚 |
| 抵赖 | 改了机器变量却无记录 | 计划/journal/审计记录键名与动作；secret 只记键名 |
| 拒绝服务 | PATH 重复段膨胀、并发写互相覆盖 | 新重复拒绝、已有重复警告；owner 锁保护数据目录（OS 写锁为残余风险） |
| 信息泄漏 | 诊断/报告回显完整 PATH 或秘密 | 报告只回段数/字节/风险码；secret 双侧 `****` |

## 3. 攻击面清单

### 3.1 Windows 注册表

1. **`reg.exe` 参数边界**：`execFile` 直接传参数数组，不经过 shell，因此值里的 `&`、`|`、`>` 不会被解释；但值里的**控制字符**会让命令行/注册表读取失真，必须拒绝。
2. **值类型推断**：`registryValueType` 见到 `%` 就写 `REG_EXPAND_SZ`。PATH 必须保留该类型（系统默认 PATH 含 `%SystemRoot%`），但**新增段**不允许带 `%`，避免把攻击者控制变量引入 PATH。
3. **名称大小写**：注册表值名不区分大小写，`Path` 与 `PATH` 是同一个值；写后回读按小写匹配，避免“写成功但读不到”。
4. **空值/删除**：`reg delete /v` 找不到值时视为幂等成功；删除 PATH 被 guard 直接拒绝。
5. **广播**：`WM_SETTINGCHANGE` 只是通知，失败不影响注册表正确性；广播子进程使用 `cleanEnv()` 删除疑似凭据键。
6. **并发**：两个 DSH 实例同时写同一 scope 时，后写覆盖先写；当前只有数据目录 owner 锁，没有 OS 写锁（残余风险 R3）。

### 3.2 POSIX shell 启动文件

1. **多文件一致性**：`.profile` 始终写；已存在的 `.bashrc`、`.zshrc`、fish 配置同步写同一受管块；每个文件独立读回校验。
2. **原子替换**：临时文件 + `rename`，权限 `0600`，避免半写文件被登录 shell 读到。
3. **引用规则**：普通值用单引号包裹并转义 `'`；PATH 为了保留 `$DSH_*_HOME` 展开，使用 `shellWord`，只把严格的 `$NAME`/`${NAME}` 放出引号，其余片段仍单引号化。`$(...)`、反引号不会被识别为变量 token，因此整体被引号化，不执行。
4. **fish 方言**：`set -gx`；`${VAR}` 转成 `{$VAR}` 保持展开；带空格的值保持单个参数。
5. **空段语义**：POSIX PATH 里的空段等价于当前目录，是典型的劫持面；guard 只允许“已有空段保持不变”，不允许新增。
6. **多文件非原子**：写到第 2 个文件失败时，第 1 个文件已被替换；服务层用写前快照回滚所有键，但极端情况下仍可能留下时间窗（残余风险 R4）。

### 3.3 PATH 解析差异

| 平台 | 分隔符 | 绝对性判定 | 特殊语义 |
| --- | --- | --- | --- |
| Windows | `;` | `X:\`、`X:/`、`\\server\share` | `C:` 是“该盘当前目录”，不是绝对路径；引号包裹常见；`%VAR%` 展开；`\\?\` 绕过规范化 |
| POSIX | `:` | 以 `/` 开头 | 空段=当前目录；`~` 不自动展开；`$VAR` 由 shell 展开；fish 是列表 |

插件的 `normalizeSegment` 会去引号、去尾部分隔符、Windows 小写化，保证“同一个目录只出现一次”的比较是稳定的；`reconcilePath` 只增删自己账本内的段，不重排用户段。

## 4. 现有防护矩阵（v0.9.70 基线）

| 层 | 机制 | 位置 | 作用 |
| --- | --- | --- | --- |
| 范围 | `sys` 需面板会话开关 + 提权 | `core` 会话状态、`service.write` | 默认不可写机器域 |
| 计划 | plan → diff → apply，TTL 10 分钟，baseRevision | `core/plan.ts`、`core/service.ts` | 防止盲写、检测并发修订冲突 |
| 快照 | apply 前快照 + `env_rollback` | `core/service.ts`、`blobs` | 可回滚到任意快照 |
| 账本 | PATH 受管段账本、悬空目录清理 | `core/path.ts`、`core/service.ts` | 只删自己加的段 |
| 脱敏 | secret 名称识别、diff 双侧 `****`、reveal 需审批 | `core/plan.ts`、`tools/vault.ts` | 防泄漏 |
| provider 校验 | 写后回读、失败回滚 | `system/windows.ts`、`system/posix.ts`、`system/service.ts` | 检测静默截断/写入失败 |
| 提权引导 | 只提示 `Start-Process -Verb RunAs`，不自动提权 | `system/elevation.ts` | 避免隐蔽提权 |
| 子进程 | `sanitizeEnv` 删除疑似凭据键 | `system/sanitize.ts` | 防凭据进入子进程 |
| 宿主 | `shellEnv` 仅 `DSH_*`、`.env` 禁 PATH、subprocess 清洗 | 宿主 `dsh-shell-env`、`dsh-app-boot`、`dsh-subprocess` | 模型侧 PATH 不可注入 |
| 审计 | journal 记录键名/动作，secret 不落值 | `core` journal、`tools` audit | 可追溯 |

**基线缺口**（本轮修复）：

- 只校验控制字符，没有关键变量保护；
- 没有 PATH 结构不变量（空值、相对段、扩展、引号、关键目录、重复、空段、长度上限）；
- 没有写入前的“新增段”概念，无法区分用户原有段与本次新增段；
- 没有只读的风险报告，用户无法知道当前 PATH 是否处在劫持高风险状态。

## 5. 本轮加固：写入门禁

### 5.1 调用位置

`EnvSystemService.write(scope, changes)` 在任何 provider 调用之前：

1. 检查 scope 权限（`sys` 会话开关、平台支持）；
2. 读取写前快照 `before`；
3. 调用 `guardSystemWrite(platform, changes, before, { protectCriticalKeys })`；
4. 通过后进入 provider；provider 写后回读；失败则 `restoreChanges` 回滚。

门禁只抛错、不修复。修复属于 `reconcilePath` / `env_fix` 的职责，必须走计划与审计。

### 5.2 十条写入不变量

| # | 不变量 | 失败码 / reason |
| --- | --- | --- |
| 1 | 变量名匹配 `[A-Za-z_][A-Za-z0-9_]*` | `E_VALUE_INVALID` / `invalid-name` |
| 2 | 值不含控制字符（`<0x20`、`0x7f`） | `E_VALUE_INVALID` / `control-character` |
| 3 | 单值 ≤ 32 767 字节 | `E_VALUE_INVALID` / `too-long` |
| 4 | 关键变量不可改、不可删；同值重写放行 | `E_UNSAFE_WRITE` / `protected-key` |
| 5 | PATH 不可删除 | `E_UNSAFE_WRITE` / `path-removal` |
| 6 | PATH 非空、≤ 32 767 字节 | `E_UNSAFE_WRITE` / `path-empty`、`path-too-long` |
| 7 | 新增段必须是绝对路径、无引号、无 `..`、无设备命名空间；Windows 无 `%`；POSIX 无命令替换 | `E_UNSAFE_WRITE` / `path-segment` |
| 8 | 原有系统目录（`%SystemRoot%\system32`、`/usr/bin` 等）不得从 PATH 消失 | `E_UNSAFE_WRITE` / `path-critical-segment` |
| 9 | 不得新增重复段 | `E_UNSAFE_WRITE` / `path-duplicate` |
| 10 | 不得新增空段 | `E_UNSAFE_WRITE` / `path-empty-segment` |

附加软告警：PATH > 8 191 字节、已有重复段。软告警不阻断，但会进入报告。

### 5.3 关键变量清单

- **Windows**：`SystemRoot`、`windir`、`SystemDrive`、`ComSpec`、`PATHEXT`、`OS`、`NUMBER_OF_PROCESSORS`、`PROCESSOR_ARCHITECTURE`、`ProgramFiles`、`ProgramFiles(x86)`、`ProgramData`、`ALLUSERSPROFILE`。
- **POSIX**：`HOME`、`USER`、`LOGNAME`、`SHELL`、`PWD`、`OLDPWD`。

这些变量不是“永远不能由任何工具修改”，而是“**不由本插件修改**”。确实需要修的操作应使用 OS 原生工具并自行承担风险；插件通过 `protectCriticalKeys=false` 提供显式逃生门（默认关闭保护仅用于运维诊断，不建议长期关闭）。

### 5.4 为什么新增段必须绝对

`reconcilePath` 只把 runtime 安装根（绝对路径）加入 PATH。若允许 `bin`、`.`、`..` 或 `C:` 这类相对段，命令解析会依赖“当前工作目录”，用户在任何可写目录里放一个同名可执行文件即可劫持。设备命名空间 `\\?\` 与 UNC 也单独处理：前者绕过规范化，后者把网络共享引入启动关键路径。

### 5.5 为什么保留类型而不是强制 `REG_SZ`

Windows 默认 PATH 含 `%SystemRoot%\system32`。若强制写 `REG_SZ`，这些百分号将不再展开，系统目录直接失效。因此策略是：

- 保留 provider 的“含 `%` → `REG_EXPAND_SZ`”推断；
- 但**本次新增的 PATH 段**不允许含 `%`，防止把新变量引入展开链；
- 非 PATH 值仍可能因 `%` 被写成可扩展类型，这是残余风险 R2，后续可用“按变量名/值来源决定类型”的白名单收敛。

## 6. 只读风险报告

`inspectPathValue(platform, value)` 不返回值，只返回段数、字节数、风险级别与发现列表：

| code | 含义 | 风险 |
| --- | --- | --- |
| `relative-segment` | 相对段/空段语义（Windows `C:`、POSIX `bin`） | high |
| `quoted-segment` | 段以引号开头 | warn |
| `expandable-segment` | 含 `%`/`$`，实际目录取决于展开 | warn |
| `staging-directory` | `%TEMP%`、`C:\Windows\Temp`、`/tmp`、`/var/tmp`、`/dev/shm` | warn |
| `duplicate-segment` | 规范化后重复 | warn |
| `empty-segment` | 连续/首尾分隔符产生空段 | warn |
| `missing-directory` | 目录不存在或不是目录 | warn |
| `world-writable-directory` | POSIX 目录 mode 含 `0o002` | warn |
| `too-long` | 超过 8 191 字节软线 | warn |

风险聚合：任一段相对或超过硬上限 → `high`；有任意发现 → `warn`；否则 `ok`。多 scope 取最大值。

报告通过两条路径暴露：

- 工具：`env_os { action: "safety" }`；
- 面板：系统环境页工具栏下方的“写入安全策略”条，显示风险级别、保护键数量、各 scope 的段数与级别，悬停可看前三条发现。

## 7. 六层纵深与冗余关系

```
L0 权限/范围   sys 会话开关、提权检查、非 Windows 拒绝 sys
L1 输入校验    键名、控制字符、长度、dry-run/plan
L2 结构不变量  关键变量、PATH 非空/绝对/无重复/无空段/关键目录保留
L3 平台转义    reg.exe 参数数组、REG_EXPAND_SZ 推断、shellQuote/shellWord/fishWord
L4 写后校验    provider 回读逐键比对；失败 restoreChanges 回滚；回滚失败明确报错
L5 审计/观测   journal、审计视图、secret 掩码、safety 报告、面板风险条
L6 恢复        快照 + env_rollback + 账本悬空段清理 + owner 单写者锁
```

冗余不是重复劳动，而是**不同失效模式**的兜底：

- L1 防“明显非法输入”；
- L2 防“合法但灾难”的输入（如合法绝对路径但清空系统目录）；
- L3 防“解析层把数据当代码”（引号、展开、方言）；
- L4 防“provider 静默失败/截断”；
- L5 防“出了问题没人知道”；
- L6 防“已经写坏但回不去”。

## 8. 宿主边界复核

| 通道 | 宿主行为 | 对本项目的结论 |
| --- | --- | --- |
| `ctx.shellEnv.register` | 仅全大写 `DSH_*`；拒绝 `DSH_HOME/DSH_SHELL/DSH_SESSION_ID/DSH_PROFILE/DSH_PROFILE_DIR/DSH_INSTALL_DIR/DSH_NODE_EXECUTABLE` | 只能贡献 9 个运行时 home 事实，不能注入 PATH |
| 模型 Shell 工具 | 只把 `ctx.shellEnv.collect(exec)` 作为 `dshEnv`，无任意 `env` | 模型进程 PATH 不可由插件改写 |
| `.env` 导入 | `dsh-app-boot` 禁止名单含 `PATH` | 启动期不能借 `.env` 改 PATH |
| 子进程 | `dsh-subprocess` 清洗 `DSH_*` 与 `KEY/PASSWORD/SECRET/TOKEN`，保留普通 PATH | 秘密不随子进程扩散；普通 PATH 继承是预期行为 |
| settings | `mutate(ns, ops, revision)` 只能写 volatile 字段，命名空间取 `entry.options.id` | 采样开关可持久化；不能借 settings 写任意环境 |

因此“管理状态允许注入”应精确表述为：**允许写 OS 用户/机器环境与 PATH 账本**；**不允许、也不需要向模型 Shell 注入 PATH**。

## 9. 测试策略

### 9.1 单元层（本轮新增 18 个 system 用例 + 2 个 tools 用例）

- 保护键：改值拒绝、删除拒绝、同值放行、策略关闭后放行；
- 值：非法名、控制字符、超长；
- PATH：删除拒绝、空值拒绝、超长拒绝、相对段、引号、`%TEMP%`、设备命名空间、`..`、重复、空段、关键目录丢失；
- 正向：绝对新增段 + 系统目录保留；
- POSIX：`$HOME`/`$DSH_*` 放行、`$(...)` 拒绝；
- 报告：相对段/重复/staging/缺失/world-writable/超长；干净 PATH 为 `ok`；报告不泄漏完整值；
- 服务：`safetyReport()` 双 scope 聚合；`env_os safety` 不读 domain；无 guard 的宿主返回 `E_PROVIDER_FAILED`。

### 9.2 沙箱与真机

- 沙箱：`e2e:sandbox` 校验 `env_os safety` 的 guard/risk/protectedKeys 字段与面板安全条；
- 真机：`verify:real` 只读调用 `safetyReport()`，确认不写 OS；真实配置脚本继续验证 user scope 往返；
- 负向：在临时 scope 上构造受保护键写入，断言 `E_UNSAFE_WRITE` 且 provider 未被调用（单元层）。

### 9.3 变异与回归关注点

- 若把 `guardPathTransition` 的“新增段”集合算错（把全部段当新增），会把用户已有的相对段误判为本次新增而拒绝所有写入——测试用“已有相对段 + 只改其它键”覆盖；
- 若把关键目录比较做成大小写敏感，Windows 会误报——`normalizeSegment` 已小写化，测试覆盖 `%SystemRoot%` 与 `C:\Windows` 两种拼写；
- 若报告读取 `stat` 失败即抛错，面板会整块失败——实现按“缺失目录”降级，测试覆盖 ENOENT。

## 10. 残余风险与后续路线

| 编号 | 残余风险 | 影响 | 建议 |
| --- | --- | --- | --- |
| R1 | 无持久化 OS 快照，回滚依赖内存中的写前值 | 进程崩溃/断电时可能留下半写状态 | 写前把 scope 快照落到数据目录（加密、限量、按 revision 命名） |
| R2 | 非 PATH 值含 `%` 自动写 `REG_EXPAND_SZ` | 值被意外展开 | 增加“按变量名/来源决定类型”的白名单；默认非 PATH 用 `REG_SZ` |
| R3 | 无跨进程 OS 写锁 | 两个实例并发写同一 scope 后写覆盖 | 在数据目录 owner 锁之外增加 scope 级文件锁（带超时与陈旧检测） |
| R4 | POSIX 多文件写入非原子 | 部分文件已更新 | 先写临时文件，全部成功后再统一 rename；或写前备份并在失败时逐文件恢复 |
| R5 | 管理员可绕过一切保护 | 恶意管理员可改任何值 | 这是 OS 权限模型本身，插件只保证“不主动做危险动作” |
| R6 | 目录可被 junction/symlink 替换 | 绝对路径也可能指向攻击者目录 | 报告层增加 reparse point/symlink 检测；安装根写入前校验真实路径 |
| R7 | PATH 顺序劫持仍可能来自用户已有段 | 插件不重排用户段 | 报告标记 staging/相对段；提供“建议顺序”但不自动改 |

## 11. 结论

本轮把“安全管理环境变量与 PATH”从**约定**变成**可执行、可测试、可观测的门禁**：

- 写入前有 10 条不变量，覆盖键名、值、关键变量、PATH 结构；
- 写入后有 provider 回读与回滚；
- 写入外有只读风险报告与面板提示；
- 宿主侧 PATH 注入面已被官方 API 封死，本插件只管理 OS 会话。

安全冗余的核心不是“多加几个 if”，而是**每一层都能独立阻止一类灾难，并且失败时留下可诊断、可回滚的状态**。后续按 R1–R7 收敛残余风险，优先级为 R1（持久快照）> R3（写锁）> R6（链接检测）> R2（类型白名单）> R4（多文件原子）。