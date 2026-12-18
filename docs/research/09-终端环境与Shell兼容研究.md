# 09 终端环境与 Shell 兼容研究（v0.9.69）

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
2. 本项目写入注册表或 shell profile 只对 **之后新启动的独立终端** 与 **重启后的宿主进程** 生效；正在运行的 DSH 进程不会热更新 `process.env`。
3. 本项目管理的 `DSH_NODE_HOME` 等 `DSH_*` 变量若由子进程继承，会被 `dsh-subprocess` 清洗掉；当前 `shellEnv` 贡献者只能注册 `DSH_*` 键，无法注入 `PATH` 或其他前缀，且接口是同步冻结快照，因此本轮只登记宿主边界，不接入贡献者。
4. 依赖宿主 shell 自动看到插件变量的能力（例如“切换后当前模型 shell 立即可用”）不在 `profile-free` 契约内；用户需要新开终端或重启宿主，或由项目层在工具调用时显式注入。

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
- 剩余边界：fish 未安装，未做真机 source 验证；未实现 `ctx.shellEnv` 贡献者（`PATH` 不可注入且需同步快照/冲突处理）；宿主不读取 profile 的启动模式不会因插件写入而热更新；Windows shell 域只读。