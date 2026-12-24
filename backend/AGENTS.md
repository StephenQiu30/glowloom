# Go 后端工程规范

- 编写 Go、Gin Handler 或 GORM 适配器时，遵循 [Go 工程规范](../workspace/PROJECT.md#go-engineering-standards)，全服务统一采用 **Gin + GORM** 架构设计，按边界核对请求、上下文、事务与兼容验证。
- **数据访问强约束（非必要不手写 SQL）**：每张业务表在所属模块的 PostgreSQL 适配器中定义强类型 GORM 模型（含 `TableName()` 与显式列标签），JSONB 列须使用实现 `driver.Valuer` / `sql.Scanner` 的专用类型（避免 `pgx/v5` 将原始 `[]byte` 误编码为 `bytea`）。所有常规增删改查、条件筛选、分页、关联查询、行锁（`clause.Locking`）与冲突更新（`clause.OnConflict`）**必须使用 GORM 链式查询**，禁止在 Handler/Service 散落手写 `.Raw()` / `.Exec()` SQL；仅当业务依赖 PostgreSQL 专有原语（如事务级 advisory lock、复杂递归 CTE/窗口聚合）时，方可在适配器内封装为独立命名的参数化仓储方法并注明原因。
- 提供 AgentRuntime、MCP 工具或 Agent 业务能力时，遵循 [Agent 协作与协议工程规范](../workspace/PROJECT.md#agent-protocol-standards)，由业务 owner 维护 Schema、权限、效果和回执。
- 按 [Go 模块化单体设计](../workspace/content/04-Go核心服务/design/01-Go模块化单体架构与RPC集成设计.md) 维护业务模块。保持 `adapter → application → domain` 的依赖方向。由消费方定义小接口，通过构造函数注入依赖，跨边界显式转换数据。
- 以 [Google Go Style Guide](https://google.github.io/styleguide/go/guide) 为编码与评审准则。加上下文时保留可判定的错误链，沿调用链传递 `context.Context`。后台任务须有明确的所有者、取消条件和退出策略。
- 接口形状在拥有者的 Handler/DTO 或 `.proto` 中修改，再经项目生成命令更新下游合同。用模块公开接口或真实协议入口验证行为。应用适用的 [Go CI 门禁](../.github/workflows/ci.yml)。
- 按数据库所有权维护表结构。单体使用 [schema.sql](db/schema.sql)，独立 Canvas 服务使用 [canvas.sql](db/canvas.sql)，两者通过 `\ir` 加载各自模块和共享定义。存量库由授权管理员在发布前核对实际结构并受控升级。服务启动和运行阶段保持无 DDL，空库初始化只用于新库。

- 修改画布访问前对照[设计59](../workspace/content/03-Canvas画布服务/design/01-独立Canvas服务架构设计.md)核对目标库和命令入口。独立画布经生命周期 RPC 和授权接口协作，避免新增跨库直写。
