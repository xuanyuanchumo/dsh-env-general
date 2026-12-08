# 06 对 dsh-env-general 的启示

## 一、可复用清单（MIT 许可，可借鉴代码，需保留版权声明）

| xse 资产             | 位置                                         | 复用方式                                                | 价值 |
| -------------------- | -------------------------------------------- | ------------------------------------------------------- | ---- |
| `Tool` 领域模型      | `xse-core/src/domain/tool.rs`                | 改造为 `Runtime` + `PackageManager` 两类实体            | 高   |
| `Version` 双版本字段 | `xse-core/src/domain/version.rs`             | 直接采用 `expected_version` / `real_version` / `status` | 高   |
| `EnvRules`           | `xse-core/src/domain/env_rules.rs`           | 扩展为 `ScopeRule`（加 strategy、scope、secret）        | 高   |
| 镜像选择与故障转移   | `services/mirror_selector.rs`                | 直接移植思路                                            | 高   |
| 切换事务与补偿       | `services/version_service.rs`                | 抽出 `TransactionGuard` 模式                            | 高   |
| PATH 冲突检测        | `services/env_version_service.rs`            | 改为"环境体检"模块                                      | 高   |
| 环境备份/快照        | `services/env_backup.rs`、`env_snapshots` 表 | 直接采用，加 diff                                       | 中高 |
| 下载与校验           | `services/download_service.rs`               | 保留断点续传 + 哈希校验                                 | 中   |
| 加密与钥匙串         | `encryption_service`、`keyring_service`      | 可参考，但密钥交给 vault 插件                           | 中   |
| 预设 TOML            | `resources/presets/*.toml`                   | 转为"运行时适配器清单"的镜像与校验配置                  | 中   |

**不建议复用**：`oauth_*`、`xse-sync*`、`xse-plugin` 运行时、主题社区、性能仓库、行为分析。

## 二、模型映射：从"工具维度"到"作用域维度"

xse 的模型回答"这个工具怎么装、装到哪、怎么写变量"。本项目要再回答"写到哪一层、怎么合并、冲突谁赢"。

| xse 概念                  | 本项目概念                 | 变化                                               |
| ------------------------- | -------------------------- | -------------------------------------------------- |
| `Tool`                    | `Runtime`                  | 增加 `manager: nvm/sdkman/pyenv/gvm/rustup/native` |
| `Tool.category`           | `Runtime.kind`             | 增加 `package_manager`（npm/pnpm/maven/gradle）    |
| `EnvRules.home_var`       | `ScopeRule.homeVar`        | 保留，但按作用域分表                               |
| `EnvRules.prepend: bool`  | `ScopeRule.strategy`       | 扩为 `override / prepend / append / mask`          |
| `EnvRules.extra_env`      | `ScopeRule.entries`        | 支持 `secret: vault_ref` 类型                      |
| `Version.expected/real`   | 同名字段                   | 直接继承                                           |
| `VersionStatus`           | 同名枚举                   | 增加 `Shadowed`（被更高优先级覆盖）                |
| `Environment(session_id)` | `SessionVar`               | 增加"合并生效"能力                                 |
| `.xse.toml`               | `.dshenv.toml` + `profile` | 增加 profile 维度                                  |

## 三、必须补齐的四项能力

### 3.1 六层作用域与合并

xse 只有 User / System。本项目需要：

```
sys < user < dshGlobal < profile < session < project
```

合并规则：

```
result = fold(merge, layers_bottom_up)
merge(low, high):
  high.mask      -> 删除该键
  high.override  -> 取 high 值
  high.prepend   -> high + sep + low（仅路径类）
  high.append    -> low + sep + high（仅路径类）
  未出现         -> 继承 low
```

验收：给定六层输入，输出确定且可解释；每一步能追溯到来源层。

### 3.2 版本管理器适配层

xse 自己下载安装。本项目应优先"编排"：

```ts
interface RuntimeAdapter {
  detect(): Promise<boolean>; // 本机是否安装该管理器
  listInstalled(): Promise<string[]>; // 已装版本
  listRemote(mirror?): Promise<string[]>; // 可装版本
  install(v): Promise<void>;
  uninstall(v): Promise<void>;
  activate(v, scope): Promise<EnvPatch>; // 返回要写入的环境变更
  homeDir(v): Promise<string>;
}
```

