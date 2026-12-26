---
owner: canvas
status: migrating
---

# 独立 Canvas 服务架构设计

独立模式下，画布文档、协作状态、资产偏好、模板内容、分镜和生成结果绑定由 Canvas 持有。Backend 保留项目、身份、素材、任务、账单和批量操作汇总回执。核对 [Backend 路由](../../../../backend/internal/app/public_api.go)、[双进程启动](../../../../canvas/start-service.mjs)和[前端转发](../../../../frontend/next.config.ts)后，按下方切换条件逐项退役。

2026-12-09 确认的首要目标是 Canvas 自己提供 MCP，由 Agent 按创作意图自主读写画布。采用一次彻底切换，独立 Canvas 接管画布业务、持久化和实时协作，调用方统一迁到目标合同。现行部署见[总体架构](../../../ARCHITECTURE.md)。

隔离验收使用两个 PostgreSQL 库。Agent 通过专用 Grant 直连独立 Go Canvas，`create_scene` 的节点和调用回执只写 Canvas 库，Chrome 中的编辑器收到增量，刷新后读回同一节点。Backend 的项目准备态、发布和失败补偿经 Canvas gRPC 回执收敛，撤权事务写原始 outbox 事件，Canvas 提升水位后 Backend 记录确认。真实 Kafka 验证了项目创建和撤权事件在处理失败后按原位重放。媒体永久清理 Worker 在删除前等待 Canvas 屏障，取消和删除结果未知沿原任务恢复。 [本地联调](../../../../canvas/README.md)

