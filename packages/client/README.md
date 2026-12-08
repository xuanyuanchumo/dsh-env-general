# dsh-env-client

Web 面板与浏览器桥接层。左侧边栏入口「环境」打开后，可查看六层作用域、跨层生效值、导入导出变量、绑定项目作用域、转入/显示 Vault 引用、切换/锁定运行时、后台安装进度与取消、回滚快照、运行体检、下载审计 JSON/CSV。

- 前端 bundle：`client.js`，由 DSH Web Client 的 `__ModuleLoader__` 加载。
- 宿主路由：`/api/dsh-env/overview`、`/api/dsh-env/tool`、`/api/dsh-env/health`。
- 面板只接受本机回环请求，并且 `/tool` 只转发本插件的 30 个已注册工具。
- `overview` 通过可选 `envCore` 返回合并视图、最近审计与运行时锁定状态；密钥在 HTTP 边界统一掩码。
- 配置：`enabled`、`maxBodyBytes`、`timeoutMs`。
- 仓库：<https://github.com/xuanyuanchumo/dsh-env-general>

构建：

```bash
pnpm run build
```
