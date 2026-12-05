# 织光画布协作核心

提供 Yjs 文档、Tiptap 绑定、增量接受、协作会话、个人撤销、journal、重连查证和版本恢复原语。

生产运行时由 `pnpm start` 独立启动。Compose 服务名是 `canvas`，Go 调用 `grpc://canvas:4402`，`canvas:4400` 提供健康检查及内部 HTTP 兼容接口。前端消费 `@glowloom/canvas` 的共享子路径。架构与职责见[设计 17](../workspace/content/design/17-画布Yjs协作编辑设计.md)。

在本目录执行 `pnpm install --frozen-lockfile` 和 `pnpm build`，再安装前端本地依赖或运行 Go 协作集成测试。`pnpm test` 会先编译，再对产物运行测试。

本包只计算候选，不直连业务数据库，也不广播。Go 负责业务校验、持久化和提交后广播；测试内存存储不作为运行时后备。Go 接口与协作服务接线的实施状态以根目录 BACKLOG 为准，不能将核心测试通过等同于多人服务已经启用。

最初导入的 JavaScript 基线及逐文件摘要见 `source-manifest.json`；第三方许可见前端公开许可声明。

## 浏览器编辑器与应用宿主

`frontend/src/components/canvas-editor/` 维护编辑器源码。`frontend/src/components/canvas/` 负责账号与空间、业务适配及协作会话装配。正式 `/canvas` 通过 `YjsCanvasWorkspace` 使用编辑器与技能工作流。源码归属见[设计 10](../workspace/content/design/10-画布交互设计.md)。

React、Tiptap、ProseMirror、Yjs 的实例一致性由前端包边界测试检查。服务 Dockerfile 使用协作运行时代码与私有 RPC 合同；前端 UI 由 Next.js 编译。来源清单记录最初导入的历史路径，许可见前端声明。

验证命令：

- Canvas 与前端构建及验证见 [CI 工作流](../.github/workflows/ci.yml)。
- 独立交互夹具：在 frontend 执行 `pnpm canvas:browser`，打开 `/tests/browser/canvas.html`。夹具使用合成数据，不代表真实身份、供应商或生产接受。

存储评估见[SQLite 调研](../workspace/content/research/58-2026-11-16-画布存储压力与SQLite适配评估.md)，实际验证见[计划13](../workspace/content/plan/13-画布编辑与素材实施计划.md)。