离线搬迁工具已在双库中验证主画布绑定、图、检查点、历史和 MCP 回执的复制校验。Chrome 通过正式登录接口进入 Next.js 的 `/canvas`，打开迁移后的节点并刷新读回。产品的画布列表、创建、查看、改名和删除入口已接到独立库，浏览器验证了创建与删除的幂等重放。 [搬迁命令](../../../../canvas/README.md#存量画布离线搬迁)

独立模式由 Canvas 单独提供文档、定位、助手会话、导演草稿、实时连接和 MCP。邀请、历史项目创建回执及画布任务列表通过内部 gRPC 查询画布归属，团队成员关系、创建回执和任务仍由 Backend 管理。Chrome 已验证受邀账号从 `/invitations` 接受邀请、进入团队画布并完成实时同步。

画布信息通过 Canvas gRPC 读取文档元数据，在 Backend 的只读事务内获取已结算账单。邀请、创建回执恢复、画布任务列表和信息查询都使用 Canvas 的当前归属。内部 Yjs 计算统一采用 gRPC，浏览器协作只接受协议 5。Agent 通过独立 Canvas MCP 创建、修改和删除节点，已提交记录和原回执可通过当前协议读取。

资产列表由 Backend 确定当前作用域的项目，每批最多 256 个。Canvas 校验项目登记并返回文档，Backend 按同一游标合并各批结果。生成输入恢复校验节点归属，报价校验画布和输入版本，确认时允许布局变化但拒绝输入版本变化。独立服务不可用时，上述读取不得回退旧表。

移除生成节点的素材连线时，同一次协作编辑删除目标节点中以连线 ID 绑定的引用和正文标签，保留独立添加的同素材引用。验收时先删除带标签的参考图，立即编辑视频提示词，刷新后核对正文、引用和独立库有效连线。该场景需在浏览器中验证。

存量演练先检查待发送事件。遇到积压应恢复投递并重新取快照，不能跳过检查。按列名对齐复制字段，逐表核对行数与 SHA-256。2026-12-14 本地原库完成 491 条事件投递，其中画布事件 273 条。加入验收项目后，停写预检与实际导入的 23 组、2760 行哈希一致。旧 schema 只保留作归档，Backend 与 Canvas 分别使用受限账号。此记录仅覆盖本地环境。

资产创建先保存项目准备记录和模板标识。Canvas 在登记事务中写入主画布、模板图和原始回执，Backend 收到确认后发布项目。重复请求核对原始请求摘要。主画布改名和回收执行项目命令，子画布改名与删除及个人收藏由 Canvas 持久化。跨库批量操作按单项回执恢复，不能依赖 Backend 事务回滚已确认的远程写入。

项目复制由 Backend 锁定任务，校验主体、素材、目标归属和预算。Canvas 在冻结时复核图摘要，复制时核对清单，登记目标项目，并在一个事务中保存图和复制回执。项目发布前核对映射后的主画布。回收站到期后，Backend 锁定删除版本和到期任务，Canvas 按登记身份清除协作历史、图和私有编辑数据，允许相同任务重试。参考[复制实现](../../../../backend/internal/creation/canvas/adapter/postgres/service_copy.go)和[到期清理](../../../../backend/internal/app/canvas/retention.go)。

生成和分镜交付传递业务操作、文档版本和协作序号。Canvas 执行 Yjs 候选计算，使用原始命令标识与请求摘要核对重放。编辑器文件与节点素材一同替换时，校验变更前后的素材事实，提交时复核回收屏障。外部生成和费用结算保留在原任务，交付重试不能再次触发生成。参考[交付接口](../../../../backend/internal/app/canvas/production.go)。

隔离验收在合成测试库临时移走 Backend 的旧画布 schema，结束后恢复。真实 Chrome 覆盖登录、资产命令、发起复制、参考素材移除、提示词保存、刷新及邀请。复制发布、清理、分镜卡片和素材替换通过实际 Worker 或内部 RPC 验证。测试未调用收费模型。生产切换仍要求源库停写、事件投递完成、TLS 及权限核验、全链路部署验收和独立授权。

## 1. 设计目标、约束与对应规格

| 目标 | 完成条件 | 规格来源 |
| --- | --- | --- |
| Agent 自主操作画布 | Agent 注册 Canvas MCP 后按任务选择工具，能创建节点、分组和连线，也能读取和增量修改；提交后编辑器实时看到结果 | [Agent 服务需求](../../02-Agent运行时/requirement/01-Agent服务架构重构与技术选型需求.md) · [Agent MCP 设计](../../02-Agent运行时/design/03-Agent推理链路与工具调用及MCP与RAG协同设计.md#441-官方-mcp-会话管理与独立-canvas-mcp-服务mcpmodule) |
| 单一数据权威 | Canvas 独占文档、节点、修订、协作历史及回执。Backend 通过 gRPC 访问，Agent 通过 MCP 访问。两个入口使用同一套领域规则与提交事务 | [项目创建需求](../requirement/02-项目与画布创建原始需求.md) · [画布数据需求](../requirement/03-画布数据库持久化与DAG需求.md) |
| 独立部署与扩容 | Canvas 服务与 Backend 分别发布、扩容和恢复。协作连接、提交与 Yjs CRDT 作为 Canvas 服务部署和扩容 | [实时同步需求](../requirement/04-画布WebSocket实时同步需求.md) · [协作编辑需求](../requirement/05-画布协作编辑需求.md) |
| 一次切换 | 新版 Frontend、Backend、Agent 与 Canvas 同批切换。旧接口、工具别名、数据写路径和配置回退同批退役。已保存画布、产品历史和仍有业务用途的提交结果离线迁入目标结构 | [PRD06](../prd/02-项目与画布创建及继续创作.md) · [PRD07](../prd/03-画布数据库持久化与DAG.md) · [PRD09](../prd/05-画布协作编辑.md) |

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

现有 Go 实现已包含画布领域、修订和回执规则，TypeScript 已包含 Yjs 与共享文档模型。目标方案迁移并收敛这两份现有实现。业务 RPC、MCP 和 WebSocket 部署在同一个 Canvas Go 服务中，随 Canvas 扩容。Yjs 进程在 Canvas 镜像内执行 CRDT 状态候选计算，随 Canvas 一起发布与扩容。独立协作网关、消息中继和通用宿主插件框架退出本次设计。

| 决策 | 目标合同 |
| --- | --- |
| `DEC-CAN-SVC-01` 数据 | 一个 Canvas 逻辑数据库和专用角色，初次部署可复用现有 PostgreSQL 集群。Backend 与 Canvas 互相通过正式合同访问数据 |
| `DEC-CAN-SVC-02` 实现 | 一个 Canvas Go 服务拥有画布业务和连接，一个私有计算进程复用现有 Yjs 内核。MCP、gRPC 与实时编辑共用同一实现 |
| `DEC-CAN-SVC-03` 跨域 | 复用项目创建回执与 outbox 推进首张画布创建。复用素材清理任务与物理删除回执，以 Canvas 的持久引用屏障补足跨库互斥 |
| `DEC-CAN-SVC-04` 协议 | 只发布一套 MCP 工具与结构化回执、一套业务 gRPC 和一套 WebSocket 协议。切换后客户端直接使用新合同 |
| `DEC-CAN-SVC-05` 切换 | 停写窗口内完成一次性数据迁移、验证和切换。同批删除旧路径与兼容代码 |
| `DEC-CAN-SVC-06` Agent | Canvas 自己拥有工具目录与执行。Agent 动态发现，Backend 复用不透明执行 Grant 签发、回源校验与撤权机制，限定 Canvas 受众、画布和动作范围 |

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

#### 4.3.1 凭据与鉴权

| 调用方向 | 使用的凭据与校验 |
| --- | --- |
| 浏览器 → Canvas WebSocket | 复用现行同源 Access Cookie、Origin 与会话绑定的 CSRF。Canvas 通过内部授权接口请 Backend 使用现有 `AuthenticateSocket` 与项目访问规则验证。刷新凭据继续由 Backend 会话接口处理，Canvas 协作入口只接受当前 Access 协议 |
| Agent → Backend | 继续使用 `GLOWLOOM_AGENT_BUSINESS_TOKEN` 和 `agent-business` 受众。Agent 从现有 Grant 签发入口申请受众为 `canvas` 的执行 Grant |
| Agent → Canvas MCP | 使用上一步签发的不透明 Grant。复用 `RegisterGrant`、`ValidateGrant` 和最长 30 秒的有效期。签发时在服务端绑定 Canvas 受众、账号、空间、项目、目标画布、运行、提交段、动作范围与授权版本。Canvas 每次调用查 Backend 当前授权后执行，模型参数只表达编辑动作 |
| Backend → Canvas gRPC | 复用现有 Bearer 加 audience 拦截方式，使用独立的 `GLOWLOOM_CANVAS_SERVICE_TOKEN`，受众为 `canvas-service`。按调用绑定经 Backend 验证的用户操作，或创建、清理等指定系统动作。内部控制接口只接受此凭据 |
| Canvas → Backend 授权 gRPC | 同一拦截方式，使用独立的 `GLOWLOOM_CANVAS_AUTHORITY_TOKEN`，受众为 `canvas-authority`。只开放会话、Grant、项目权限和版本化资源事实等必要查询 |
| Canvas → Yjs | 复用 `GLOWLOOM_COLLAB_RUNTIME_TOKEN`，仅供 Canvas 与私有计算进程使用。Backend 到 Agent 的 `GLOWLOOM_AGENT_SERVICE_TOKEN` 维持原用途 |

Canvas 增加两条内部 gRPC 调用方向的专用凭据，接入现有部署配置与服务认证方式。生产的新链路使用 TLS 保护 Bearer 与会话材料。按调用方向协调更新两端凭据，切换期间相关调用可短暂失败后重试。浏览器刷新仍由 Backend 处理。Agent 使用现有不透明 Grant 的签发与存储机制，受众与作用域纳入 Grant 的持久身份及复用条件。Canvas 和 Backend 业务 Grant 各自使用不同的 `grant_id`，受众和动作均在服务端验证。 [浏览器认证](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/identity/adapter/http/socket.go#L13-L25) · [Grant 签发与校验](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/agent/adapter/postgres/authority.go#L251-L370) · [服务令牌拦截](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/agent/adapter/grpc/business_server.go#L83-L110)

#### 4.3.2 撤权生效点

1. **Backend 权限事务提交即拒绝新授权。** 每次受保护读、历史、回执及下一次私有 WebSocket 消息发送前，Canvas 通过 Backend 校验当前会话或 Grant 及资源权限。同一批发送可合并授权检查，排队等待发送的新批次重新检查。授权服务不可用时暂停受保护读写与内容推送。Grant 剩余有效期只限制凭据使用时长。
2. **Canvas 持久确认后关闭在途写入窗口。** Backend 复用账号凭据版本、会话撤销事实、团队及成员 `auth_epoch`、项目权限状态版本和 Agent 运行授权版本，将受影响范围与版本在撤权事务中写入 outbox。事务提交后通过 gRPC 请求 Canvas 确认，现有 outbox 经 Kafka 投递同一失效动作，两条路径按原事件 ID 进入同一个幂等处理器。Canvas 用单调的失效水位与本地短事务内的画布提交串行化。写入在候选计算完成后回源复核，随后在提交事务中校验全部相关授权范围的版本、有效期和文档基线。失效事务先落库时，已经通过远程检查的旧写入也会被拒绝。写入先落库时，其回执记录为 Canvas 撤权确认前已完成的在途操作。
3. **成功回执对应明确的完成条件。** Canvas 撤权完成以持久失效回执为准。Backend 已拒发新授权但 Canvas 尚未确认时，治理结果显示画布撤权处理中并继续对账。会话注销即时关闭 Backend 侧会话。Canvas 关闭或降级失效订阅，未发送的数据丢弃，已经发送的网络帧无需重传或回收。恢复 Canvas 数据库时，先按 Backend 当前权限与撤权记录补齐失效水位，再恢复服务。

Canvas 的权限检查按具体动作区分读、写、历史、系统操作。运行角色和 Skill 白名单负责筛选可发现工具。提交必须通过 Backend 当前权限与 Canvas 本地状态的校验。 [即时撤权规格](../../05-用户与团队系统/requirement/01-用户系统需求.md) · [持续连接授权规格](../requirement/04-画布WebSocket实时同步需求.md) · [团队成员代次](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/creation/workspace/adapter/postgres/team.go#L196-L211)

#### 4.3.3 项目创建失败与恢复

复用 `Idempotency-Key`、`workspace.project_creation_receipt`、创建恢复查询、事务 outbox 和任务重试。回执记录请求哈希、固定项目 ID、固定 Canvas ID 以及创建状态。待创建项目使用 `provisioning` 状态，从正常项目列表、分享和画布授权中隔离。Canvas 创建操作 ID 按预留项目与画布生成并持久保存，贯穿整个任务。

| 顺序 | 处理与失败结果 |
| --- | --- |
| 1. Backend 接受 | 在同一事务锁定原请求键，保存 `provisioning` 项目、`pending` 回执和 outbox 任务。重复键与相同哈希复用原结果，不同哈希冲突。提交失败时可沿原键重试。待处理返回 `202`，通过既有 `/api/project-creations/:key` 查进度 |
| 2. Canvas 创建 | 现有任务执行器在事务外调用受限创建命令。Canvas 核对预留身份与固定参数，原子写入首张画布和回执。Canvas 暂不可用或响应丢失时，任务保持 `pending`，用原操作 ID 查回执或重放原命令。画布未确定存在前，项目保持不可见 |
| 3. Backend 发布 | Backend 核对 Canvas 的持久回执、项目和画布归属及当前创建权限。在一个事务中绑定首张画布和零预算，激活项目，将回执更新为 `created`，并发布现有项目创建事件。事务失败或 HTTP 丢回包，继续按原回执重试与查证 |
| 4. 永久失败或终止 | Backend 先锁定准备态项目和请求，持久记录终止意图，停止在途任务发布。随后 Canvas 在同一创建锁内记录终止结果，并按预留身份作废已经创建的未发布画布，后续迟到创建按同一结果拒绝。确认无活动画布或完成清理后，Backend 才写终态 `failed`。相同键查询原结果，修正输入后用新键创建 |

项目复制复用已有复制任务与发布回执。生成结果和正式采用沿各自的 Backend 工作流推进，超时只重试未完成的 Canvas 交付步骤，生成结果与结算记录保留。 [创建事务及 outbox](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/creation/workspace/adapter/postgres/create_project_events.go) · [原请求幂等回执](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/creation/workspace/adapter/postgres/create_project_idempotency.go) · [创建恢复接口](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/creation/workspace/adapter/http/project_creation_recovery.go#L24-L51)

#### 4.3.4 素材回收失败与恢复

复用 `media.purge_job`、`media.purge_item`、`media.purge_object`、现有预留检查、Worker fence 和物理删除回执。Backend 继续管理素材及对象，Canvas 管理当前和保留历史中的画布引用。现有回收链路使用项目锁把引用检查与删除准备串行化，拆库后用 Canvas 的素材级持久屏障维持这条保证。

1. **预留。** Backend 使用现有清理任务身份冻结素材 ID、修订与删除对象清单，建立回收预留，阻止新引用审批。物理删除等 Canvas 回执。Worker 在数据库事务外调用 Canvas 准备回收，携带原任务与素材身份。
2. **检查并封锁引用。** Canvas 在同一个本地事务内按素材 ID 加锁，复用引用解析检查当前节点和仍在保留期的历史、软删除图及已冻结的复制引用。所有新增或恢复引用的写路径，包括 MCP、协作编辑、复制、历史恢复与生成回写，也按同一顺序取得相关素材锁并校验屏障。存在有效保留引用时返回 `in_use`。确认无引用时写持久屏障，并按原任务返回同一回执。超时、引用事实不完整或解析失败时保留原任务待确认，停止删除。
3. **执行。** Backend 核对预留、Canvas 回执、既有其他所有者引用和对象清单后，推进现有删除阶段。每个对象继续先持久写删除意图，再删除、核验并记录回执。网络中断、部分删除或结果未知沿 `needs_reconciliation` 按原清单、对象位置和摘要对账。Canvas 屏障保持有效，物理删除完成后记录已回收状态并拒绝该素材的迟到引用。
4. **取消。** Backend 确认物理删除从未开始，并阻止旧 Worker 继续后，才通知 Canvas 按原任务释放引用屏障。Canvas 持久记录取消，防止迟到的准备请求重新上锁。取消回执确认后释放 Backend 的预留。开始过任何物理删除的任务继续对账和完成原清理，已经部分清理的对象保持不可读。

发布前让所有可删除已登记素材的物理执行入口使用这套门禁。Canvas 查询返回有引用、无引用并已封锁、或待确认的结果，不向回收员披露其他项目内容。跨库命令在调用方数据库事务外执行，以上流程复用现有任务与 outbox 机制。 [现有回收预留检查](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/media/adapter/postgres/purge_reservation.go#L14-L27) · [画布引用与锁](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/creation/canvas/adapter/postgres/reference_guard.go#L36-L75) · [物理删除意图和结果](https://github.com/StephenQiu30/glowloom/blob/c811361a4d1407fd24c4101df0a07a3622839d92/backend/internal/media/application/purge_objects.go#L85-L117)

### 4.4 业务调用

Backend 内按画布生命周期、文档查询与业务动作调用一套类型化 gRPC 合同。Canvas 提供按修订和操作 ID 读回的接口。Canvas MCP、WebSocket 和 gRPC 仅做边界转换，验证后的命令进入同一套用例。事件载荷使用稳定文档 ID、修订和事件 ID，下游按版本收敛。

### 4.5 容量验证

分别测量 Canvas 连接与发送队列、Yjs 候选计算、数据库事务、回执 p95、远端可见延迟与 WAL，按图大小和在线连接数比较。优先在既有文档上量化可扩容进程和数据库成本。用现有 2,000 节点基准对照，避免把传输减量直接算成保存提速。 [性能基线](../plan/06-无限画布一致性改造实施计划.md#增量下行与周期检查点验证2026-12-05)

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

工具调用使用 §4.3.1 的 Canvas 执行 Grant 和稳定操作 ID。唯一业务结果为可校验的结构化回执，含画布 ID、操作 ID、已提交修订和受影响节点。删除 JSON 文本回执解析和双格式适配。超时按原 ID 取结果，当前修订变化时重读后由 Agent 决定下一步。用户看到的是已持久内容及其定位入口。

#### 4.6.1 写入回执和场景交付

[Canvas MCP](../../../../backend/internal/agent/adapter/http/canvas_service_mcp.go) 通过现有 `glowloom.dev/capability` 声明版本、效果和重放语义。写入前，Agent 在原步骤的操作检查点保存 `owner=canvas`、调用 ID、输入摘要与版本。Go 校验授权、提交成功后通过 `glowloom.dev/receipt` 返回回执身份。未指定 owner 的旧检查点沿用原业务回查路径。

当写入响应丢失或租约中断时，Agent 使用新的 Canvas Grant，按 MCP `resources/read` 读取 `glowloom://canvas/receipts/{call_id}/{input_hash}`。这是内部 v1 查询资源，不出现在模型工具列表。服务按当前 Run、提交、画布和项目权限查原记录，核对操作类型、合同版本及输入摘要。失败时保留未确认状态，禁止自动重放写入。旧调用方仍可按原方式传入 `operation_id`。旧服务不支持回查时应先升级 Canvas，丢失响应后不得退回 Backend 查画布库。

画布编排 Skill 1.1.0 声明 `canvas-scene`。模型先调用 `canvas_inspect` 取得可写范围与修订号，创建操作绑定本次观察。工具执行层按回执的节点 ID 分批读回，每批至多 32 个，并消耗工具预算。核对画布、修订、节点数、引用、标题和文字卡正文后才发出 `canvas.scene.applied`。正文来自 Go 对授权文档的投影，包含 Composer 文字。缺少核验结果时交付失败，已确认的业务写入仍保留在部分成果中。原 `canvas-cards` 草稿和普通文本交付继续使用各自合同。

#### 4.6.2 已有文字与图片草稿

<a id="image-draft-edge"></a>

单张文生图通过一次 `create_scene` 提交文字、图片草稿和文字指向图片的连线。图片的 `prompt_ref` 指向同批文本引用或画布已有文本节点 ID。Canvas 在同一修订解析唯一上游，用实际文字创建可编辑提示词。缺失或重复连线、空正文、额外素材或另一份正文均整批拒绝。原节点保持原位，重新使用时在旁边的空位添加新草稿。

[主助手](../../02-Agent运行时/design/05-Agent意图识别与工具调用及任务编排架构设计.md#canvas-image-agent)只在文字与已核对的短预览完全一致且来源唯一时自动复用。显式引用还要匹配节点、修订和提交序号。换写文案时保留原文。画布回执的 `prompt_node_id` 标记上游，`focus_node_id` 供定位。受权的 Canvas A2A 只读回查原操作，将这条边的端点与已提交版本返回主助手。审批和任务交付沿用原业务操作，图片草稿不代表已生成的素材。


## 5. 异常、风险与恢复

1. **先在隔离环境完成终态。** 迁移现有 Go 与 Yjs 实现，改所有消费者、Skill 和业务读模型，补齐新 schema。使用真实规模的备份演练一次全量转换，测量维护窗口。
2. **冻结并迁移一次。** 发布前停止受理旧画布写入，处理在途提交，给未确认编辑确认或导出的机会。终止旧协议会话，停发旧工具调用。将已提交文档、引用、历史以及待交付流程所需的结果导入新库。核对 ID、修订、图哈希、素材引用及待回写任务状态。新客户端从目标状态初始化。
3. **同批上线并退役。** 同时启用新 Canvas、更新 Agent MCP 与 Backend gRPC、发布新版浏览器入口。删除旧 Backend 画布实现、旧可写表路径、别名与旧配置、协议转换、旧客户端回退和旧工具解析逻辑。启动后端与浏览器验证真实新端点。空库只初始化目标结构。
4. **异常恢复。** 开放新写入前，若校验或健康检查失败，终止切换并恢复原部署。开放后，新 Canvas 库作为唯一事实，按目标合同修复发布或恢复目标库。切换前备份供离线审计及恢复核验，生产读写只进入新服务。

服务故障时，未提交编辑继续以待确认状态呈现。已提交结果可按原 ID 查证。与画布无关的业务正常运行。Kafka 暂停时持久回执可读，恢复后补发事件，客户端可按已提交版本追赶。

## 6. 技术验证

| 决策 | 通过条件 | 对应验证 |
| --- | --- | --- |
| `DEC-CAN-SVC-01` / `02` | Backend 无画布私有表权限。仅 Canvas 实现画布领域。分别扩容 Canvas 与计算进程，关闭 Canvas 后非画布 API 正常 | [Plan17](../plan/03-画布数据库持久化与DAG实施计划.md) · [Plan18](../plan/04-画布WebSocket实时同步实施计划.md) |
| `DEC-CAN-SVC-03` | 在新建项目两个事务之间注入超时、回执丢失、权限丢失和迟到重试，项目只发布一次。素材回收并发新增引用、恢复历史及跨库响应丢失时不会误删；物理部分删除沿原任务对账 | [PRD06](../prd/02-项目与画布创建及继续创作.md) · [Plan44](../../07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md) |
| `DEC-CAN-SVC-04` / `05` | 验证服务凭据交叉拒绝、跨画布 Grant 拒绝、Canvas 失联时撤权仍拒发授权、撤权与提交两种先后顺序、失权后停止推送以及数据恢复不复活旧权限。旧路由、别名和旧协议同批退役 | [PRD01](../../05-用户与团队系统/prd/01-用户系统.md) · [Plan19](../plan/05-画布Yjs协作编辑实施计划.md) · [Plan23](../plan/06-无限画布一致性改造实施计划.md) |
| `DEC-CAN-SVC-06` | 普通咨询、创建场景和增量修改分别验证 Agent 工具选择。创建指令通过真实 SDK 命中独立 Canvas，节点实时出现，其他用户的并发修改保留。丢回执重试只产生一份场景 | [PRD34](../../02-Agent运行时/prd/01-Agent服务架构重构与技术选型.md) · [Plan43](../../02-Agent运行时/plan/01-Agent服务Pi架构重构执行计划.md) |

现有产品规格和历史实测作为行为基线。实际停写时长、恢复目标和容量结果在隔离演练后登记。
