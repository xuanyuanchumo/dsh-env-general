# Changelog

本文件记录面向使用者的版本变化，格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [SemVer](https://semver.org/lang/zh-CN/)。发布门禁要求顶部版本段与 `VERSION`、发布标签 `v<version>` 一致，并由 `release.yml` 提取为 GitHub Release 说明。

## [0.9.90] - 2026-12-23

### Added

- 单写者锁新增 OS 进程创建时间探测：Windows PowerShell/CIM、Linux `/proc`、其它 POSIX `ps`，用于识别 PID 复用导致的陈旧 `.dsh-env.owner` 标记（5 秒容差、5 秒超时、4 KiB 输出上限）。
- 新增 `check:release` 发布闭包门禁、`CHANGELOG.md`、`CONTRIBUTING.md`、PR 模板、CODEOWNERS 与 `.dsh/git-dev-kb.yml` 工程规范配置。

### Changed

- `packages/core/src/index.ts` 的 `apply()` 仅捕获 `E_STATE_LOCKED`：记录告警后让 DSH 宿主继续启动，`envCore` 保持 fail-closed，工具/面板返回 `E_STATE_LOCKED`；其它初始化错误仍上抛。
- 发布工作流统一最小权限、action 固定 40 位 SHA、`package-manager-cache: false`、Release 资产只追加不覆盖、npm 预发布使用 `next` dist-tag，并补充 build provenance 与 registry 可见性轮询。

### Fixed

- 修复旧 DSH 进程退出后 PID 被无关进程复用时误判活锁、导致整个 DeepSeek Harness 无法启动的问题；探测不可用时保守判活，不误抢活锁。
- 修复 `main` 分支与 `v*` 标签缺少 Rulesets 保护、PR 未强制走 CI 与变更日志无发布闭包校验的问题。

### Security

- 发布流程遵循 GitHub OIDC Trusted Publishing 与 npm provenance；GitHub Release 资产附加 build provenance attestation；CI 仅授予 `contents: read`。

## [0.9.89] - 2026-12-21

### Added

- OS 环境变量 PATH 写入成功并回读校验后，增量同步当前 DSH 进程 `process.env.PATH`，使模型 Shell 与子进程立即看到更新；新增 `reconcileHostPath` 与独立子进程 E2E。

### Fixed

- 用户反馈“用户环境变量 PATH 无用”：解决 DSH profile-free 模型 Shell 继承旧 `process.env`、仅写注册表/profile 不能立即生效的问题。

## [0.9.88] - 2026-12-21

### Changed

- 仓库根改为 `private` 的 `dsh-env-general` bundle 门面，指向已提交的 `github-package/` 自包含直装产物，兼容 `dshmarket` 更新目标丢失 `path:/github-package` 的情况。

## [0.9.84] - 2026-12-20

### Fixed

- 收敛跨平台门禁（Linux/Ubuntu 测试确定性、PowerShell 冒烟超时）与配置保存重试取消（`saveRetryEpoch` / `cancelSaveRetry()`）。

### Security

- 发布面收敛为唯一公开包 `dsh-env-general`；单包内联五层实现，CI 双平台门禁与标签溯源约束发布。