首批实现：`nvm`、`sdkman`、`pyenv`、`gvm`、`rustup`、`native`。
二期：`fnm`、`volta`、`pyenv-win`、`asdf/mise`。

**收益**：不重复下载，直接复用用户已有的版本库；切换语义与管理器一致，降低迁移成本。

### 3.3 密钥引用型变量

xse 的 `extra_env: HashMap<String, String>` 只能存明文。

本项目改为：

```ts
type EnvValue =
  | { kind: "plain"; value: string }
  | { kind: "path"; value: string }
  | { kind: "vault"; refId: string; vaultPlugin: string };
```

注入时才向 `@yyfather/dsh-token-vault` 取值，不落库、不进日志、UI 默认掩码。

### 3.4 项目级自动生效

xse 有 `.xse.toml`，但只有 CLI 手动 `apply`。

本项目需要：进入目录 → 命中 `.dshenv.toml` → 解析 `project` 层 → 与上层合并 → 提示或自动应用。这依赖 DSH 的会话上下文，不需要常驻守护进程。

## 四、应避免的五个坑

| 坑             | xse 表现                        | 本项目的约束                           |
| -------------- | ------------------------------- | -------------------------------------- |
| 平台化过早     | 61 张表、517 命令、9 页面       | 首版表 ≤ 20，命令 ≤ 150，页面 ≤ 6      |
| 单文件膨胀     | `version_service` 5,001 行      | 单文件 ≤ 800 行；按子域拆分            |
| 悬空链路       | 同步/插件/账号                  | 每个模块必须"命令 + UI + 测试"三件齐   |
| 文档超前于代码 | README 承诺零内置，实为 13 预设 | 文档只描述已验证行为                   |
| 交付卫生差     | 根目录 20+ 临时文件、单次提交   | 提交规范 + `.gitignore` + 版本单一来源 |

## 五、建议的首版模块划分

```
src/
├── core/
│   ├── scope/          六层作用域、合并引擎、冲突策略
│   ├── runtime/        运行时注册表、适配器接口
│   ├── adapters/       nvm / sdkman / pyenv / gvm / rustup / native
│   ├── env/            变量 CRUD、PATH 计算、备份、快照
│   ├── mirror/         镜像源、故障转移、测速
│   ├── vault/          密钥引用桥接
│   └── audit/          变更事务、审计日志
├── host/               DSH 插件 Host：工具注册、生命周期
└── client/             管理面板：总览、变量、运行时、快照、密钥
```

对应数据表（建议 12 张）：

```
runtimes           运行时定义
runtime_versions   已装/可用版本（含 expected/real/status）
adapters           适配器配置（管理器类型、路径、镜像）
scopes             作用域实例（profile/project 注册）
env_vars           变量（scope + key + value + strategy + secret）
env_snapshots      快照
snapshot_items     快照明细（支持 diff）
vault_refs         密钥引用
mirrors            镜像源
operations         操作审计
settings           全局设置
schema_version     迁移版本
```

## 六、最小验收场景（建议直接写成测试）

1. **合并正确性**：六层同名键，按策略产出唯一确定值。
2. **路径顺序**：`prepend` 的 JDK 17 必须排在 `append` 的 JDK 8 之前。
3. **掩码生效**：profile 层 mask 掉 user 层的 `HTTP_PROXY`，结果中不存在该键。
4. **密钥不落地**：vault 引用注入后，数据库与日志中均无明文。
5. **切换回滚**：适配器返回失败的版本，环境 100% 恢复到切换前。
6. **跨管理器冲突**：nvm 与 fnm 同时存在时，按用户选择的优先级取一个并给出提示。

## 七、结论

xse 的价值不在"功能多"，而在**把三个难点写通了**：

- 工具如何变成数据（TOML 驱动）
- 安装结果如何被信任（真实版本校验）
- 系统环境如何被安全改动（备份 + 事务 + 回滚）

本项目应继承这三点，把维度从"工具"扩展到"作用域"，把"自己下载"换成"编排已有管理器"，并把规模压到可维护区间。
