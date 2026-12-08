# dsh-env-client

Web 面板与浏览器桥接层。左侧边栏入口「环境」打开后，可查看六层作用域、跨层生效值、编辑变量、切换运行时、回滚快照与运行体检。

- 前端 bundle：`client.js`，由 DSH Web Client 的 `__ModuleLoader__` 加载。
- 宿主路由：`/api/dsh-env/overview`、`/api/dsh-env/tool`、`/api/dsh-env/health`。
- 面板只接受本机回环请求，并且 `/tool` 只转发本插件的 18 个已注册工具。
- `overview` 通过可选 `envCore` 返回合并视图；密钥在 HTTP 边界统一掩码。
- 配置：`enabled`、`maxBodyBytes`、`timeoutMs`。
- 仓库：<https://github.com/xuanyuanchumo/dsh-env-general>

构建：

```bash
pnpm run build
```
