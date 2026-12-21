# dsh-env-general（GitHub 直装包）

这是从仓库构建出的单包分发包，五层实现已内联在 `vendor/`，无需 npm registry，也无需 pnpm workspace。

## 安装

DSH 桌面端与网页端共用 profile 机制，安装到桌面 profile：

```bash
dsh plugin --profile desktop add github:xuanyuanchumo/dsh-env-general#path:/github-package
```

安装到独立 Web profile（profile 不存在时先用 web 模板创建，否则只有 bare profile，启动后没有 Web 服务）：

```bash
dsh my-web --from-default-profile web --dump-config
dsh plugin --profile my-web add github:xuanyuanchumo/dsh-env-general#path:/github-package
dsh my-web --no-open
```

安装后重启 DSH。桌面端在左侧边栏点击「环境」；网页端从启动日志中的 URL 打开后同样点击「环境」。

仓库根也是同一个 bundle 的兼容门面（用于更新目标丢失 `path:` 选择器时仍能安装）：

```bash
dsh plugin --profile desktop add github:xuanyuanchumo/dsh-env-general
```

## 说明

- 安装源是 GitHub 仓库的 `github-package` 子目录；仓库根门面委托给同一份 `github-package/vendor`。
- 包名 `dsh-env-general`，声明 `dsh.bundle.patch`，装配 core / system / runtime / tools / client 五层。
- 不包含 prepare 构建步骤，安装时不需要允许 git 构建脚本。
- 本地包由 `pnpm package:github` 生成；源码仍是仓库 `packages/`。
