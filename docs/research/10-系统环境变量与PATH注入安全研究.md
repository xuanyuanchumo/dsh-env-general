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

| 资产           | 位置                                                                | 被破坏的后果                           |
| -------------- | ------------------------------------------------------------------- | -------------------------------------- |
| 机器环境块     | `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment` | 全机新进程启动失败、系统工具找不到     |
| 用户环境块     | `HKCU\Environment`                                                  | 当前用户新终端损坏，登录脚本异常       |
| PATH 顺序      | 上述两处 + `~/.profile` 等                                          | 命令劫持：攻击者目录先于系统目录被命中 |
| shell 启动文件 | `~/.profile`、`~/.bashrc`、`~/.zshrc`、`~/.config/fish/config.fish` | 每次登录执行任意代码                   |
| 秘密值         | 插件作用域、vault、审计                                             | 凭据泄漏                               |
| 宿主注入面     | `ctx.shellEnv`、`.env`、子进程环境                                  | 模型/子进程被投毒                      |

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

| 威胁     | 具体手法                                            | 现有/新增缓解                                                       |
| -------- | --------------------------------------------------- | ------------------------------------------------------------------- |
| 篡改     | 把 `%TEMP%`、下载目录、相对路径塞进 PATH 前置位     | 新增段必须是绝对路径；禁止 `%VAR%` 新段；staging 目录报告为 warn    |
| 篡改     | 删除 `SystemRoot`、`ComSpec`、`HOME`                | 关键变量保护（不可改、不可删；同值重写放行）                        |
| 篡改     | 清空/截断 PATH，丢系统目录                          | 空 PATH 拒绝、32 KiB 上限、关键目录保留校验、8 KiB 警告             |
| 注入     | 值里带换行/控制字符，破坏 profile 或 `reg.exe` 参数 | 控制字符拒绝（`E_VALUE_INVALID`）                                   |
| 注入     | POSIX PATH 段含 `$(...)`/反引号                     | 新增段拒绝命令替换；`shellWord` 只放行 `$NAME`/`${NAME}`            |
| 注入     | Windows 段含引号、`\\?\`、`..`                      | 新增段拒绝引号、设备命名空间、`..`                                  |
| 提权     | 未提权时尝试写 HKLM，留下半写状态                   | `machineWriteAllowed` 会话门 + 权限错误分类 + 失败回滚              |
| 抵赖     | 改了机器变量却无记录                                | 计划/journal/审计记录键名与动作；secret 只记键名                    |
| 拒绝服务 | PATH 重复段膨胀、并发写互相覆盖                     | 新重复拒绝、已有重复警告；owner 锁保护数据目录（OS 写锁为残余风险） |
| 信息泄漏 | 诊断/报告回显完整 PATH 或秘密                       | 报告只回段数/字节/风险码；secret 双侧 `****`                        |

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

| 平台    | 分隔符 | 绝对性判定                     | 特殊语义                                                                           |
| ------- | ------ | ------------------------------ | ---------------------------------------------------------------------------------- |
| Windows | `;`    | `X:\`、`X:/`、`\\server\share` | `C:` 是“该盘当前目录”，不是绝对路径；引号包裹常见；`%VAR%` 展开；`\\?\` 绕过规范化 |
| POSIX   | `:`    | 以 `/` 开头                    | 空段=当前目录；`~` 不自动展开；`$VAR` 由 shell 展开；fish 是列表                   |

插件的 `normalizeSegment` 会去引号、去尾部分隔符、Windows 小写化，保证“同一个目录只出现一次”的比较是稳定的；`reconcilePath` 只增删自己账本内的段，不重排用户段。

## 4. 现有防护矩阵（v0.9.70 基线）

| 层            | 机制                                                   | 位置                                                        | 作用                       |
| ------------- | ------------------------------------------------------ | ----------------------------------------------------------- | -------------------------- |
| 范围          | `sys` 需面板会话开关 + 提权                            | `core` 会话状态、`service.write`                            | 默认不可写机器域           |
| 计划          | plan → diff → apply，TTL 10 分钟，baseRevision         | `core/plan.ts`、`core/service.ts`                           | 防止盲写、检测并发修订冲突 |
| 快照          | apply 前快照 + `env_rollback`                          | `core/service.ts`、`blobs`                                  | 可回滚到任意快照           |
| 账本          | PATH 受管段账本、悬空目录清理                          | `core/path.ts`、`core/service.ts`                           | 只删自己加的段             |
| 脱敏          | secret 名称识别、diff 双侧 `****`、reveal 需审批       | `core/plan.ts`、`tools/vault.ts`                            | 防泄漏                     |
| provider 校验 | 写后回读、失败回滚                                     | `system/windows.ts`、`system/posix.ts`、`system/service.ts` | 检测静默截断/写入失败      |
| 提权引导      | 只提示 `Start-Process -Verb RunAs`，不自动提权         | `system/elevation.ts`                                       | 避免隐蔽提权               |
| 子进程        | `sanitizeEnv` 删除疑似凭据键                           | `system/sanitize.ts`                                        | 防凭据进入子进程           |
| 宿主          | `shellEnv` 仅 `DSH_*`、`.env` 禁 PATH、subprocess 清洗 | 宿主 `dsh-shell-env`、`dsh-app-boot`、`dsh-subprocess`      | 模型侧 PATH 不可注入       |
| 审计          | journal 记录键名/动作，secret 不落值                   | `core` journal、`tools` audit                               | 可追溯                     |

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

| #   | 不变量                                                                                  | 失败码 / reason                                  |
| --- | --------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 1   | 变量名匹配 `[A-Za-z_][A-Za-z0-9_]*`                                                     | `E_VALUE_INVALID` / `invalid-name`               |
| 2   | 值不含控制字符（`<0x20`、`0x7f`）                                                       | `E_VALUE_INVALID` / `control-character`          |
| 3   | 单值 ≤ 32 767 字节                                                                      | `E_VALUE_INVALID` / `too-long`                   |
| 4   | 关键变量不可改、不可删；同值重写放行                                                    | `E_UNSAFE_WRITE` / `protected-key`               |
| 5   | PATH 不可删除                                                                           | `E_UNSAFE_WRITE` / `path-removal`                |
| 6   | PATH 非空、≤ 32 767 字节                                                                | `E_UNSAFE_WRITE` / `path-empty`、`path-too-long` |
| 7   | 新增段必须是绝对路径、无引号、无 `..`、无设备命名空间；Windows 无 `%`；POSIX 无命令替换 | `E_UNSAFE_WRITE` / `path-segment`                |
| 8   | 原有系统目录（`%SystemRoot%\system32`、`/usr/bin` 等）不得从 PATH 消失                  | `E_UNSAFE_WRITE` / `path-critical-segment`       |
| 9   | 不得新增重复段                                                                          | `E_UNSAFE_WRITE` / `path-duplicate`              |
| 10  | 不得新增空段                                                                            | `E_UNSAFE_WRITE` / `path-empty-segment`          |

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

| code                       | 含义                                                        | 风险 |
| -------------------------- | ----------------------------------------------------------- | ---- |
| `relative-segment`         | 相对段/空段语义（Windows `C:`、POSIX `bin`）                | high |
| `quoted-segment`           | 段以引号开头                                                | warn |
| `expandable-segment`       | 含 `%`/`$`，实际目录取决于展开                              | warn |
| `staging-directory`        | `%TEMP%`、`C:\Windows\Temp`、`/tmp`、`/var/tmp`、`/dev/shm` | warn |
| `duplicate-segment`        | 规范化后重复                                                | warn |
| `empty-segment`            | 连续/首尾分隔符产生空段                                     | warn |
| `missing-directory`        | 目录不存在或不是目录                                        | warn |
| `world-writable-directory` | POSIX 目录 mode 含 `0o002`                                  | warn |
| `too-long`                 | 超过 8 191 字节软线                                         | warn |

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

| 通道                    | 宿主行为                                                                                                                   | 对本项目的结论                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `ctx.shellEnv.register` | 仅全大写 `DSH_*`；拒绝 `DSH_HOME/DSH_SHELL/DSH_SESSION_ID/DSH_PROFILE/DSH_PROFILE_DIR/DSH_INSTALL_DIR/DSH_NODE_EXECUTABLE` | 只能贡献 9 个运行时 home 事实，不能注入 PATH |
| 模型 Shell 工具         | 只把 `ctx.shellEnv.collect(exec)` 作为 `dshEnv`，无任意 `env`                                                              | 模型进程 PATH 不可由插件改写                 |
| `.env` 导入             | `dsh-app-boot` 禁止名单含 `PATH`                                                                                           | 启动期不能借 `.env` 改 PATH                  |
| 子进程                  | `dsh-subprocess` 清洗 `DSH_*` 与 `KEY/PASSWORD/SECRET/TOKEN`，保留普通 PATH                                                | 秘密不随子进程扩散；普通 PATH 继承是预期行为 |
| settings                | `mutate(ns, ops, revision)` 只能写 volatile 字段，命名空间取 `entry.options.id`                                            | 采样开关可持久化；不能借 settings 写任意环境 |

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

## 10. 残余风险与收敛状态

| 编号 | 残余风险（v0.9.71）                      | 影响                              | v0.9.72 处理                                                                                                                                                           | 状态                          |
| ---- | ---------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| R1   | 无持久化 OS 快照，回滚依赖内存中的写前值 | 进程崩溃/断电时可能留下半写状态   | `system/snapshot.ts` 写前落盘 `<dataDir>/os-snapshots/<scope>-<revision>.json`（0700/0600、`wx` 独占创建 + fsync、按 scope 限量 revision、凭据类值只存 `sha256` 摘要） | 已收敛                        |
| R2   | 非 PATH 值含 `%` 自动写 `REG_EXPAND_SZ`  | 值被意外展开                      | `registryValueType(key, value)` 改为变量名白名单：仅 `PATH`、`PSModulePath` 且值含 `%NAME%` 时用 `REG_EXPAND_SZ`，其余一律 `REG_SZ`；写入后用带类型的回读校验存储类型  | 已收敛                        |
| R3   | 无跨进程 OS 写锁                         | 两个实例并发写同一 scope 后写覆盖 | `system/scope-lock.ts` 提供 `<dataDir>/os-locks/<scope>.lock`（`wx` + pid/at/nonce、同进程 Promise 队列、陈旧检测、超时 `E_STATE_LOCKED`）；持锁后重读并二次过门禁     | 已收敛                        |
| R4   | POSIX 多文件写入非原子                   | 部分文件已更新                    | `posix.ts` 两阶段提交：先写全部临时文件，再逐个 rename；任一 rename 或回读失败即按原文恢复已提交文件；恢复失败单独报 `E_PROVIDER_FAILED`                               | 已收敛                        |
| R5   | 管理员可绕过一切保护                     | 恶意管理员可改任何值              | OS 权限模型本身，插件无法也不应替代；插件只保证自身写入路径“不主动做危险动作”，并在研究/实现/测试文档中如实登记                                                        | 接受（OS 权限模型）           |
| R6   | 目录可被 junction/symlink 替换           | 绝对路径也可能指向攻击者目录      | 报告默认 `lstat` 探测 `linked-directory`（Windows junction 同样识别）；POSIX 写 profile 前 `realpath` 跟随链接写真实目标、不替换链接，悬空链接直接拒绝                 | 已收敛（报告 + 写入真实路径） |
| R7   | PATH 顺序劫持仍可能来自用户已有段        | 插件不重排用户段                  | 报告新增 `hijack-order`：相对段、staging、world-writable、linked 段位于首个系统关键目录之前时标为高风险；只标记不自动改                                                | 已收敛（报告）                |

## 11. v0.9.72 安全冗余加固（R1–R7 收敛）

v0.9.71 建立了写前门禁、回读校验、内存回滚与只读报告。v0.9.72 把上表 R1–R4、R6、R7 从“记录在案”推进到“代码 + 测试 + 可观测”，R5 明确为 OS 权限模型边界并保留登记。

### 11.1 R1 持久化写前快照（`system/snapshot.ts`）

- **文件位置与权限**：`<dataDir>/os-snapshots/<scope>-<六位 revision>.json`；目录 `mkdir 0700`，文件 `open("wx", 0600)` 独占创建后 `write + sync + close`，并发写入不会互相覆盖。
- **记录内容**：`version/scope/platform/revision/createdAt/pid/reason/before/redacted/changes{set,unset}`；`before` 为写前值，`changes` 只记键名不记新值。
- **不落明文凭据**：键名匹配 `isSecretName`（key/secret/token/password/credential）时，值写为 `sha256:<hex>` 并记入 `redacted[]`，既能比对是否一致也不把密钥写进磁盘。
- **限量**：`snapshotKeep` 配置（默认 5，夹取 1–50）控制每个 scope 保留的 revision 数；写后自动裁剪更旧文件。
- **告警而非阻塞**：快照失败只在 `SystemWriteReport.warnings` 中提示，不阻断已通过门禁的写入（内存回滚仍在）。
- **可诊断**：`listOsSnapshots`（值无关元数据）、`readOsSnapshot`、`readLatestOsSnapshot`、`pruneOsSnapshots` 供事后取证与未来显式恢复使用。

### 11.2 R2 注册表类型白名单（`windows.ts`）

- `registryValueType(key, value)` 不再“见 `%` 即 `REG_EXPAND_SZ`”：仅 `WINDOWS_EXPANDABLE_KEYS = ["PATH", "PSModulePath"]` 且值含 `%[^%]+%` 引用时返回 `REG_EXPAND_SZ`；其他变量（如 `JAVA_HOME`、含字面 `%` 的 URL）一律 `REG_SZ`。
- `parseRegQueryEntries` 保留每行类型；`writeWindows` 回读时同时校验**值**与**存储类型**，类型漂移报 `E_VERIFY_FAILED`。
- `guardSystemWrite` 对 Windows 非白名单变量出现 `%...%` 时追加告警，提示该值将按字面保存。

### 11.3 R3 scope 级跨进程写锁（`scope-lock.ts`）

- 锁文件 `<dataDir>/os-locks/<scope>.lock`，`open("wx", 0600)` 原子创建，payload `{pid, at, nonce}` 并 fsync；`dataDir` 存在（生产为 `envCore.dataDir` 或 `deps.dataDir`）时每次写入都持锁。
- 同进程调用通过 Promise 链排队，不会与自己竞争锁文件；不同进程共享同一 `dataDir` 时互斥。
- 陈旧判定：payload 无法解析超过 5 s、持有 pid 不存在（`EPERM` 视为存活）、或 `at` 超过 `staleMs`（默认 120 s）；无法删除的陈旧锁不会忙等死循环，仍遵守超时。
- 释放时校验 nonce，不会误删已被其他持有者替换的锁；超时抛 `E_STATE_LOCKED` 并附带持有者 pid。
- **持锁后重读 + 二次门禁**：第一次读取用于快速失败，持锁后重新读取 scope 再执行 `guardSystemWrite`，关闭“读后写前被其他进程改写”的 TOCTOU 窗口；回滚也基于持锁读到的值。

### 11.4 R4 POSIX 多文件两阶段提交（`posix.ts`）

- 阶段一：为每个目标（`.profile` 与已存在的 rc 文件）在真实目标旁写 `0600` 临时文件；任何一个失败都不改动可见文件。
- 阶段二：逐个 `rename` 覆盖目标；任一 rename 失败或回读校验失败时，按捕获的原文恢复已提交文件，并清理未提交临时文件。
- 恢复失败不吞错：错误信息附带失败文件列表并报 `E_PROVIDER_FAILED`；服务层仍有 `restoreChanges` 作为第二层。
- `writePosixProfiles` 新增可选 `PosixWriteOptions { rename?, realpath? }` 仅用于注入故障测试，生产走默认实现。

### 11.5 R6 链接检测与真实路径写入

- `inspectPathValue` 默认探针先用 `lstat` 判定链接（含 Windows junction），再 `stat` 跟随目标；命中时产生 `linked-directory` 发现。
- POSIX 写 profile 前对已存在文件 `realpath`：写到真实目标以保留用户的 dotfile 符号链接，`rename` 不再把链接替换成普通文件；悬空链接（`realpath` 报 `ENOENT`）拒绝写入；其他 `realpath` 错误原样抛出。

### 11.6 R7 PATH 顺序劫持报告

- `inspectPathValue` 记录相对、staging、world-writable、linked 四类高风险段的原始下标；若其位于首个系统关键目录（Windows `%SystemRoot%\system32` 等；POSIX `/usr/bin` 等）之前，追加 `hijack-order` 发现并给出 `段 precedes 系统目录`。
- 含 `hijack-order` 的 PATH 风险升为 `high`；系统目录之后的风险段仍为 `warn`。
- 只做报告，不重排用户既有段；面板悬停显示前三条发现，工具返回完整列表。

### 11.7 报告与界面同步

- `SystemSafetyReport` 增加 `hardening`（`snapshots/scopeLock/linkDetection/valueTypeWhitelist/hijackOrder` 五项布尔）与 `snapshots`（各 scope 保留数量、最新 revision/时间，值无关）。
- `EnvSystemService.writeReport` 返回 `{ scope, snapshot?, warnings }`；`write` 保持 `Promise<void>` 兼容；`syncSystemScope` 优先调用 `writeReport` 并把 warnings 带到 `ScopeSyncResult.warnings`。
- `env_os action=safety` 原样返回新字段；系统环境页安全条增加 `data-testid="os-safety-layers"`（“纵深 N/5 · 快照 M”），悬停显示各 scope 快照数。

### 11.8 v0.9.72 登记边界与 v0.9.73 处置

- 非对称管理员/内核级攻击者可绕过一切用户态保护（R5）：不可由插件消除，保留为接受项（见 §12.7）。
- 用户自建的普通绝对目录位于系统目录之前无法静态判定：v0.9.73 新增 `user-directory` 发现（R12，覆盖家目录/临时目录等用户可控目录），命中后同时报 `hijack-order` 并升为高风险；不在用户目录内、也非 staging/world-writable/链接的普通绝对目录仍需人工评估。
- 快照与锁依赖 `dataDir` 可写：仍保留可见降级（`hardening.snapshots/snapshotEncryption/snapshotRestore/scopeLock=false`）；`env_os restore` 在 `dataDir` 缺失时明确报 `E_PROVIDER_FAILED`，不伪装成功。
- 跨主机并发写同一注册表/共享盘不在本机文件锁语义内：仍为接受边界（R10 只收敛同机进程间的回收竞争）。
- 快照非凭据值以明文保存于用户私有目录：v0.9.73 改为 AES-256-GCM + AAD 静态加密并加完整性认证（R8）；但密钥与快照同目录，同用户恶意进程与管理员仍可读取（见 §12.7）。

## 12. v0.9.73 残余边界收敛（R8–R13）

| 编号 | 残余边界（v0.9.72） | v0.9.73 处理 | 状态 |
| --- | --- | --- | --- |
| R8 | 快照以明文保存且没有完整性校验/原子发布 | 快照 v2 使用 AES-256-GCM + AAD（绑定 scope/platform/revision/createdAt/pid/reason/redacted），每数据目录密钥 `snapshot.key`（`0600`、`wx` 创建 + fsync），临时文件 + 硬链接原子发布（不支持硬链接回退 `wx`），读取/列表前验签；旧 v1 明文快照继续可读 | 已收敛 |
| R9 | 快照只写不读，无可恢复入口（生命周期未闭环） | `restoreOsSnapshot(scope, revision?)`：锁内读取→计划→门禁→`restore:<rev>` 写前快照→provider→失败回滚；脱敏凭据跳过并告警，受保护变量漂移跳过，拒绝删除 PATH；`osSnapshots` 元数据列表；`env_os action=snapshots/restore`；面板快照管理（二次确认恢复）；`SystemRestoreReport` | 已收敛 |
| R10 | 陈旧锁回收存在“观察到回收—删除”窗口，两个回收者可能误删新锁 | 新增 `<lock>.reclaim` 独占令牌（`wx`、`0600`、`{pid,at,nonce}` + fsync）；回收前先拿令牌、再次观察后才 `unlink`，释放校验 nonce；崩溃回收者按 pid/30 s/畸形 5 s 清理；未拿到令牌只等待并受超时约束 | 已收敛 |
| R11 | POSIX `.profile` 为悬挂链接时 `readFile` 报 ENOENT 被当作新文件而覆盖链接；写入固定 `0600` 丢失原权限位 | `planProfile` 先 `lstat` 判存在：存在则 `realpath` 解析真实目标，悬空链接（realpath 或读目标 ENOENT）拒绝并报 `E_PROVIDER_FAILED`；捕获并保留原文件权限位（新文件仍 `0600`），临时文件与回滚恢复均使用该权限 | 已收敛 |
| R12 | R7 只覆盖 relative/staging/world-writable/linked，家目录内普通绝对目录前置漏报 | `inspectPathValue` 新增可选 `homeDir`（默认 `os.homedir()`）与 `isWithinDirectory`（Windows 统一分隔符/大小写）；位于系统关键目录之前的用户家目录下目录报 `user-directory` + `hijack-order` 并升为 `high`；系统目录之后不产生噪声发现；与已有 risky 去重 | 已收敛 |
| R13 | 无法由用户态消除的边界 | 保留并逐项登记（§12.7）：管理员/内核级绕过、同用户读取密钥、Windows mode 仅尽力、跨主机共享盘并发、`dataDir` 不可写降级、v1 明文快照保留期、恢复时内存明文、非家目录普通绝对目录启发式上限 | 接受并登记 |

### 12.1 R8 快照静态加密、完整性认证与原子发布（`system/snapshot.ts`）

- **v2 封装**：`{ version: 2, scope, platform, revision, createdAt, pid, reason, redacted[], cipher: { alg: "aes-256-gcm", iv, tag, data } }`。公开元数据不含任何环境值；`before` 与 `changes` 作为 JSON 加密进 `cipher.data`。
- **AAD 绑定**：GCM 附加认证数据为元数据数组 `[version, scope, platform, revision, createdAt, pid, reason, redacted]`；改动任一字段或把密文挪到别的 revision/scope 都会验签失败，`readOsSnapshot/listOsSnapshots` 将其视为损坏并跳过。
- **密钥管理**：`<dataDir>/os-snapshots/snapshot.key`，内容 `{version:1, key:<base64 32B>, createdAt}`；目录 `0700`、文件 `open("wx", 0600)` + fsync，并发首写遇 `EEXIST` 回读同一把密钥。密钥损坏（非 JSON、版本不符、长度不是 32 字节）写入直接失败并在 `warnings` 中上报（不阻断已过门禁的写入）；密钥缺失但已存在 v2 快照时拒绝生成新密钥（避免静默让旧快照全部不可解）；删除旧快照后才允许重铸。
- **原子发布**：先写私有临时文件 `.xxxx.snapshot.tmp`（`wx`、`0600`、fsync），再 `link(tmp, final)` 原子独占发布；`EEXIST` 时 revision+1 重试至多 8 次；文件系统不支持硬链接（`EPERM/ENOSYS/ENOTSUP/EOPNOTSUPP/EXDEV/EACCES`）回退到最终路径 `wx` 直接写；无论成败清理临时文件。
- **兼容**：`OS_SNAPSHOT_VERSION = 2`、`LEGACY_OS_SNAPSHOT_VERSION = 1`；v1 明文记录在 `readOsSnapshot/readLatestOsSnapshot/listOsSnapshots/parseOsSnapshot(text)` 仍可读；`parseOsSnapshot(text, key?)` 解析 v2 需要密钥，缺密钥或验签失败返回 `undefined`。
- **凭据脱敏保持**：密钥加密前仍先对 `isSecretName` 键做 `sha256:<hex>` 摘要，因此磁盘上即使解密也不会出现原始凭据。

### 12.2 R9 快照恢复闭环（服务 / 工具 / 面板）

- **服务**：`restoreOsSnapshot(scope, revision?)`（`revision` 省略时取最新）与 `osSnapshots(scope?)`。恢复是标准受控写入：policy 检查 → `withScopeLock` → 解密读取 → 读取当前值 → `planOsRestore` → `guardSystemWrite`（保护键与 PATH 不变量照常生效）→ 写 `reason="restore:<rev>"` 的写前快照（失败仅告警）→ provider 写入 → 失败按恢复前值回滚 → 失效缓存。
- **计划规则**：Windows 键名大小写不敏感；快照有而当前缺失→补回，值不同→恢复；当前多出的键→`unset`（`PATH` 永不删除并告警，受保护键跳过并告警）；`redacted` 键无法还原，列入 `skippedRedacted` 并保留当前值告警；`protectCriticalKeys` 下已漂移的受保护键跳过而不整体失败；无差异时 `restored=false` 且不再写快照。
- **报告**：`SystemRestoreReport { scope, restored, restoredFrom, snapshot?, warnings, skippedRedacted }`；错误复用 `E_STATE_LOCKED/E_SNAPSHOT_MISSING/E_VALUE_INVALID/E_PROVIDER_FAILED/E_SCOPE_NOT_WRITABLE/E_UNSAFE_WRITE`。
- **工具**：`env_os action=snapshots`（`scope` 省略列全部，或 `user/sys`）返回 `{snapshots: OsSnapshotMeta[]}`（values-free：scope/revision/createdAt/reason/bytes/keys/redacted）；`env_os action=restore` 必须显式 `revision` 正整数，`scope` 默认 `user`（仅接受 `user/sys`），直接返回恢复报告；主机缺方法时 `E_PROVIDER_FAILED`。工具总数仍为 44（环境 19）。
- **界面**：系统环境页安全条新增 `data-testid="os-snapshots-toggle"`（“快照 (N)”），展开 `data-testid="os-snapshots-panel"` 列出各 scope 保留快照（revision/时间/原因/键数/脱敏数）；恢复需两次点击（“恢复”→“确认恢复 #N”），成功后刷新列表与系统表；提示/失败/无差异文案齐全（12 个 i18n 键中英同步）。安全条“纵深 N/7”计入 `snapshotEncryption` 与 `snapshotRestore`。

### 12.3 R10 写锁回收竞争收敛（`system/scope-lock.ts`）

- 回收陈旧锁前先以 `open("wx", 0600)` 创建 `<lock>.reclaim` 并写入 `{pid, at, nonce}` + fsync；只有持有 `.reclaim` 的进程才会 `unlink` 主锁，且在删除前再次观察主锁仍满足陈旧条件。
- 未拿到 `.reclaim` 的进程只进入正常等待（受 `timeoutMs` 约束），不会删除仍被其他回收者处理的锁；回收者删除成功后释放令牌并立刻重试创建锁。
- 回收者崩溃留下的 `.reclaim`：pid 不存在、年龄超过 30 s、或畸形内容超过 `min(30 s, 5 s)` 时允许清理；正常释放校验 nonce。
- 覆盖测试：活跃 reclaim 令牌阻止抢锁并超时；过期畸形令牌被清理后成功抢锁；死 pid 令牌被清理后抢锁；无残留 `.reclaim`。

### 12.4 R11 POSIX 权限位保留与悬挂链接边界（`system/posix.ts`）

- `planProfile` 先 `lstat(file)` 判断存在性：`ENOENT` 才是新文件（默认 `0600`）；存在（包括符号链接）一律走 `realpath` 解析真实目标，`realpath` 报 `ENOENT`（悬空链接）或读取真实目标报 `ENOENT`（竞态/悬空）都抛 `E_PROVIDER_FAILED: profile ... is a dangling symlink; refusing to replace the link`，不覆盖链接本身。
- 真实目标可读时捕获 `mode & 0o777` 写入 `ProfilePlan.mode`；两阶段提交创建的临时文件使用该权限位并 `chmod`，回滚恢复同样保留原权限位，避免把用户 `0644` 的 profile 悄悄改成 `0600`。
- 覆盖测试：`0644` 保留（非 Windows 断言）；注入 `realpath` 返回不存在目标被拒绝且原文件不变；真实悬挂符号链接被拒绝且链接仍在（非 Windows）。

### 12.5 R12 用户目录顺序劫持报告（`system/safety.ts`）

- 新增发现码 `user-directory`；`inspectPathValue` 选项增加 `homeDir`（默认 `os.homedir()`，测试可注入）。`isWithinDirectory` 在 Windows 下统一 `/` 与 `\`、大小写不敏感并处理末尾分隔符，POSIX 下按路径前缀边界匹配。
- 仅当该用户目录位于首个系统关键目录（`WINDOWS_CRITICAL_SEGMENTS`/`POSIX_CRITICAL_SEGMENTS`）之前时，追加 `user-directory` 与 `hijack-order`，`risk` 升为 `high`；位于系统目录之后不产生任何发现；已因 world-writable/linked/staging 记入 risky 的段不重复报告。
- `HardeningLayers` 增加 `snapshotEncryption`、`snapshotRestore`（由 `dataDir` 是否可用决定），共 7 层；`SystemSafetyReport.hardening` 与面板“纵深 N/7”同步。

### 12.6 测试与文档回执

- `pnpm test:coverage`：**1187 测试 / 87 文件**（core 276、system 236（Windows 上 2 例 POSIX 专属 `skipIf`）、runtime 385、tools 122、client 168）；覆盖率 core 95.28/88.77/95.84/96.86、system 94.67/87.82/96.02/97.00、runtime 95.39/90.45/94.83/96.46、tools 97.79/88.37/96.51/99.11、client 96.37/88.04/96.47/98.22（语句/分支/函数/行）。
- 同步文档：需求附录 F（FR-SAFE-15..20）、设计 01 §20、02 §17、06 §12.22、07 §16、实现说明 §5.53、测试报告 §2.90、审计报告 §128、README/docs/README。

### 12.7 R13 仍然存在并接受的边界

- **R5 管理员/内核级绕过**：OS 权限模型本身，用户态插件无法阻止管理员或内核级代码直接改注册表/profile/环境块。
- **同用户密钥可读**：`snapshot.key` 与快照同目录且 `0600`，同用户恶意进程或管理员可同时读取密钥与密文。R8 的静态加密用于防跨账户读取、备份/磁盘意外泄露与篡改检测，不防同用户恶意软件；建议开启磁盘加密并为敏感环境使用独立账户。后续可接入宿主密钥库/DPAPI/Keychain 替换文件密钥。
- **Windows 权限位仅尽力**：Node `mode` 在 Windows 上不是完整 ACL 语义；`0600/0700` 依赖数据目录位于用户私有配置目录的继承 ACL。POSIX 上权限位由内核强制。
- **跨主机/共享盘并发**：scope 锁 `.lock/.reclaim` 是本地文件系统语义，NFS/SMB 跨主机锁一致性不在保证范围内。
- **`dataDir` 不可用降级**：快照、加密、恢复与写锁均不可用，报告 `hardening.*` 显示 `false`；写入仅剩门禁 + 内存回滚 + provider 回读；`restore` 明确报错。
- **旧 v1 明文快照保留期**：升级前的 v1 记录仍为明文，会被后续写入的 `snapshotKeep` 剪枝自然淘汰，不自动迁移（避免升级瞬间大量写放大）；如需立即清理可删除旧 `os-snapshots/*.json`（新密钥与 v2 快照不受影响）。
- **恢复时内存明文**：解密后的 `before` 在恢复期间存在于进程内存，受 OS 进程隔离与内存保护约束。
- **启发式上限**：`user-directory` 只覆盖 `os.homedir()` 之下的段；位于家目录之外的自建普通绝对目录（如 `D:\tools`）若在系统目录之前且非链接/非 world-writable，仍不会被自动判定，需要用户评估。

## 13. 结论

v0.9.71 把“安全管理环境变量与 PATH”从**约定**变成**可执行、可测试、可观测的门禁**；v0.9.72 把上一轮登记的残余风险收敛为**多层互相独立的安全冗余**；v0.9.73 继续把登记在案的边界推到生命周期闭环与静态加密：

- 写路径：写前门禁（10 条不变量）→ scope 级跨进程锁（带 `.reclaim` 回收令牌，R10）→ 持锁重读 + 二次门禁 → 加密且认证的持久快照（R1/R8）→ 类型白名单写入与带类型回读（R2）→ POSIX 两阶段提交并保留权限位/拒绝悬挂链接（R4/R11）→ 内存回滚；任何一步失败都留下可诊断告警与可恢复快照。
- 恢复路径：`snapshots` 元数据 → 显式选择 revision → `restoreOsSnapshot` 重新过门禁/锁/写前快照 → `SystemRestoreReport`；脱敏凭据、受保护变量与 PATH 均有安全跳过规则；工具与面板双入口。
- 读取侧：默认链接探测（R6）、顺序劫持报告（R7）、用户目录前置（R12）、9 类发现码、7 层姿态（`hardening`）。
- 仍不可消除的边界（R5 管理员绕过、同用户密钥可读、Windows ACL、跨主机共享盘、`dataDir` 降级、旧 v1 明文保留期、内存明文、非家目录启发式上限）在 §12.7 如实登记，不用代码制造虚假的安全感。
- v0.9.74 继续把生命周期推进一层：旧明文快照在同 scope 下次写入时自动迁移为加密 v2（R14）、密钥读取拒绝链接并收紧权限、恢复拒绝跨平台快照并提供无写入 dry-run 预览（R15）、写入门禁拒绝同一写入内的重复/冲突键并对 PATH 前置风险给出写时告警（R16）、PATH 报告识别完整展开的用户目录与环境派生用户可写根（R17），并把 UI 恢复改为先预览后确认（R18）。

安全冗余的核心不是“多加几个 if”，而是**每一层都能独立阻止一类灾难，并且失败时留下可诊断、可回滚、可验证的状态**。

## 14. v0.9.74 快照密钥/旧明文、恢复预览与写入门禁收敛（R14–R18）

### 14.1 R14 快照密钥加固与旧明文迁移（`system/snapshot.ts`）

- `ensureSnapshotDir` 在 `mkdir` 后 `lstat` 目录，拒绝把 `os-snapshots` 做成符号链接或非目录。
- `readSnapshotKeyMaterial` 先 `lstat` 拒绝符号链接/非普通文件；POSIX 下 `mode & 0o077` 非零时尽力收紧为 `0600`；随后 POSIX 以 `O_NOFOLLOW` 打开句柄并再次校验文件类型，消除 `lstat → open` 的链接替换窗口；内容仍由 `parseSnapshotKey` 校验。`loadOrCreateSnapshotKey` 的 `EEXIST` 并发回读走同一加固路径。
- 新增 `migrateLegacySnapshots(dataDir, scope, key?)`：逐条解析 v1 明文记录，以数据目录密钥重加密为 v2 信封（保留 revision/公开元数据/脱敏列表），写私有临时文件 fsync 后 `rename` 原子替换；单条失败保留可读 v1 而不丢数据。`writeOsSnapshot` 分配新 revision 前对同 scope 尽力迁移（失败不阻断写入）。
- R13 中“旧 v1 明文按剪枝淘汰”由本条收敛为“同 scope 下一次写入自动迁移为 v2”，显式调用可立即迁移；读取兼容 v1 仍保留以支持回滚旧版本。

### 14.2 R15 恢复平台校验与 dry-run 预览（`system/service.ts`、`sync.ts`、`tools/env-tools.ts`）

- `restoreOsSnapshot(scope, revision?, options?)` 新增 `SystemRestoreOptions { dryRun?: boolean }`；读取快照后先校验 `record.platform === deps.platform`，跨平台快照在读取当前 OS 之前即抛 `E_VALUE_INVALID`（details `reason: "snapshot-platform"`），不写 OS、不写快照。
- `SystemRestoreReport` 新增可选 `dryRun?: boolean` 与 `changes?: { set: string[]; unset: string[] }`（仅键名无值）；无差异、预览与成功结果均带 `changes`。`dryRun: true` 复用相同的锁、计划与 `guardSystemWrite` 校验，返回 `restored: false, dryRun: true, changes`，不写 OS、不写 `restore:<rev>` 快照。
- `env_os action=restore` 仅在 `dryRun: true` 时把第三参 `{ dryRun: true }` 传给服务，未传时保持两参调用；`SystemTarget.restoreOsSnapshot?` 签名同步扩展可选 options，旧宿主缺方法时仍结构化降级。
- 面板恢复流程改为“预览→确认”：第一次点击发 `dryRun: true`，行内展示将设置/删除/跳过脱敏数量、预览告警与确认提示；预览为空时显示无需恢复并禁用确认；第二次点击才执行真实恢复；恢复结果展示 `warnings` 与未恢复脱敏键；新增刷新按钮 `os-snapshots-refresh`、错误/提示/告警 testid 与本地化加载失败文案。

### 14.3 R16 写入门禁重复/冲突键与 PATH 写时顺序告警（`system/safety.ts`）

- `guardSystemWrite` 在逐键校验前按平台大小写规则（`keyId`）检查同一写入内的重复 set 键（Windows 上含 `PATH` 与 `Path`）、重复 unset 键以及 set/unset 同键冲突；命中抛 `E_UNSAFE_WRITE`，details `reason` 为 `duplicate-key` 或 `conflicting-key`。POSIX 区分大小写键仍允许 `FOO` 与 `foo` 并存。
- `guardPathTransition` 在关键系统目录保留检查后，对首个系统关键目录之前的段追加 write-time warning：staging 共享目录、相对路径、用户家目录（`homedir()` 下）；只告警不阻断合法写入，与报告侧 `hijack-order` 同口径。

### 14.4 R17 PATH 报告扩展感知与用户目录扩展（`system/safety.ts`）

- `inspectPathValue` 选项新增 `userDirs?`（显式用户可写根，替代环境派生根）与 `env?`（默认 `process.env`，便于测试隔离）；`collectUserRoots` 默认合并家目录与平台常见用户可写变量（Windows `USERPROFILE/LOCALAPPDATA/APPDATA/TEMP/TMP/HOMEDRIVE+HOMEPATH`；POSIX `HOME/TMPDIR/XDG_DATA_HOME/XDG_CONFIG_HOME/DSH_HOME`），去重并跳过空值与盘符/文件系统根，避免 `HOME=/` 造成全量误报。
- `expandForInspection` 对 Windows `%VAR%`（大小写不敏感查找）与 POSIX `$VAR`/`${VAR}` 只做分析展开：任一引用未解析即返回 `undefined`，且永不 `stat` 字面量；完整展开后若命中用户根（如 `%USERPROFILE%\bin`、`$HOME/bin`）或 staging（展开后命中而字面量未命中）则按对应发现码与 `hijack-order` 报告。R13 的“仅家目录之下”启发式上限收窄为“家目录与常见用户可写根（含完整展开段），可用显式 `userDirs` 扩展”。

### 14.5 R18 UI、测试与残余边界

- 面板与 i18n：新增 `os.snapshots.{refresh,loadFailed,previewing,preview,previewEmpty,confirmHint,warnings,skipped}` 8 组中英键；快照加载失败可刷新重试，预览/恢复告警可见；预览未完成或计划为空时确认按钮禁用，取消/刷新清理预览。
- 测试：`pnpm test:coverage` **1200 测试 / 87 文件**（core 276、system 248（Windows 243 passed / 5 skipped：5 例 POSIX 专属 `skipIf(win32)`）、runtime 385、tools 123、client 168）；覆盖率 core 95.28/88.77/95.84/96.86、system 93.82/87.00/96.21/96.36、runtime 95.39/90.45/94.83/96.46、tools 97.79/88.40/96.51/99.11、client 96.37/88.04/96.47/98.22（语句/分支/函数/行）。新增 system R14–R17 12 例（含 3 例 POSIX 专属 skip）、tools dryRun 1 例；沙箱断言扩展至 91/91。
- 仍接受的边界（v0.9.74 更新）：R5 管理员/内核绕过、同用户密钥可读（R14 防链接替换与宽松权限，不防同用户恶意进程同时读取密钥与密文）、Windows ACL 尽力、跨主机共享盘并发、`dataDir` 不可用降级、恢复时内存明文；**v1 明文保留期已由 R14 迁移收敛，不再作为接受项**；PATH 启发式不会自动判定与用户根无关的自建普通绝对目录（可用显式 `userDirs` 扩展）。此外 `scope-lock.ts` 的 `.reclaim` 陈旧清理仍为“观察→rm”，若另一进程恰好在两次系统调用间删除旧令牌并建立新令牌，观察者可能误删新令牌；因持令牌回收还需主锁二次观察且陈旧令牌有 30 s/5 s 宽限、实际触发需同 scope 多进程同时回收，本轮继续登记为已接受边界，后续可改为带条件的所有权校验回收。

## 15. v0.9.75 锁令牌条件回收、快照读取加固与可配置 PATH 用户根（R19–R22）

### 15.1 R19 锁令牌条件释放与隔离校验回收（`system/scope-lock.ts`）

- 新增导出 `evictAbandonedFile(path, isAbandoned)` 与 `releaseOwnedFile(path, nonce)`：陈旧令牌/锁不再直接 `unlink`，而是先 `lstat` 确认为普通文件（目录、符号链接等非普通对象一律 `busy`，不会移动或删除），再原子 `rename` 到唯一隔离路径并重新读取；仅当移动后的内容与判定为陈旧时观察到的 `nonce/pid/at`（或无效原文）一致时才删除并返回 `evicted`，否则用独占硬链接（回退 `wx` 复制）把新令牌恢复到原位并返回 `busy`。
- 释放主锁与 `.reclaim` 同样走隔离校验：只删除仍带自己 `nonce` 的令牌；若已被替换，保留新令牌并返回 `false`，消除“观察到 missing/旧值后 unlink 误删新令牌”的释放竞态。
- 回收陈旧主锁前先重新确认 `.reclaim` 仍由自己的 `nonce` 持有；若令牌被移走/替换则放弃破坏性步骤，由新持有者继续。陈旧 `.reclaim` 自身的清理也通过 `evictAbandonedFile`，不再直接 `rm`。
- 残余说明：极端三重重叠窗口（隔离期间路径又被第三个新令牌占据）下，被移出的旧令牌不覆盖新令牌且其持有者会在删除主锁前校验 reclaim 所有权；不再存在直接 `observe → unlink` 误删新令牌的代码路径。

### 15.2 R20 快照记录读取加固与目录权限收紧（`system/snapshot.ts`）

- 新增 `MAX_SNAPSHOT_BYTES = 4 MiB` 与 `MAX_SNAPSHOT_KEY_BYTES = 4096`；`ensureSnapshotDir` 对已有 POSIX 快照目录若权限宽于 `0700` 尽力 `chmod 0700`。
- 新增 `readSnapshotFileText(dir, name)`：父目录 `lstat` 拒绝符号链接（读取返回空/跳过），记录文件 `lstat` 拒绝符号链接/非普通文件/超过 4 MiB，POSIX 以 `O_RDONLY | O_NOFOLLOW` 打开并在句柄 `stat` 上二次校验类型与上限；`hasEncryptedSnapshots`、`migrateLegacySnapshots`、`loadRecord` 全部复用该读取器，`listOsSnapshots`/`readOsSnapshot`/`readLatestOsSnapshot` 不再跟随链接读取任意文件。写入/迁移路径仍由 `ensureSnapshotDir` 拒绝符号链接目录；快照根为普通文件（非目录）时 `snapshotNames` 继续抛错以便调用方发现配置错误。
- 密钥读取在已有 `lstat` + `O_NOFOLLOW` 基础上增加 4096 字节上限；超限密钥直接报 `snapshot key file is corrupt`。

### 15.3 R21 面板预览键名与无障碍 testid（`client/os-panel.ts` / `i18n.ts`）

- 快照 dry-run 预览除计数外展示将要设置/删除的具体键名（最多 8 个，超出以 `os.snapshots.moreKeys` 显示剩余数量），不展示任何值；新增 `os-snapshot-preview-set-<scope>-<rev>` 与 `os-snapshot-preview-unset-<scope>-<rev>` testid。
- i18n 中英同步新增 `os.snapshots.{previewSet,previewUnset,moreKeys}` 3 组键；预览为空时不渲染键名块，仍保留原有确认/取消/告警语义。

### 15.4 R22 可配置 PATH 用户可写根（`system/{safety,service,sync}.ts`、`tools/env-tools.ts`）

- `inspectPathValue` 选项新增 `extraUserDirs?: readonly string[]`，在默认环境派生根（或显式 `userDirs`）之后追加并做归一化去重；`userDirs` 原有“替代环境派生根”语义保持不变。
- `Config` 新增 `pathUserDirs?: string[]`（schema 默认 `[]`，最多 32 条、每条去首尾空白且长度不超过 4096，忽略非字符串/空项/重复项）；`EnvSystemService.safetyReport(options?: SafetyReportOptions)` 合并配置根与单次 `extraUserDirs`，将该限制用于真实 `safetyReport` 而不是仅停留在底层 API。
- `SystemTarget.safetyReport?` 签名接受可选 `SafetyReportOptions`（旧实现无参方法仍兼容）；`env_os action=safety` 新增 `extraUserDirs` 数组参数（宿主 schema 与 execute 双重校验，非法类型报 `E_VALUE_INVALID`），未传时保持无参调用；工具总数仍 44（环境 19）。
- 该能力把“家目录外自建普通绝对目录需用户评估”的边界变为可配置：配置 `pathUserDirs` 或调用时传 `extraUserDirs` 后，这些根之下的 PATH 段会按 `user-directory` + `hijack-order` 风险报告；未声明的目录仍需用户自行评估。

### 15.5 R19–R22 测试、回执与仍接受边界

- `pnpm test:coverage`：**1210 测试 / 87 文件**（core 276、system 257（Windows 252 passed / 5 skipped：5 例 POSIX 专属）、runtime 385、tools 124、client 168）；覆盖率 core 95.28/88.77/95.84/96.86、system 93.02/86.39/96.34/95.55、runtime 95.39/90.45/94.83/96.46、tools 97.70/88.37/96.53/99.00、client 96.37/88.04/96.47/98.22（语句/分支/函数/行）。新增 system R19 3 例、R20 4 例（其中 2 例 POSIX 专属条件返回）、R22 2 例及 tools R22 1 例。
- 仍接受的边界（v0.9.75 更新）：管理员/内核级绕过、同用户可读取 `snapshot.key`、Windows ACL 仅尽力、跨主机/共享盘并发、`dataDir` 不可用降级且恢复报错、恢复期间内存明文、PATH 启发式只识别已声明/环境派生的用户根（未配置的自建普通绝对目录仍需用户评估），以及极端并发下隔离期间再被第三个令牌占位的极窄窗口（不覆盖新令牌且回收前二次校验所有权）。v0.9.74 登记的 `.reclaim` 观察→删除 TOCTOU 已由 R19 的条件隔离校验回收收敛并从接受项移除。

## 16. v0.9.76 系统/用户 PATH 同步语义与收缩防护（R23）

### 16.1 真机取证与风险链

- 2026-12-19 只读取证本机注册表：`HKCU:\Environment\Path` 仅 1 段（`D:\JetBrains\nodejs\26.15.1`），而 `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment\Path` 仍有 56 段 / 1860 字符（含 `D:\JetBrains\nvm\node_global`、`D:\JetBrains\nodejs\26.15.1` 等）；`C:\Users\86156\.dsh\env\audit\2026-12.ndjson` 历史同步记录均为 `scope=user`，说明单段值来自插件写回而非系统镜像。
- 根因链：①`tools` 的 `syncScope` 把插件 PATH 条目的 raw 值（`prepend/append` 时只是新增的“一段”）直接传给 `syncSystemScope`；②`syncSystemScope` 对 `changes.set` 按整值写入 OS PATH；③`runtime activate` 首次在插件无 PATH 时从空基线组合，仅写入运行时目录；④`guardPathTransition` 只校验当前 PATH 中已出现的关键系统目录是否保留，1 段的新值若仍含某个关键目录即可通过，无法识别 56→1 的灾难性收缩；⑤`active()`/`current()` 只读插件账本，面板显示旧版本；⑥变量页“系统值”视图仍显示“新增”，实际写入插件 `user` scope（不是 HKLM/HKCU）。这条链可在用户未显式 `replace` 时把完整用户 PATH 收缩成单段，属于高风险可用性与安全边界缺陷。

### 16.2 R23 安全语义设计（OS 层）

- **OS 层合并基线**：`mergeScopePath({ current, value, strategy, windows })` 规定：`prepend`/`append` 以真实 OS PATH 为基线（保留所有未受管段，按平台规范化去重并移动已有重复段），`replace` 才整值替换；`mask`/空值不写入 OS 并返回警告；`syncSystemScope` 在移除 PATH 时只从插件 detach、不 `unset` OS PATH。这样插件内 `append "D:\new"` 永远不会把 OS PATH 缩成单段。
- **收缩守卫（纵深冗余）**：`guardPathTransition` 新增 `path-shrink` 硬拒绝：当原 PATH ≥2 段、目标段数更少且（目标 ≤1 段 或 目标段数×3 ≤ 原段数）时阻断，除非调用方显式 `allowPathShrink:true`。该检查位于关键系统目录检查之后，保持既有 `path-critical-segment` 错误原因优先。用户确认的插件计划（`applyPlan`/`env_rollback` 同步）与系统快照恢复显式放行；`runtime activate` 不放开守卫，任何组合结果异常收缩都会被拦截。
- **工具层预合并**：`env_set` 在 OS 同步域（`user`/`sys` 且同步开启且存在 `envSystem`）对 PATH 的 `prepend/append` 先读 OS 当前值并调用 `mergeScopePath` 生成完整合并值，再以 `replace` 写入插件计划（保持账本可回滚且同步为完整值）；OS-synced PATH 的 `mask` 直接报 `E_STRATEGY_INVALID`；`env_unset PATH` 只 detach。`env_bundle` 的 raw 条目由 OS 层合并兜底，运行时激活会把 OS-only 段并入组合基线。
- **运行时激活与失败恢复**：`activate` 在组合 PATH 前读取 live OS PATH，`mergePathBaseline` 将 OS-only 段并入组合基线；`syncScopeKeys` 支持 options 且激活写入 `allowPathShrink:false`；`undoActivation` 捕获操作前 `osPathBefore`，失败或回滚后显式以 `replace` + `allowPathShrink:true` 恢复原 OS PATH。
- **真实环境版本显示**：`active()` 先读 OS 系统环境版本，再读用户环境，最后回退插件账本；`current(id, "user"|"sys")` 先读对应 OS 环境值（`envKey` 或 PATH 版本推断），再回退旧账本/envKey；`versionFromEnvValues` 同时识别 `envKey` 值与 PATH 中包含 `spec.root` 的版本段。版本显示不再滞后于真实系统 PATH。性能上 `list()` 并行预读 OS `sys`/`user` 一次并由 `active(spec, preloaded)` 复用（9 族 18 次读→2 次），`runtime_list` 在作用域查询时使用 `currentMany(ids, scope)` 只读一次 OS 环境再批量解析。

### 16.3 前端写入目标与提示

- 编辑弹窗展示 `scopeLabelOf(scope) · scope`，新 PATH 条目默认策略由 `replace` 改为 `append`；OS 作用域隐藏 `mask` 并展示同步提示与 `replace` 警告（`edit-path-scope-hint`/`edit-path-replace-warning`），提示用户 `append/prepend` 保留现有项、`replace` 才整体替换。
- 变量页“系统值”视图标题改为“系统值（操作系统环境）”，隐藏搜索/筛选/导入/导出/新增按钮（避免误写插件 `user` scope），显示 `os-scope-hint` 与 `os-write-target-hint`：系统值视图只对照 OS 实际环境，要修改系统环境/系统 PATH 请切到 `sys` 作用域（需开启机器级写入并以管理员运行 DSH），要修改当前用户环境请切到 `user` 作用域。
- 运行时页更新 `user`/`sys`/`project` 激活确认文案，并在“当前生效”后标注“系统环境”/“用户环境”来源；新增中英 17 组 i18n 键。

### 16.4 Windows 广播超时鲁棒性

- `system/windows.ts` 的 `SendMessageTimeout` 返回超时从 5000 ms 降为 100 ms：该参数按顶层窗口逐个累加，桌面挂起窗口多时实测可达 ~9.6 s，导致写后广播与测试超时；`execFile` 总超时从 8000 ms 调到 10000 ms 以覆盖广播与回读。修复后本机实测广播耗时约 0.86 s，`windows-posix.test.ts` 28/28 通过。

### 16.5 R23 测试、回执与仍接受边界

- `pnpm test:coverage`：**1231 测试 / 90 文件**（core 276、system 269（Windows 264 passed / 5 skipped：5 例 POSIX 专属条件返回）、runtime 389、tools 129、client 168）；覆盖率 core 95.28/88.77/95.84/96.86、system 93.11/86.57/96.42/95.59、runtime 95.03/89.94/94.78/96.23、tools 97.57/88.42/96.56/98.93、client 96.37/88.04/96.47/98.22（语句/分支/函数/行）。新增 system `path-sync-r23.test.ts` 12 例、tools `env-path-sync-r23.test.ts` 5 例、runtime `path-environment-r23.test.ts` 4 例；`i18n:check` 646/646、静态 0/0、模板 147/147。
- 仍接受的边界（v0.9.76 更新）：真实 `HKCU:\Environment\Path` 已被历史写入损坏为 1 段，原始值无法可靠推断，插件不自动还原；仅保证后续 OS 同步 `prepend/append` 以当前 OS PATH 为基线合并并受收缩守卫保护，用户可手动补回历史条目或经系统快照/环境配置恢复。`env_bundle` PATH raw 条目由 OS 层与 runtime 基线兜底；通用 `env_rollback` 对“此前插件无 PATH 条目”的快照只 detach，不自动恢复 OS PATH（runtime 激活失败路径 `undoActivation` 已显式恢复）；系统值页不提供直接编辑 HKLM/HKCU 的独立表单，统一指引切到 `sys`/`user` 作用域。其余继续接受边界同 §15.5（管理员/内核级绕过、同用户可读 `snapshot.key`、Windows ACL 仅尽力、跨主机共享盘并发、`dataDir` 降级、恢复时内存明文、未声明自建用户根、隔离期间再被第三令牌占位的极窄窗口）。宿主 `engines.dsh` 仍只声明下限 `>=0.2.3-alpha.2`、不限制上界，旧宿主缺 `envSystem`/新方法时按能力探测与既有降级路径处理。

## 17. v0.9.80 用户作用域无管理员路径与默认 Home 命名安全边界（R27）

### 17.1 权限边界研究结论

- **运行时安装与切换**：内置运行时默认安装根位于插件用户数据目录（`<dataDir>/runtimes` 或用户目录下的等价位置），适配器只扫描配置根与额外只读根；`runtime_use` 的 `project`/`session`/`profile`/`dshGlobal`/`user` 作用域均不需要管理员权限——其中 `user` 作用域在 Windows 写入 `HKCU\Environment`（`reg.exe` 当前用户注册表，无需提权）与用户 PATH，在 POSIX 写用户 shell 受管块（`~/.profile` 等），只影响当前用户。
- **Windows 机器级（`sys`）不可绕过**：`HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment` 的写入受 Windows ACL/UAC 约束，普通权限进程不能修改；插件保持“机器级写入默认关闭、管理员进程中显式开启才可写”的既有安全边界，不静默提权、不绕过 UAC。真机只读测试在普通权限下确认 `writable=false`，`sys` 写入被拒并提示改用用户作用域。
- **POSIX 用户级**：用户 shell 受管块写入家目录文件，无需 root；系统级 rc 目录不可写时走既有只读/降级路径，不改变权限。
- **非管理员体验闭环**：`MachineModeBar` 始终提供“改用用户作用域（无需管理员）”（`data-testid="machine-user-scope"` 与 `machine-user-scope-hint`）；运行时页对 `sys` 作用域显示横幅并可一键切到 `user`（`runtime-sys-scope-hint`），`user` 作用域显示说明（`runtime-user-scope-hint`）；变量页系统值/只读提示提供 `os-switch-user-scope`（切回 `user`、`owned` 视图并清筛选）；`system` 的 sys 禁用、同步不可写 reason 与 Windows 提权错误补充 user scope 无管理员提示；`runtime_use` 工具描述明确五个作用域均不需要管理员权限。

### 17.2 默认 Home 命名与迁移的安全/兼容边界

- 默认 Home 变量改为 `工具名_HOME`（`NODE_HOME`/`NPM_HOME`/`PNPM_HOME`/`PYTHON_HOME`/`GO_HOME`/`RUST_HOME`）后，OS 写入只操作当前 `spec.envKey` 与受管 PATH 段；旧 `DSH_*_HOME` 变量值本身不自动删除（避免误删用户自有配置），重新 `runtime_use` 时 `managedSegments()` 识别旧变量渲染的 PATH 段（原样/按 env 展开/按受管段展开）并从受管 PATH 中移除，防止旧路径残留造成版本错乱。`runtime.json` 读取（`loadDoc` 与并发合并前的 `readDiskDoc`）剪除等于当前内置默认值的 `envKeyOverrides`，保留真正自定义覆盖，防止旧版“改用 NODE_HOME”建议在升级后显示假覆盖或复活；`normalizeDoc` 不触碰其他字段与历史变量。
- `ctx.shellEnv` 受管桥保持固定 9 个 `DSH_*` 键（宿主 `dsh-shell-env` 只允许 `DSH_*`），只贡献当前活动内置运行时的安装根、跳过 secret/ref/空值；标准 `工具名_HOME` 不会直接进入宿主贡献者，符合宿主命名空间约束。项目 `.env` 不再因默认 `DSH_*_HOME` 名称触发 `dsh-app-boot` 的 `DSH_` bootstrap 拒绝（其他 `BOOTSTRAP_NAMES`/`BOOTSTRAP_PREFIXES` 限制仍有效）。
- 版本推断安全：族别名表带段边界并大小写不敏感，避免 `PyCharm` 等目录名被 `py` 误匹配；`underRoot` 仅使用当前 spec 的 `root`/`installRoots`/适配器解析根，不扩大可命中根范围；版本来源变化只影响展示与 `current` 结果，不改变 PATH 写入与权限边界。

### 17.3 R27 验证与仍接受边界

- `pnpm test:coverage`：**1269 测试 / 95 文件**（core 276、system 271（Windows 266 passed / 5 skipped）、runtime 425、tools 129、client 168）；覆盖率 core 95.28/88.77/95.84/96.86、system 93.12/86.67/96.42/95.59、runtime 95.24/90.29/95.06/96.32、tools 97.57/88.42/96.56/98.93、client 96.37/88.04/96.47/98.22（语句/分支/函数/行）；`i18n:check` 687/687、静态 0/0、模板 138/147。E2E：沙箱 95/95、工具卡片 17/17、真机只读 24/24、真实配置 11/11、宿主 rc.4 与 npm 单包装配各 4/4。
- 仍接受边界（v0.9.80 更新）：Windows `sys`（HKLM）写入仍需管理员与机器级写入开关（安全边界，不绕过）；旧 `DSH_*_HOME` 变量值保留不自动删除；`runtime.json` 冗余 `envKeyOverrides` 静默剪除；§16.5 已登记的真实 `HKCU` PATH 历史损坏不自动还原等接受项继续有效；`engines.dsh` 仍只声明下限 `>=0.2.3-alpha.2`、不限制上界，无新增宿主 API 依赖。

## 18. 宿主进程 PATH 增量同步的安全不变量与残余边界（v0.9.89 / R36）

- **威胁变化与授权边界**：R36 为解决“用户环境变量 PATH 无用”，首次允许插件修改**自身宿主进程**的 `process.env.PATH`。该动作不扩大 OS 写入权限，也不新增宿主 API/工具入口：触发点被限定为已通过写前门禁、快照、Provider 写入、回读校验与失败回滚的 `user`/`sys` PATH 写入（或 `syncSystemScope` 的只读补缺 `reconcileHostPath`）；未显式传入 `hostEnv` 的库调用、测试、默认构造的服务均不触碰真实进程环境。
- **安全不变量**：
  1. **最小面**：仅写 PATH 键，不写入/修改其他变量、密钥、`DSH_*`；报告仅含计数、稳定 reason 与告警文本，不返回路径值；`ctx.shellEnv` 仍拒绝 PATH、启动 `.env` 禁止 PATH 的宿主边界不变。
  2. **增量不重建**：在宿主现有 PATH 上叠加增量，保留 launcher 注入项、另一作用域与未知段；不整段替换，避免丢失宿主运行时/调试器/容器注入路径。
  3. **成功后才同步**：OS 写入、校验或回滚任一失败时不改宿主环境；同步本身异常降级为 `livePath.reason="apply-failed"` 告警，不回滚已成功的 OS 写入，也不抛出中断主流程。
  4. **有界展开**：Windows `%VAR%` / POSIX `$VAR` 展开最多 8 轮、结果 65536 字符上限；只读取 hostEnv/otherScope/目标作用域变量，未解析变量段不写入宿主 PATH 并产生告警，防止未知占位符被静默当作有效路径。
  5. **删除保护与精确计数**：按 prior/next 计数差移除，仅从尾部（Windows `user`/POSIX）或头部（Windows `sys`）扫描；系统关键段（`%SystemRoot%\system32`、`C:\Windows`、`C:\Windows\System32\Wbem`、PowerShell 路径、`/bin`、`/usr/bin`、`/sbin`、`/usr/sbin`、`/usr/local/bin` 等）与另一作用域仍提供的段即使计数差 >0 也不移除；重复段按差值逐份移除，不误删无关副本。
  6. **读取失败不扩大删除**：`otherScope` 读取失败时降级为 `undefined`，跳过 otherScope 保护但绝不因读取失败而多删；`reconcileHostPath` 以空 before 补缺，只增不删。
  7. **既有安全边界不变**：PATH 删除仍只从插件作用域 detach，不清空 OS PATH；`guardSystemWrite` 仍拒绝新增含 `%` 的 Windows PATH 段；真实 `HKCU\Environment\Path` 历史缺失不自动还原；真机验证保持只读，不写入真实 HKCU/HKLM 做破坏性试验。
- **生命周期与残余风险**：进程内 PATH 同步不落盘；插件卸载/禁用**不回滚**当前宿主进程 PATH（与 OS 实际值保持一致，避免留下半同步状态），进程退出后自然消失；`app.relaunch()` 继承已同步的 `process.env`，因此重启后的新宿主在加载前即携带正确 PATH，而之后 OS 再次被外部修改时仍需重新触发写入或 `reconcileHostPath`（宿主启动早于外部 OS 修改的 stale PATH 场景）。若用户在插件之外用其他工具修改 OS PATH，本插件不会轮询热更新宿主进程 PATH（无官方通知/API，避免后台改写进程环境）；其他用户环境变量不做热同步（`dsh-subprocess` 仅保留普通父进程变量，`DSH_*`/密钥会被清洗；如需即时传递请用项目/会话作用域或 `ctx.shellEnv` 的 `DSH_*` 桥）。`engines.dsh` 仍只声明下限 `>=0.2.3-alpha.2`、不限制上界。
