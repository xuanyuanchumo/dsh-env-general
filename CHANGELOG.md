# Changelog

本文件记录面向使用者的版本变化，格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与 [SemVer](https://semver.org/lang/zh-CN/)。发布门禁要求顶部版本段与 `VERSION`、发布标签 `v<version>` 一致，并由 `release.yml` 提取为 GitHub Release 说明。

## [0.9.98] - 2026-12-25

### Fixed

- 原生安装版本请求先按锚定 `parseExactVersion` 判定精确版本，范围表达式（`^1.2.0`、`>=1.2.0 <1.3.0`、`1.2.0 - 1.2.3`、`~1.2.0`）、`2.x` 等通配与 `lts/latest/stable` 别名统一交给 `selectVersion` 解析，修复此前非锚定 `parseVersion` 提前截取首个 semver 导致范围上限/通配被忽略的问题；外部管理器回退内置下载同样仅对严格精确版本短路，其余请求走 `selectVersion`。
- `runtime_use`/`runtime_remove`/`runtime_lock` 的精确版本契约收紧为 `parseExactVersion`：拒绝 `^1.2.3`、`>=1.2.3`、`foo-1.2.3` 等范围/夹带文本并返回既有 `E_VERSION_NOT_FOUND`，避免静默截取版本导致误切换/误删/误锁；`v1.2.3` 与前后空白继续规范化为 `1.2.3`。
- `SourceIndexStore.forgetSequences(runtimeId, sourceId)` 按 `runtimeId|sourceId|` 分隔符边界清理 manifest 序列，修复 source id 前缀碰撞（移除 `foo` 误清 `foobar` 已接受序列）导致的重放保护削弱；无 `sourceId` 时仍按 `runtimeId|` 全清。
- `scripts/check-release.mjs` 的 `parseArgs` 接受可选 `--` 分隔符，修复 pnpm 11 将 `pnpm check:release -- --tag v0.9.98` 中的 `--` 原样传给脚本导致 `release.yml`/`publish.yml` 在 Release closure 步骤失败（`unknown argument: --`）的问题；首次 `v0.9.97` 发布因该缺陷中止且仓库 tag 保护规则禁止删除/移动，未产生 GitHub Release 或 npm 包，R45 以 `0.9.98` 正式发布。另修复 `publish.yml`：`Publish` 步骤清空 `setup-node` 占位 `NODE_AUTH_TOKEN` 并删除 user/project `.npmrc` 的 `_authToken` 行，确保 `npm publish` 走 GitHub OIDC trusted publishing；`v0.9.98` GitHub Release 由 `release.yml` 成功创建（3 资产），npm `0.9.98` 因 npmjs Trusted Publisher 绑定需账户 2FA 而由本地 `NPM_TK` 发布（`latest=0.9.98`，无 provenance），后续在 npmjs.com 绑定 Trusted Publisher 后可由工作流 OIDC 发布。

### Changed

- 安装弹窗支持版本范围与预发布：提示精确版本及 `24.x`、`>=20 <22`、`^20.0.0`、`~20.11.0`、`lts/latest/stable`，空校验文案改为“请输入版本号或版本范围”；新增“包含预发布版本”开关以 `prerelease: true` 重新查询 `runtime_versions`；候选 chip 显示 LTS codename/flag、非 `latest` channel 与预发布标签（新增纯函数 `runtime-install-model.ts` 及英文词条 5 条，i18n 字典 687→692）。
- `scripts/check-doc-numbers.mjs` 增加覆盖率棘轮校验：读取五包 `vite.config.ts` 阈值，要求不低于设计基线 90/85/90/90（语句/分支/函数/行），并与测试报告的阈值登记行双向一致。
- `packages/client/test/change-feed-waiters.test.ts` 四个实时等待用例改为 Vitest fake timers + 注入 `statFile`，消除并行覆盖率负载下的定时抖动（等待轮询、失败 watcher 退避重试、静默 watcher 重建、重叠 tick 跳过）。
- 新增回归测试 3 文件 6 例：`runtime/test/version-request-contract.test.ts`（4）、`runtime/test/source-index-prefix.test.ts`（1）、`client/test/runtime-install-model.test.ts`（1）；总测试 1423 / 154 文件（Windows 通过 1418 + 5 skip；core 338、system 296、runtime 468、tools 140、client 181）。`packages/client/client.js` 重建；手写文件 438 个（244 源码 + 163 测试/support + 31 脚本），最大 498 行（`runtime/test/runtime-lock.test.ts`）。
- 同步文档集与版本至 `0.9.98`（README、docs/README、需求附录 AD、设计 01 §42/02 §32/05 §24/06 §12.44/07 §40、测试报告 §2.115、实现说明 §5.78、审计 §153）。

### Security

- 收紧精确版本 API 输入解析并修复源索引序列清理前缀碰撞，降低误删已安装运行时与绕过 manifest 重放保护的风险；不新增工具/schema/错误码/诊断码/持久化字段/配置项，`engines.dsh` 保持 `>=0.2.3-alpha.2` 下限-only、无上界。

## [0.9.96] - 2026-12-25

### Added

- 新增 9 个测试共享 support 模块（不计入 Vitest 用例收集）：client `change-feed-support.ts`/`routes-support.ts`，runtime `flows-support.ts`/`signature-support.ts`/`service-coverage-support.ts`，system `redundancy-support.ts`，tools `env-os-support.ts`/`env-tools-support.ts`/`runtime-tools-support.ts`。
- 新增 7 个 E2E/基准脚本模块：`scripts/e2e-sandbox-{support,api,panel,runtimes,dialogs,finalize}.mjs` 与 `scripts/first-screen-helpers.mjs`。

### Changed

- 将 500 行单文件预算从 `packages/*/src` 扩展至 `packages/*/test` 与 `scripts`：`scripts/check-file-sizes.mjs` 现扫描 434 个手写文件，统一 500 行预算且零基线，最大 498 行（`packages/runtime/test/runtime-lock.test.ts`）。
- 18 个超 500 行测试文件按 describe/领域/测试阶段拆为 33 个新测试文件，测试用例数保持 1417（151 个测试文件）；原有断言、测试名称与公共导出不变；core 的 `project-file` watcher 用例落在 `project-file-watch.test.ts`，避免覆盖既有的 `project-watch.test.ts`。
- `scripts/e2e-sandbox.mjs`（1451 行）拆为薄入口加 6 个支撑/步骤模块，`scripts/first-screen.mjs`（521 行）拆为入口与 `first-screen-helpers.mjs`；步骤、检查数与输出契约保持不变。
- 文档集、版本与门禁同步至 v0.9.96：README、docs/README、需求附录 AC、设计 01 §41、设计 02 §31、设计 05 §23、设计 06 §12.43、设计 07 §39、测试报告 §2.114、实现说明 §5.77、审计 §152、CHANGELOG；7 份清单由 `sync-version.mjs` 同步至 `0.9.96`。

### Fixed

- 修复拆分后测试文件缺失的原有导入/常量引用、重复闭合括号与未使用局部变量；`e2e-sandbox-runtimes.mjs` 补齐遗漏的 `mkdir` 导入，沙箱 E2E 97/97 恢复全绿。
- 恢复被拆分脚本误覆盖的既有 `packages/core/test/project-watch.test.ts`（4 例），拆分产生的 watcher 测试改名为 `project-file-watch.test.ts`（7 例），core 测试数恢复到 338，全仓保持 1417 例。



## [0.9.95] - 2026-12-24

### Added

- 新增 R43 模块边界回归测试 4 个文件 / 7 例：`packages/runtime/test/architecture-r43.test.ts`（`EnvRuntimeService.prototype` 委托完整性）、`packages/core/test/architecture-r43.test.ts`（`EnvService.prototype` 委托与 diagnostics/store 兼容导出同一性）、`packages/system/test/architecture-r43.test.ts`（`EnvSystemService.prototype` 委托与 snapshot/POSIX 兼容导出同一性）、`packages/client/test/architecture-r43.test.ts`（i18n/text 汇编与 views/runtime-sources 兼容导出同一性）；总测试 1417 例 / 118 文件。

### Changed

- `packages/runtime/src/service.ts`（3991→75 行）拆为薄门面 `service.ts` + `service-base.ts`/`service-api.ts` 与 13 个领域模块（persistence/config/sources/versions/updates/install/jobs/activation/path-activation/path-settings/path-scan/runtime-detect/lock）；`sources.ts`（809→151）、`signature.ts`（781→171）、`download.ts`（723→99）、`config.ts`（702→299）、`version-files.ts`（681→361）、`types.ts`（659→356）、`pathprobe.ts`（551→434）、`adapters.ts`（529→410）按解析/格式/签名/下载/配置/类型/探测/适配器职责继续拆分，原入口保留兼容导出与委托。
- `packages/core/src/service.ts`（2842→62 行）拆为 `core-service-{base,host,facade}` + lifecycle/projectwatch/project/projectactivation/values/plans/journal/snapshots/apply 领域模块；`store.ts`（673→302）与 `diagnostics.ts`（584→493）分别拆出 `store-normalize.ts`/`diagnostics-format.ts`。`packages/system/src/service.ts`（921→57 行）拆为 `system-service-{base,host,facade,helpers,lifecycle,read,write,safety}.ts`，`snapshot.ts`（976→32）、`safety.ts`（916→425）、`posix.ts`（616→15）、`terminal.ts`（527→272）同步按 codec/store/guard/profiles 拆分。
- `packages/tools/src/env-tool-support.ts`（554→469）拆出 `env-tool-params.ts`；`env-core-tools.ts`（662→22）拆为 `tool-env-{list,get,os,terminal}.ts`；`runtime-tools-registry.ts`（524→30）拆为 `runtime-admin-tools.ts`/`runtime-source-tools.ts`；44 个工具名称、顺序、参数与返回 schema 不变。
- `packages/client` 17 个超过 500 行的源码文件全部按视图/动作/弹层/hook/词表/反馈职责拆分：`app.ts`（824→471）与 `app-shell.ts`（519→343）、`routes.ts`（603→493）、`change-feed.ts`（550→473）、`views.ts`（506→432）、`hooks.ts`（557→85）、`i18n.ts`（748→65）、`text.ts`（810→36）、`runtime-editor.ts`（788→13）、`runtime-actions.ts`（617→13）、`runtime-sources.ts`（1054→394）、`versions-modal.ts`（600→456）、`os-panel.ts`（851→452）、`overview.ts`（945→496）、`runtimes.ts`（852→354）、`terminal.ts`（809→278）、`variables.ts`（787→427）；`packages/client/client.js` 由构建确定性重建。
- `scripts/check-file-sizes.mjs` 默认预算 1100→500 行并移除 `runtime/core src/service.ts` 过渡基线；当前 243 个源码文件全部在预算内（最大 `overview.ts` 496 行），`pnpm size:check` 与 `pnpm gate` 继续作为强制门禁。
- 清理 runtime 拆分后遗留的 35 处未使用导入/参数与 core/system/runtime 门面声明合并误报，`pnpm -r run check` 五包均 0 error / 0 warning；版本升至 0.9.95（7 个清单同步）。

### Fixed

- 修复 client 拆分中 4 处 JSX 表达式拼接残留（`app-scope.ts` 的 `return const`、`versions-table.ts` 的尾逗号、`variables-*-view.ts` 的顶层条件缺失与 `filter` 参数未透传）以及 `terminal-sampling-view.ts` 非数组返回值被 spread 展开的运行时错误。
- 修复 `os-rows-view.ts` 调用 `statusBadge(ui, …)` 时 `ui.badge` 未透导致的 `badge is not a function`；补齐 `app-pages.ts` 的 `AnyRecord`、`terminal.ts` 的 `LaunchEnvironmentKeyView` 与 `runtime-sources.ts` 的格式常量导入。

## [0.9.94] - 2026-12-24

### Added

- 新增 `packages/runtime/test/architecture-r42.test.ts`（`download.ts` 对 `archive.ts`/`download-errors.ts` 兼容 re-export 同一性）与 `packages/tools/test/architecture-r42.test.ts`（19 个环境工具与 25 个运行时工具名称/注册顺序），共 2 例；总测试 1410 例 / 114 文件。

### Changed

- `packages/runtime/src/service.ts`（4534→3991 行）拆出来源索引/校验/激活/下载/归档领域模块：`source-index.ts`（`SourceIndexStore` + `SourceIndexHost`，TTL 缓存、in-flight 去重、来源健康/EMA/评分/延迟探测、manifest sequence 防重放与 `clear()` 释放）、`source-validation.ts`（`normalizeSourceInput`）、`activation-path.ts`（PATH 激活纯函数，`service.ts` 保留私有薄包装）、`download-errors.ts`（错误分类与重试/暂停判定）、`archive.ts`（归档条目/链接安全与解压）；`download.ts` 显式 re-export 归档与错误符号保持旧导入路径兼容。
- `packages/core/src/service.ts`（3050→2842 行）与 `packages/system/src/service.ts`（1113→921 行）各自新增 `service-contract.ts`，承接 `Config` 接口/Schema 与公共类型契约并在原入口显式 re-export。
- `packages/tools/src/runtime-tools.ts` 拆为装配入口与 `runtime-tools-common.ts`/`runtime-tools-install.ts`/`runtime-tools-path.ts`/`runtime-tools-registry.ts`，`env-tools.ts` 拆为装配入口与 `env-core-tools.ts`/`env-mutation-tools.ts`/`env-audit-tools.ts`；44 个工具名称、顺序、参数与返回 schema 不变。
- `packages/client/src/client/app.ts`（1215→814 行）迁出外壳与全部弹层/Toast 渲染到 `app-shell.ts`（`AppShellProps`/`renderAppShell`），状态与动作留在入口；`packages/client/client.js` 由构建确定性重建。
- `scripts/check-file-sizes.mjs` 默认预算 1400→1100 行，过渡基线收紧为 `packages/runtime/src/service.ts` 4000、`packages/core/src/service.ts` 2850（只减不增）；`--report` 当前 132 个源码文件、最大 3991 行。

### Fixed

- 修复 `architecture-r41`/`mirror-latency-r24`/`service-branches` 中通过旧私有字段访问缓存的白盒测试，统一改经 `internals.sourceIndex` 或 `sourceIndex.cache/inflight/health` 验证 `dispose()` 释放与来源健康/评分/延迟/去重行为。

## [0.9.93] - 2026-12-24

### Added

- 新增 `scripts/check-file-sizes.mjs` 与 `pnpm size:check`，并纳入 `pnpm gate`：`packages/*/src/**/*.ts(x)` 默认单文件预算 1400 行，超限即失败并提示沿职责边界拆分；`packages/runtime/src/service.ts`（4620）与 `packages/core/src/service.ts`（3120）登记过渡基线，`--report` 可查看 Top 15 与基线余量。
- 新增 `packages/runtime/test/architecture-r41.test.ts` 2 例：验证 `service.ts` 的 `Config` re-export 与包入口一致，以及 `dispose()` 清空 8 个读侧缓存 Map。

### Changed

- `packages/runtime/src/service.ts` 拆分配置 Schema、默认运行时、配置三方合并/冲突解析到 `config.ts`，平台常量与 `execFileAsync`/`majorOf` 到 `platform.ts`；`service.ts` 显式 re-export 原有 `Config` 与冲突/版本文件类型，`index.ts` 公共 API 不变。
- `packages/client/src/index.ts` 拆分为 `config.ts`/`meta.ts`/`faces.ts`/`http.ts`/`views.ts`/`routes.ts`，入口只保留 `name`/`inject`、兼容 re-export 与 `apply()`；HTTP 路由、ETag/SSE、安全守卫与视图行为不变。
- `packages/tools/src/env-tools.ts` 的共享支撑函数迁至 `env-tool-support.ts`，`env_project` 与 4 个 `env_vault_*` 工具迁至 `env-project-vault-tools.ts`，19 个环境工具名称、顺序与 schema 不变，既有公共符号继续从 `env-tools.ts` 导出。
- `EnvRuntimeService.dispose()` 同步清空 `adapterCache`/`rootCache`/`installedCache`/`locationCache`/`versionPathCache`/`indexCache`/`indexInflight`/`sourceHealth`，卸载/热重载后不再由旧实例持有读侧缓存引用。
- `scripts/check-doc-numbers.mjs` 的 `TOOL_NAMES` 白名单校验来源同步指向 `packages/client/src/http.ts`；文档集（需求/设计/实现/测试/审计/README）与版本 `0.9.93` 同步。

## [0.9.92] - 2026-12-24

### Added

- 新增 `CoreDiagnostics.pruneFailures(keep = 12)`：初始化成功后与日志裁剪一起异步保留最新 12 个月的 `audit/failures-YYYY-MM.ndjson`，非审计文件与其他目录不受影响；裁剪失败进入有界失败错误环。
- 新增 `EnvRuntimeService.dispose()` 与 `RuntimeJobs.shutdown(reason)`：插件卸载/热重载时取消持久化重试计时器、中止本进程运行中的后台任务并标记为 `interrupted`（`E_JOB_INTERRUPTED`），卸载后拒绝新的 `runtime.json` 写入；`packages/runtime/src/index.ts` 通过 `ctx.effect` 注册生命周期清理。

### Fixed

- 诊断脱敏现在覆盖带前缀/复合密钥名（`GITHUB_TOKEN`、`OPENAI_API_KEY`、`client_secret`、`access_token`、`AWS_SECRET_ACCESS_KEY`、`AWS_ACCESS_KEY_ID`、`SECRET_KEY`、`MY_PASSWORD`、`X-API-Key` 等）、JSON 引号键（`"password": "..."`）、短 Bearer 令牌与 URL 内嵌凭据（`scheme://user:pass@host`）；普通单词（如 `monkey=banana`）不受影响。
- 修复 `EnvRuntimeService` 持久化临时文件在写入/改名失败时遗留 `.tmp-*` 文件的问题；损坏的 `runtime.json` 在首次调用 `await loaded` 前不再产生未处理的 Promise 拒绝（`unhandledRejection`），调用方仍收到原始 `SyntaxError`。
- 修复 `.dshenv.toml` 的 `[env]` 使用普通对象判重导致 `constructor`/`toString`/`hasOwnProperty`/`__proto__` 等合法环境变量名被误报重复或被静默丢弃的问题；返回的 `env` 仍为普通对象且不发生原型污染。

## [0.9.91] - 2026-12-23

### Added

- 新增 `CoreDiagnostics` 与 `FileDiagnosticSink`：有界内存日志环（200 条）、失败环（50 条）、错误环（10 条）与异步待写队列（200 条），异步追加 `logs/plugin-YYYY-MM-DD.ndjson`（保留最新 7 个日文件）与 `audit/failures-YYYY-MM.ndjson`（仅元数据，不含变量值），写失败按 1s–60s 指数退避且不向业务抛错。
- 新增 `healthSnapshot()`（core、runtime 与 `/api/dsh-env/health`），返回 `ok|degraded|locked` 状态、初始化/审计归档/诊断落盘/运行时任务摘要；新增 `env_diagnose` 可选 `health`/`failures`/`logs` 视图与运行时任务 `logTail`（24 行 × 300 字符，脱敏截断）。
- 新增失败审计闭环：工具包装器、HTTP 路由与运行时后台任务失败统一记录 `source/op/code/message/traceId/scope/keys`；`traceId` 优先复用宿主 `exec.callId`，否则生成 16 位十六进制 id，并随错误响应、反馈诊断文本与心跳清单输出。

### Changed

- `packages/core/src/service.ts` 初始化/持久化/事件监听/审计/外部恢复失败接入统一诊断；`ctx.logger` 可选转发脱敏诊断行；`dispose()` 先清理诊断重试计时器并仅等待在途写入，保持同步 disposer 不拖住宿主 teardown。
- 面板 `/api/dsh-env/health` 在保留旧字段（`name/version/platform/host`）的基础上增量返回健康状态与诊断摘要；旧 core/runtime/test double 缺方法时结构化降级；`env_diagnose` 成功结果保持既有 schema。
- 文档补齐错误码表（`E_UNSAFE_WRITE`、`E_CHECKSUM_REQUIRED`、`E_SIGNATURE_INVALID`、`E_ARCHIVE_UNSAFE`、`E_FS_REMOVE_FAILED`、`E_HOST_INCOMPATIBLE`）并同步 `traceId` 语义与 R39 设计/契约/存储/测试记录。

### Fixed

- 修复面板路由本地校验失败（非布尔 enabled、缺 name、非法 args/choices/action、未知工具）误用普通 `Error` 导致响应缺少稳定错误码与追踪 id 的问题，统一归类为 `E_VALUE_INVALID` 或 `E_STATE_INCONSISTENT`。
- 将 Windows 单写者锁 PID 启动时间探测从 PowerShell CIM/WMI 查询优化为 .NET `Process.GetProcessById(pid).StartTime`，避免繁忙 Windows 主机上 WMI 冷启动超过 5 秒探测预算而退化为保守判活；R39 诊断锁态测试显式设置 20 秒超时，消除 CI 并发负载下的超时波动。
- 修复诊断落盘异常（包括 `getSink` 抛错、日志裁剪失败）可能逃逸到健康检查或写链的问题；所有诊断路径失败均降级记录到有界错误环并保持业务/健康响应可用，`summary()` 不再抛错。
- 控制字符清洗改为按码点扫描，避免 `no-control-regex` 告警并同时处理 `U+007F/U+2028/U+2029`。

### Security

- 诊断文本先折叠控制字符/换行并截断，再脱敏 Bearer 令牌与 `authorization/token/secret/password/passwd/api_key/access_key/cookie/credential` 的 `key[:=]value` 形态；失败审计只接受稳定字段与键名（最多 20 个），不接受变量值。
- 诊断文件位于 `<dataDir>` 下，路径逐段白名单校验防目录穿越，新文件 `0600`、父目录 `0700`；显式注入 store 的测试/自定义后端默认不落盘诊断（可用 `persistDiagnostics:true` 开启），避免意外副作用。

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
