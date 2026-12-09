# dsh-env-client

Web 面板与浏览器桥接层。左侧边栏入口「环境」打开后，可查看六层作用域、跨层生效值、导入导出变量、绑定项目作用域、从 `.dshenv.toml` 激活当前项目、转入/显示 Vault 引用、切换/锁定运行时、后台安装进度与取消、回滚快照、运行体检、下载审计 JSON/CSV；运行时页还可登记/编辑/注销自定义族，运行时族与版本可搜索过滤，支持批量检查更新，按族维护版本源（新增、覆盖、编辑、探测、删除、JSON 导入/导出，删除前二次确认），版本表显示 LTS 徽章，PATH 页可一键复制探测结果。

- 前端 bundle：`client.js`，由 DSH Web Client 的 `__ModuleLoader__` 加载；源码位于 `src/client/**/*.ts`，由 Vite 打包成该单文件。`contracts.ts` 定义宿主载荷字段，`hooks.ts` 提供数据、审计、更新检查、变量过滤与 Toast hooks；页面使用收窄 props 作为独立组件渲染，弹窗处理焦点与 Escape，根组件带错误边界。
- 类型检查：`tsc -p tsconfig.client.json`（独立 `strict` 配置，包含 DOM 与 React 类型）。
- 宿主路由：`/api/dsh-env/overview`、`/api/dsh-env/tool`、`/api/dsh-env/health`。
- 面板只接受本机回环请求，并且 `/tool` 只转发本插件的 37 个已注册工具。
- `overview` 通过可选 `envCore` 返回合并视图、最近审计与运行时锁定状态；密钥在 HTTP 边界统一掩码。
- 配置：`enabled`、`maxBodyBytes`、`timeoutMs`。
- 仓库：<https://github.com/xuanyuanchumo/dsh-env-general>

构建：

```bash
pnpm run build
```
