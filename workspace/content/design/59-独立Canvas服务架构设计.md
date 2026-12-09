# 独立 Canvas 服务架构设计

2026-12-09 确认的首要目标是 Canvas 自己提供 MCP，由 Agent 按创作意图自主读写画布。采用一次彻底切换，独立 Canvas 接管画布业务、持久化和实时协作，调用方统一迁到目标合同。本文定义目标架构与验证条件，尚待实施。现行部署见[总体架构](../../ARCHITECTURE.md)。

## 1. 设计目标、约束与对应规格

| 目标 | 完成条件 | 规格来源 |
| --- | --- | --- |
| Agent 自主操作画布 | Agent 注册 Canvas MCP 后按任务选择工具，能创建节点、分组和连线，也能读取和增量修改；提交后编辑器实时看到结果 | [Agent 服务需求](../requirement/33-Agent服务架构重构与技术选型需求.md) · [Agent MCP 设计](53-Agent推理链路与工具调用及MCP与RAG协同设计.md#441-官方-mcp-会话管理与独立-canvas-mcp-服务mcpmodule) |
| 单一数据权威 | Canvas 独占文档、节点、修订、协作历史及回执。Backend 通过 gRPC 访问，Agent 通过 MCP 访问。两个入口使用同一套领域规则与提交事务 | [项目创建需求](../requirement/07-项目与画布创建原始需求.md) · [画布数据需求](../requirement/08-画布数据库持久化与DAG需求.md) |
| 独立部署与扩容 | Canvas 服务与 Backend 分别发布、扩容和恢复。协作连接与提交在 Canvas 服务中运行，Yjs 候选计算可独立按负载扩容 | [实时同步需求](../requirement/09-画布WebSocket实时同步需求.md) · [协作编辑需求](../requirement/10-画布协作编辑需求.md) |
| 一次切换 | 新版 Frontend、Backend、Agent 与 Canvas 同批切换。旧接口、工具别名、数据写路径和配置回退同批退役。已保存画布、产品历史和仍有业务用途的提交结果离线迁入目标结构 | [PRD06](../prd/06-项目与画布创建及继续创作.md) · [PRD07](../prd/07-画布数据库持久化与DAG.md) · [PRD09](../prd/09-画布协作编辑.md) |

现行实现中，Backend 拥有 Go 画布存储与 MCP，现有 `canvas` 容器仅计算候选。创建项目、复制、Agent 证据和统计涉及直接读取画布表。迁移要把领域实现和调用者一起改到新所有者。 [现行 MCP](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/agent/adapter/http/mcp.go#L364-L482) · [接受事务](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/creation/canvas/adapter/postgres/yjs.go) · [项目创建](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/creation/workspace/adapter/postgres/create_project.go)

## 2. 关键场景与流程

```mermaid
flowchart LR
  UI[画布编辑器] -->|同源 HTTP| Backend[Backend]
  UI <-->|WebSocket| Canvas[Canvas 持久服务]
  Agent[Agent] -->|Canvas MCP| Canvas
  Agent -->|业务工具及运行授权| Backend
  Backend <-->|gRPC| Canvas
  Canvas --> Yjs[私有 Yjs 计算进程]
  Canvas --> DB[(Canvas PostgreSQL)]
  Canvas -->|已提交事件| Kafka[Kafka]
  Kafka -->|跨副本提醒| Canvas
  Kafka -->|业务事件| Backend
```

- **Agent 创建场景。** 在已获准画布上，Agent 根据指令决定是否先读现状、一次创建一组节点或局部修改。Canvas 原子提交后返回节点 ID 和修订号，浏览器接收实时变更。Agent 继续使用同一张画布和稳定节点 ID。
- **项目创建与复制。** Backend 分配稳定画布 ID 并记录待处理状态，调用 Canvas 创建或复制。Canvas 返回持久回执后，Backend 完成项目发布。重试按原操作 ID 查证。
- **人工协作与恢复。** 同一文档的人工编辑、Agent 命令和业务回写经过统一接受规则。连接先增量追赶，缺段或 epoch 变化读取当前快照。恢复历史安装新 epoch，并保留原有产品历史。

## 3. 备选方案与取舍

现有 Go 实现已包含画布领域、修订和回执规则，TypeScript 已包含 Yjs 与共享文档模型。目标方案迁移并收敛这两份现有实现。业务 RPC、MCP 和 WebSocket 部署在同一个 Canvas Go 服务中，随 Canvas 扩容。私有 Yjs 进程只做状态候选计算，可独立扩容。独立协作网关、消息中继和通用宿主插件框架退出本次设计。

| 决策 | 目标合同 |
| --- | --- |
| `DEC-CAN-SVC-01` 数据 | 一个 Canvas 逻辑数据库和专用角色，初次部署可复用现有 PostgreSQL 集群。Backend 与 Canvas 互相通过正式合同访问数据 |
| `DEC-CAN-SVC-02` 实现 | 一个 Canvas Go 服务拥有画布业务和连接，一个私有计算进程复用现有 Yjs 内核。MCP、gRPC 与实时编辑共用同一实现 |
| `DEC-CAN-SVC-03` 跨域 | 在库内使用本地事务。项目发布、素材映射、生成回写等跨域操作使用现有任务状态、稳定操作 ID 与结果回执 |
| `DEC-CAN-SVC-04` 协议 | 只发布一套 MCP 工具与结构化回执、一套业务 gRPC 和一套 WebSocket 协议。切换后客户端直接使用新合同 |
| `DEC-CAN-SVC-05` 切换 | 停写窗口内完成一次性数据迁移、验证和切换。同批删除旧路径与兼容代码 |
| `DEC-CAN-SVC-06` Agent | Canvas 自己拥有工具目录与执行，Agent 动态发现，Backend 签发有画布和动作范围的运行许可 |

## 4. 详细设计

### 4.1 职责与存储

| 所有者 | 职责 |
| --- | --- |
| Canvas | 文档、节点、边、正文、布局、节点输入版本、稳定引用、协作修订、历史及回执。画布编辑、文档查询、场景编译、MCP 和 WebSocket。独立备份与恢复 |
| Backend | 账号、组织、项目、分享权限、素材、生成与计费及正式作品。保存 Canvas ID 与发布回执。通过 gRPC 访问画布和通过事件维护必要的业务读取数据 |
| Agent | 理解用户意图，按受权运行选择工具。画布能力来自 Canvas MCP，业务和媒体能力来自 Backend |
| Yjs 计算进程 | 复用现有文档模型、富文本 Schema 与候选计算。Canvas Go 校验候选、持久化并发布结果 |

迁移清点指向画布表的外键、触发器、视图、SQL 查询及后台任务。Backend 不再创建画布记录，也不跨库连接画布私有表。即时且受权的读取经 gRPC。统计等异步消费复用 Canvas 已有领域事件。素材归属及实际对象仍由 Backend 管理，画布保存可检索的素材版本与来源。

### 4.2 提交与实时协作

Canvas 将 Yjs 候选、领域校验和授权复核收口到统一接受流程。短事务检查幂等身份、文档基线与权限，原子保存接受的变更、投影、修订、回执和 outbox。事务提交后才发送持久 ACK 及协作更新。同 ID 同请求查回原结果，同 ID 不同请求返回冲突。候选过期时重新读头并计算。

部署入口同源转发 WebSocket 给 Canvas。目标协议统一传输增量，快照用于首连、实际缺段与 epoch 变化。订阅所在副本收到提交事件后，按已提交序号读回。已有事务 outbox 和 Kafka 同时供业务消费者及 Canvas 副本使用，进程内房间通知及心跳用于补齐。删除全量模式开关与旧协议分派。

### 4.3 授权与跨域流程

Backend 验证用户、运行与项目权限，向调用方签发作用域明确的短期许可。Canvas 验证可信服务身份、使用者、目标画布、动作、期限及权限代次，并在本地提交事务中复核代次和基线。撤权由 Backend 停止签发旧许可，并通过一个幂等失效动作推进 Canvas 权限代次。Canvas 停止旧许可读写与在线分发。撤权确认以旧权限已失效为准，控制面故障按许可期限关闭连接与操作。

- 项目启动或复制沿用现有任务状态。Backend 冻结稳定 ID 和输入修订，Canvas 幂等创建并回执，Backend 核对各域回执后发布。失败继续按原请求恢复或取消。
- 素材按固定引用验证跨项目权限与版本，回收沿现有保留规则。生成结果、正式采用和计费由 Backend 编排，Canvas 处理受权回写。超时重试只补缺失的交付步骤，保留已生成结果和结算状态。

### 4.4 业务调用

Backend 内按画布生命周期、文档查询与业务动作调用一套类型化 gRPC 合同。Canvas 提供按修订和操作 ID 读回的接口。Canvas MCP、WebSocket 和 gRPC 仅做边界转换，验证后的命令进入同一套用例。事件载荷使用稳定文档 ID、修订和事件 ID，下游按版本收敛。

### 4.5 容量验证

分别测量 Canvas 连接与发送队列、Yjs 候选计算、数据库事务、回执 p95、远端可见延迟与 WAL，按图大小和在线连接数比较。优先在既有文档上量化可扩容进程和数据库成本。用现有 2,000 节点基准对照，避免把传输减量直接算成保存提速。 [性能基线](../plan/23-无限画布一致性改造实施计划.md#增量下行与周期检查点验证2026-12-05)

### 4.6 Canvas MCP 与 Agent 自主调用

Canvas 以受信内部 Streamable HTTP 提供 MCP。Agent 注册一个 `canvas` 端点，通过现有 SDK 发现工具并按角色、运行许可和 Skill 范围选择使用。Agent 与 Canvas 直接通信，服务地址配置指向 Canvas，删除 Backend 地址回退和 Backend 画布 MCP 注册。Backend 业务 MCP 继续承载素材、报价等所属业务。 [MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) · [现有 Agent MCP 客户端](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/agent/src/infrastructure/go-business/mcp-business.client.ts#L160-L202)

| Canvas 工具 | 用途 |
| --- | --- |
| `read_guide` | 按需读取布局及分组范例，大型示例随任务读取 |
| `inspect` | 读取已授权画布的修订和有界节点、布局与连线摘要 |
| `create_scene` | 创建单节点或原子创建一组节点、分组与连线。沿用场景编译能力和素材验证 |
| `patch_nodes` | 以期望修订增量修改指定节点与连线 |
| `delete_elements` | 在角色与运行授权允许且任务明确要求删除时，删除指定元素 |

工具目录集中维护参数 schema 和用途说明。清理功能重复的低层写入工具，仍有业务用途的命令迁入正式用例。客户端和所有 Skill 一次迁到同一工具目录与标准命名。普通受权的非计费编辑可自主执行。付费生成和正式采用继续走 Backend 业务流程。

工具调用注入运行许可和稳定操作 ID。唯一业务结果为可校验的结构化回执，含画布 ID、操作 ID、已提交修订和受影响节点。删除 JSON 文本回执解析和双格式适配。超时按原 ID 取结果，当前修订变化时重读后由 Agent 决定下一步。用户看到的是已持久内容及其定位入口。

## 5. 异常、风险与恢复

1. **先在隔离环境完成终态。** 迁移现有 Go 与 Yjs 实现，改所有消费者、Skill 和业务读模型，补齐新 schema。使用真实规模的备份演练一次全量转换，测量维护窗口。
2. **冻结并迁移一次。** 发布前停止受理旧画布写入，处理在途提交，给未确认编辑确认或导出的机会。终止旧协议会话，停发旧工具调用。将已提交文档、引用、历史以及待交付流程所需的结果导入新库。核对 ID、修订、图哈希、素材引用及待回写任务状态。新客户端从目标状态初始化。
3. **同批上线并退役。** 同时启用新 Canvas、更新 Agent MCP 与 Backend gRPC、发布新版浏览器入口。删除旧 Backend 画布实现、旧可写表路径、别名与旧配置、协议转换、旧客户端回退和旧工具解析逻辑。启动后端与浏览器验证真实新端点。空库只初始化目标结构。
4. **异常恢复。** 开放新写入前，若校验或健康检查失败，终止切换并恢复原部署。开放后，新 Canvas 库作为唯一事实，按目标合同修复发布或恢复目标库。切换前备份供离线审计及恢复核验，生产读写只进入新服务。

服务故障时，未提交编辑继续以待确认状态呈现。已提交结果可按原 ID 查证。与画布无关的业务正常运行。Kafka 暂停时持久回执可读，恢复后补发事件，客户端可按已提交版本追赶。

## 6. 技术验证

| 决策 | 通过条件 | 对应验证 |
| --- | --- | --- |
| `DEC-CAN-SVC-01` / `02` | Backend 无画布私有表权限。仅 Canvas 实现画布领域。分别扩容 Canvas 与计算进程，关闭 Canvas 后非画布 API 正常 | [Plan17](../plan/17-画布数据库持久化与DAG实施计划.md) · [Plan18](../plan/18-画布WebSocket实时同步实施计划.md) |
| `DEC-CAN-SVC-03` | 创建、复制、Agent 与生成回写在提交前后断线和重试，项目只发布一次，已结算任务不重复派发 | [PRD06](../prd/06-项目与画布创建及继续创作.md) · [Plan44](../plan/44-AI短剧制作多Agent编排执行计划.md) |
| `DEC-CAN-SVC-04` / `05` | 双账号并发、撤权、断线追赶和版本恢复均通过。存量数据一次转换后可用。旧路由、工具别名、配置和协议按退役清单逐项验证 | [Plan19](../plan/19-画布Yjs协作编辑实施计划.md) · [Plan23](../plan/23-无限画布一致性改造实施计划.md) |
| `DEC-CAN-SVC-06` | 普通咨询、创建场景和增量修改分别验证 Agent 工具选择。创建指令通过真实 SDK 命中独立 Canvas，节点实时出现，其他用户的并发修改保留。丢回执重试只产生一份场景 | [PRD34](../prd/34-Agent服务架构重构与技术选型.md) · [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md) |

现有产品规格和历史实测作为行为基线。实际停写时长、恢复目标和容量结果在隔离演练后登记。
