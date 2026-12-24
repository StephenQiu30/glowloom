# Agent 服务工程规范

- 目录和检查遵循[项目 NestJS 规范](../workspace/PROJECT.md#nestjs-服务)和[质量门禁](../workspace/PROJECT.md#4-质量门禁)。新增模块先确定状态与事务归属，Run 转换统一经过会话策略和仓储条件写入。
- 编写 Agent、A2A、MCP、Tool 或 Skill 前，查阅 [Agent 协作与协议工程规范](../workspace/PROJECT.md#agent-protocol-standards)，核对协议版本、官方合同、项目扩展和兼容验收。
- 改动运行时、模型调用或存储前，核对 [Agent 架构](../workspace/content/02-Agent运行时/design/01-Pi架构与技术选型设计.md#agent-stack-contract) 和 [运行网关与 Prisma 数据层](../workspace/content/02-Agent运行时/design/02-AI运行时网关与Prisma数据层设计.md)。跨 Go 边界沿强类型 RPC 或经授权的 MCP 工具接入。
- Go 持有业务事实、权限、审批和结算。项目原文与关系经授权工具读取，入模及展示前复核当前权限和版本。遵循[项目上下文设计](../workspace/content/07-短剧工作室与导演台/design/04-创作项目知识库设计.md#subject-occurrence)，禁止将项目材料写入个人记忆或 Skill 索引。
- 外部数据在传输边界收窄并校验。出站 HTTP 经共享客户端，Temporal Workflow 保持确定性，外部 I/O 由 Activity 承担。数据库事务内避免等待上游网络。
- 产品 Skill 从 [资源目录](resources/skills) 维护，按声明的合同和版本装配。产品行为变更验证注册和交付，跨进程变更覆盖取消、重试及回执。

- 会话模块协调 Run 生命周期。新增委派、审批、恢复或领域交付逻辑优先复用对应模块，按设计48核对入口与回执。
