# Canvas 服务工程规范

- 按[设计59](../workspace/content/03-Canvas画布服务/design/01-独立Canvas服务架构设计.md)区分同一镜像内的两个进程。Go Canvas 接受、存储并广播独立画布修订，NestJS 按[设计17](../workspace/content/03-Canvas画布服务/design/06-画布Yjs协作编辑设计.md)计算候选。通用编辑器、React 组件和协作能力归 Canvas SDK，正式画布业务与页面归 frontend。迁移中的 Backend 路径逐项核对数据归属。
- 共享协作逻辑放在浏览器和服务端都能运行的内核。服务监听、鉴权和限流放在运行时边界。修改公共导出时同步验证类型声明与前端调用。
- 修改传输或会话时，从外部数据校验入手，验证拒绝后复用、乱序、重连和旧数据兼容。跨服务协议变更同时验证受影响的 Go 和前端入口。
- 遵循 [项目 NestJS 服务规范](../workspace/PROJECT.md#nestjs-服务)。`src/config/` 维护环境配置，`src/common/` 维护跨模块守卫与错误分类，`src/modules/runtime/`（含 `grpc/`、`engine/`）维护 gRPC 候选计算，`src/modules/health/` 维护 HTTP 健康检查。新增模块使用 `pnpm exec nest generate module modules/<feature>`。
- 用 `pnpm proto:generate` 从 Go 的 Proto 合同生成 TypeScript 绑定。用 `pnpm lint`、`pnpm format:check` 和 `pnpm typecheck` 检查源码。
