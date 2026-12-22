# 参与贡献

本仓库按 `dsh-plugin-git-dev-kb` 的 Git/GitHub 工程规范管理：PR 评审、CI 门禁、标签驱动发布、可追溯变更日志。

## 分支与提交

- 禁止直接在 `main` 开发或推送；从最新 `main` 创建短生命周期分支。
- 分支命名：`feature/<ISSUE>-<slug>`、`bugfix/<ISSUE>-<slug>`、`hotfix/<ISSUE>-<slug>`、`release/<x.y.z>`，slug 为 3–40 位小写字母/数字/连字符（`[kb:branch/naming@1.0.0]`）。
- 提交首行：`type(scope): subject`，type 为 `feat/fix/docs/style/refactor/perf/test/build/ci/chore/revert`，subject ≤ 72 字符、无句末句号（`[kb:commits/message-format@1.0.0]`）。
- 仓库级规则写在 `.dsh/git-dev-kb.yml`，与 `dsh-plugin-git-dev-kb` 校验/门禁配置保持同一份来源。

## Pull Request

1. 推送分支后用 `gh pr create --base main --fill`（或 GitHub 页面）创建 PR，标题带 type 前缀。
2. 描述使用 `.github/PULL_REQUEST_TEMPLATE.md`，必须包含「测试说明」「影响面」，并写 `Closes #<issue>` 或 `no-issue`（`[kb:pr/pr-template@1.0.0]`）。
3. 至少通过 `pnpm gate` 与 `pnpm check:release`；GitHub Actions `ci` 在 Ubuntu 与 Windows 上运行同一门禁。
4. 通过评审与必需检查后使用 **Squash merge** 合并并删除分支；`main` 要求线性历史、禁止强推与删除（`[kb:branch/protected-baseline@1.0.0]`）。

## 本地门禁

```bash
pnpm install --frozen-lockfile
pnpm gate              # engine/compat/version/eol/publish-surface/i18n/build/check/coverage/docs/check:release/package:github
pnpm check:release     # VERSION/清单/CHANGELOG/工作流发布闭包
pnpm verify            # gate + 沙箱/工具卡片/首屏/真机只读/PATH 热传播 E2E（需本机 Chrome 与 DSH）
```

## 发布流程

- 版本号以根 `VERSION` 为单一来源，同步更新 `CHANGELOG.md` 顶部版本段（Keep a Changelog）与 `pnpm version:sync`。
- 发布前更新 CHANGELOG 并在 PR 中合入 `main`；CI 全绿后创建附注 / 签名标签 `git tag -a vX.Y.Z -m "..."` 并推送（`[kb:release/semver-changelog@1.1.0]`）。
- 推送 `v*` 标签触发两个独立工作流：`release.yml` 创建 GitHub Release（附单包 tgz、github-package tar.gz、`SHA256SUMS.txt` 与 build provenance），`publish.yml` 通过 npm Trusted Publishing（OIDC + provenance）发布唯一公开包 `dsh-env-general`（`[kb:release/tag-driven-pipeline@1.1.0]`）。
- 发布纪律：已发布 tag 不可移动/删除/重建；同版本 registry 已存在时幂等跳过；已有 Release 只补传缺失资产，不使用 `--clobber`（`[kb:release/tags-releases@1.0.0]`）。
- 稳定版发 npm `latest`；带连字符的 SemVer 预发布发 `next` 并在 GitHub Release 标 prerelease。
- 五个实现层包保持 `private`，不得单独发布；`publish:check` 与 `check:release` 会拦截发布面漂移。

## 安全

- 不在仓库、工作流或日志中写入明文令牌；发布用 GitHub OIDC，CI 仅使用 `GITHUB_TOKEN` 只读权限。
- 工作流 action 固定 40 位 commit SHA、显式最小权限、配置 `concurrency` 与 `timeout-minutes`，发布任务禁用包管理器缓存（`[kb:ci/actions-permissions@1.2.0]`）。
- 发现凭据泄漏先轮换/吊销，再清理历史与告警。

## 文档与行尾

- 统一 LF、UTF-8 无 BOM；`.bat`/`.cmd` 使用 CRLF（`.gitattributes` 固化，`pnpm eol:check` 校验）。
- 行为、接口、安全边界或验证结果变化时同步更新 `docs/` 对应文档与 `docs/testing/00-测试报告.md`。