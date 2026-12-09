# Canvas 服务工程规范

- 按 [Yjs 协作设计](../workspace/content/design/17-画布Yjs协作编辑设计.md) 维护职责。Canvas 运行时计算协作候选，Go 负责鉴权、接受、持久化和广播，浏览器编辑器由前端维护。
- 共享协作逻辑放在浏览器和服务端都能运行的内核。服务监听、鉴权和限流放在运行时边界。修改公共导出时同步验证类型声明与前端调用。
- 修改传输或会话时，从外部数据校验入手，验证拒绝后复用、乱序、重连和旧数据兼容。跨服务协议变更同时验证受影响的 Go 和前端入口。
- 遵循 [项目 NestJS 服务规范](../workspace/PROJECT.md#nestjs-服务) 与 `agent/` 分层规范。`src/config/` 维护环境配置，`src/common/` 维护跨模块守卫与错误分类，`src/modules/runtime/`（含 `http/`、`grpc/`、`engine/`）维护 HTTP 和 gRPC 候选计算，`src/modules/health/` 维护 HTTP 健康检查。使用 `pnpm exec nest generate` 生成 Nest 组件。
- 用 `pnpm proto:generate` 从 Go 的 Proto 合同生成 TypeScript 绑定。用 `pnpm lint`、`pnpm format:check` 和 `pnpm typecheck` 检查源码。
