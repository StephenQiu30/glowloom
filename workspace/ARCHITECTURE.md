---
title: 01 · 织光总体架构设计
description: Glowloom 的通用创作 Agent、领域子 Agent 与 Skill、业务权威、部署拓扑及项目知识设计入口。
---

本文是织光的项目级架构入口。运行命令、工具链与质量门禁见[项目工程规范](./PROJECT.md)。产品范围和交付边界见[产品总览](./content/design/24-产品总览与交付边界设计.md)。当前拓扑根据仓库源码和 Compose 配置整理，项目知识库扩展为待评审设计。

## 1. 摘要

Glowloom 为个人和团队提供剧本、主体、画布、分镜、媒体生成与制作工作台。Go 模块化单体拥有业务权限、正式数据、任务和费用。独立 Canvas 和 Agent 运行时分别负责协作候选计算和 Agent 编排。独立 Workspace 从 Git 文档构建研发知识站。

独立 Canvas 将 MCP、gRPC、实时协作和文档写入收口到同一个服务。Agent 通过 MCP 自主操作受权画布，Backend 通过 gRPC 执行业务命令。新版与调用方一次切换，旧画布入口与协议同批退役。目标见[独立 Canvas 服务架构设计](./content/design/59-独立Canvas服务架构设计.md)。本页的部署清单描述现行运行基线，按实际切换结果更新。

## 2. 参与者与职责

| 角色                   | 职责                                                     |
| ---------------------- | -------------------------------------------------------- |
| 创作者与项目维护者     | 编辑内容、采用创作结果、管理项目资料与共享约定           |
| Go 业务后端            | 核验项目范围和权限，接受正式版本，执行后台任务并记录费用 |
| Canvas 与 Agent 运行时 | Canvas 保存画布并广播更新，Agent 编排创作任务和受权调用  |
| 研发与运维             | 维护 Git 知识、架构、工程规范和运行证据                  |

## 3. 当前部署拓扑

```mermaid
flowchart LR
  Browser["浏览器"]
  Frontend["Frontend<br/>Next.js · 1122"]
  Backend["Backend<br/>Go 模块化单体"]
  Canvas["Canvas<br/>独立 Go 服务"]
  Yjs["Canvas 内部<br/>Yjs CRDT"]
  Agent["Agent 独立服务<br/>NestJS 11 · Pi · Vercel AI SDK · Prisma 7"]
  Temporal["Temporal"]
  Workspace["Workspace<br/>Fumadocs · 1130"]
  Git["Git 项目文档"]
  Postgres[("PostgreSQL")]
  CanvasDB[("Canvas 独立数据库")]
  Infra["Redis、Kafka、对象存储"]
  Providers["模型供应商"]

  Browser --> Frontend
  Browser --> Workspace
  Git -->|构建文档与索引| Workspace
  Frontend -->|HTTP、SSE、WebSocket| Backend
  Frontend -->|画布 HTTP、WebSocket| Canvas
  Backend <-->|生命周期与鉴权 gRPC| Canvas
  Canvas -->|gRPC| Yjs
  Agent -->|Canvas MCP| Canvas
  Backend <-->|gRPC、AI 网关| Agent
  Backend --> Postgres
  Canvas --> CanvasDB
  Canvas -->|提交事件| Infra
  Agent -->|受限 Agent 数据| Postgres
  Agent -->|长任务与审批恢复| Temporal
  Backend --> Infra
  Backend -->|统一模型接入与计费| Providers
```

Frontend 和 Workspace 使用宿主回环端口。Backend 的 API、Canvas 的 HTTP 与 MCP、各服务的 gRPC 都使用 Compose 私有网络。`--role=all` 进程运行 Backend API、Worker 与 Kafka Relay，`--role=canvas` 进程接收画布命令、保存并广播修订。[应用入口](../docker-compose.yml) · [基础设施入口](../docker-compose-env.yml)

## 4. 业务域与权威数据

| 边界                 | 拥有的事实或职责                                                                                                                                                            | 设计入口                                                                                                                                                                                                                                                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 身份与空间           | 账号、会话、个人空间、团队成员资格及项目访问范围                                                                                                                            | [用户系统](./content/design/01-用户系统总体设计.md) · [团队创作](./content/design/01-用户系统总体设计.md)                                                                                                                                                                                                                         |
| 创作与媒体           | 项目、画布、正式剧本、主体及媒体资产的当前版本和采用关系。媒体域维护对象定位与可见性                                                                                        | [项目与画布](./content/design/13-项目与画布创建及一致性详细设计.md) · [主体库](./content/design/25-统一主体库与创作引用设计.md) · [文件与对象存储](./content/design/08-文件上传服务调研与架构设计.md)                                                                                                                             |
| Canvas               | 独立 Go 服务接收 MCP 调用，在独立库保存修订并通过 WebSocket 广播。同容器的 Yjs 进程生成协作候选                                                                              | [独立 Canvas](./content/design/59-独立Canvas服务架构设计.md)                                                                                                                                                                                                                                                                       |
| Agent 与执行         | 独立 `agent/` 服务以 Prisma 7（`agent` schema）保存会话、运行、记忆与网关派发轨迹，通过 Vercel AI SDK 执行模型选路与流式推理。Go 校验授权、业务工具、模型目录与唯一钱包写入 | [Agent 架构](./content/design/48-Agent服务Pi架构与技术选型设计.md) · [AI 运行时网关与 Prisma](./content/design/54-Agent服务AI运行时网关与Prisma数据层设计.md) · [短剧编排](./content/design/49-AI短剧制作三层Agent与六阶段Workflow设计.md) · [模型号池与采购对账](./content/design/40-模型号池与路由设计.md#procurement-metering) |
| Workspace 与项目知识 | Workspace 发布 Git 工程文档；登录后的项目知识由 Go 受权读取，项目证据由来源业务维护                                                                                         | [Workspace 设计](./content/design/45-Workspace官方Fumadocs设计.md) · [创作项目知识库](./content/design/50-创作项目知识库设计.md)                                                                                                                                                                                                  |

PostgreSQL 保存业务记录、版本、回执和持久任务。`backend/db/schema.sql` 按依赖顺序加载数据库结构模块，Agent 通过受限数据库角色访问框架记忆与服务级运行状态。对象存储保存媒体字节，数据库登记关联及访问状态。部署和离线结构变更按[工程规范](./PROJECT.md#3-数据与契约)执行。

## 5. 关键链路

1. **项目与画布。** 浏览器经前端同源入口发起业务请求或协作连接；Go 验证会话、空间和项目。协作候选经 Canvas 计算后由 Go 核对修订、持久化并广播。
2. **Agent 创作。** Go 受理请求并签发运行权限，经 gRPC 启动 Agent。Agent 使用内部 MCP 读取业务证据，或经 AI 网关选择模型、进行费用准入及结算。当前仅部分入口能写入草稿或处理单项业务回执。正式接入要求从同一运行追到可定位的画布节点、采用版本和请求的交付物。[生产运行与交付合同](./content/design/48-Agent服务Pi架构与技术选型设计.md#agent-production-contract)
3. **资料查询。** 现有 Agent 工具查询当前项目证据并带回来源、版本和定位。拟新增项目知识库面板和资料管理流程，复用同一 Go 检索及权限边界。

<a id="creative-agent-architecture"></a>

### 5.1 通用创作服务的目标架构

先确定入口和交付位置。通用创作中的生成区将答复和素材带回本次会话，无限画布把咨询留在侧栏、把受权修改落到用户打开或新建的画布。短剧工作室把剧本、设定、分镜、采用版本及导出件带回同一部短剧。三处共用一个主 Agent，按请求的输入和交付物加载能力。领域包给出方法、专家和所需工具。普通生成和空白新建沿各自业务入口执行。[三入口输入输出](./content/design/24-产品总览与交付边界设计.md#agent-entry-io) · [服务组织](./content/design/48-Agent服务Pi架构与技术选型设计.md#agent-entry-organization) · [产品边界](./content/design/24-产品总览与交付边界设计.md#creative-agent-product-boundary) · [领域接入契约](./content/design/48-Agent服务Pi架构与技术选型设计.md#domain-extension-contract)

**短剧领域的首个贯通案例。** 短剧工作室受理一场三镜时，Go 冻结作品目标与应交付的镜头，Agent 宿主解析候选并调用已授权的画布动作，编辑器通过回执打开每张卡。文字修改、媒体生成、采用及导出各自返回同一作品下可追溯的结果。先验收默认发布环境下的三张卡，再依次开放单镜返工、单镜付费和同版成片与工程。[通用平台实施](./content/plan/43-Agent服务Pi架构重构执行计划.md#agent-integration-rollout) · [短剧领域设计](./content/design/49-AI短剧制作三层Agent与六阶段Workflow设计.md#drama-production-contract) · [作品验收批次](./content/plan/44-AI短剧制作多Agent编排执行计划.md#short-drama-delivery-slices)

创作者可以直接解析剧本、评一张分镜，或选定 Skill 生成素材，也可以把这些动作连接成流程。需要独立交付画布时复用或新建作者的私有画布。已有画布按当前权限写回，生成区咨询按会话交付，工作室按短剧项目交付。业务后端、Agent 服务和协作计算沿用 §3 的部署边界。下图展示目标职责。Glowloom 自有接口按业务命名，客户端共用一个合同。Agent 服务统一采用 Pi。主 Agent 和专家由 `pi-agent-core` 决定下一步并执行受权工具。每次模型请求交给织光 Agent 网关，由 Vercel AI SDK 的 Provider 发起单次调用。需要跨请求等待、定时或中断后续跑的创作流程由 Temporal 调度。Worker 在 Activity 中调用 Pi、模型网关或已授权的业务命令。Temporal 保留执行历史，业务 PostgreSQL 保存创作记录、审批、操作回执及面向用户的进度。现有 Mastra 运行由原执行者收尾。Mastra 的工作流适配器、评分器与工具库分别评估。完整组件与一致性约定见[Agent 技术选型](./content/design/48-Agent服务Pi架构与技术选型设计.md#agent-stack-contract)。[运行时网关分工](./content/design/48-Agent服务Pi架构与技术选型设计.md#ai-runtime-ownership-review) · [Pi 能力与服务分工](./content/research/01-Agent服务架构与技术选型调研.md#parse-harness-trial) · [BeefTV 源码与服务接入对照](./content/research/01-Agent服务架构与技术选型调研.md#beeftv-service-integration)

```mermaid
flowchart TB
  UI["生成区 Agent · 无限画布 Agent · 短剧工作室"]
  Direct["直接生成、空白新建或重开"]
  subgraph Business["Go 业务后端"]
    API["公开 API · 身份、项目、运行授权"]
    Project["创作业务 · 作品版本、项目证据、画布修订"]
    Wallet["模型目录、报价合同与积分钱包"]
  end
  subgraph Runtime["一个 Node.js + Pi Agent 服务"]
    Intake["Agent 服务入口 · 受理与运行授权"]
    Run["Temporal Worker · 冻结的流程图与 Activity"]
    Task["通用主 Agent · 目标、选区、共享预算、汇总交付"]
    Expert["按需委派的领域子 Agent · 独立取证与判断"]
    Pack["登记的领域能力 · 适用任务、专家、Skill 与产物类型"]
    Tools["受权工具 · 来源读取、提交候选、请求执行"]
    Gateway["织光 Agent 网关 · Vercel AI SDK 模型调用 / 异步媒体适配"]
  end
  Direct -->|"生成任务或画布命令"| API
  UI <-->|"输入、目标与逐项回执"| API
  API --> Project
  API -->|"gRPC · 请求或已核准的决定"| Intake
  Intake -->|"直接推理"| Task
  Intake -->|"启动长流程或转交审批信号"| Temporal["Temporal 服务 · 执行历史、定时器与等待"]
  Temporal <-->|"任务队列与执行结果"| Run
  Run -->|"需要推理的 Activity"| Task
  Pack -->|"发现能力，按需加载 Skill"| Task
  Pack -->|"选择本任务的方法"| Expert
  Task <-->|"限定范围委派，返回候选与依据"| Expert
  Task --> Tools
  Expert --> Tools
  Tools <-->|"校验项目、权限与目标修订"| Project
  Task -->|"受权模型调用"| Gateway
  Expert -->|"共享预算内的模型调用"| Gateway
  Tools -->|"具体清单经批准后派发"| Gateway
  API -->|"已确认的普通生成"| Gateway
  Gateway <-->|"已发布合同、冻结与结算回执"| Wallet
  Gateway <-->|"模型结果与用量"| Provider["模型供应商"]
  Project <-->|"计算 Yjs 候选更新"| Canvas["Canvas 协作服务"]
```

**节点如何执行。** 创作者点「解析本集」可以直接启动一个节点；自由提问由主 Agent 按需委派。提交可编辑流程后固定节点、连线、Skill 和输入修订。Temporal 调度就绪步骤，Activity 写回产物引用和回执，重试使用原操作身份。主 Agent 给专家任务、可读版本、必要证据、工具范围和预算，各专家共享有权访问的项目事实，分别保留各自的任务上下文。系统预设和第三方自助公开发布的声明式 Skill 都按版本装配；作者可手选或接受推荐。工具来自平台登记的能力，并在执行时与用户及项目权限取交集。短剧的资产、分镜和审片 Skill 构成首个领域模板。[Agent 编排设计](./content/design/48-Agent服务Pi架构与技术选型设计.md) · [公开 Skill 复用依据](./content/research/02-短剧开源Skill套件接入调研.md)

**什么会写入作品。** 创作节点按本轮约定交付可校验的候选成果，随附成果类型、运行与节点、来源版本、证据位置和目标画布对象。Go 验证权限与预期修订，按稳定操作身份写入画布并返回修订号。重试可找回原卡片，局部更新保留创作者已有布局。显式采纳产生正式作品修订。分享参照 BeefTV 的工程交接体验，由织光独立实现导出和导入。接收者获得可编辑副本，可分享的素材与引用按权限重新绑定。付费生成前展示可编辑的提示词、参考素材、参数、任务清单与报价；一次确认可覆盖明确列出的多个任务。超出已批内容的新任务或重抽另行确认。[画布与分享基线](./content/research/03-短剧制作平台源码与发行包对照调研.md) · [费用与确认](./content/design/48-Agent服务Pi架构与技术选型设计.md#ai-runtime-ownership-review)

**一次跨集评审。** 分集解析先保存首次输出。Go 按项目整理人物、道具、事件和关系，每条保留适用集场、原文、版本、可见范围与确认状态。选中第四集第七镜询问「戒指刻字是否提前揭示」时，只读评审 Agent 通过项目证据工具回读该镜和第六集首次揭示安排。若第四集只写「戒面特写」，在镜头旁标「朝向待核」；若分镜明确写「内圈刻字可读」，则展示两处依据及调整角度的候选改文。创作者展开能回到原文，接受改文后按新镜头版本复评。第六集未获授权时，返回可判断的范围和缺少的依据。[跨集评审 SOP](./content/design/50-创作项目知识库设计.md#episode-agent-rag)

**接入第二个领域。** 注册商品分镜专家、品牌卖点核对 Skill 和读取已授权商品版本的工具后，复用同一主 Agent 与任务恢复流程。用“三镜广告只换第二镜包装”核对首尾镜、音轨和手改是否保留，断线后是否取回同一份收费结果。验收时记录通用调度是否需要增加短剧或广告专属分支。声明式 Skill 发布、第三方独立专家托管和供应商代调用具有不同的授权范围。[接入与对照方法](./content/research/12-Agent与项目RAG产品方向决策报告.md)

**Pi 与 Temporal 的实施和验收顺序**

| 阶段              | 在 Pi 服务中验证什么                                                                                                                                                       | 验收依据                                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 1. 解析质量       | 单项解析经 Vercel AI SDK 网关调用获准模型，产出带出处的场次、台词、人物及事件，保留人工修改前的原始结果。                                                                  | 固定模型、Skill、预算和封存作品，测事实及有据事实 F1、关键错例和失败数。复核协议、调用身份、取消与用量回执。 |
| 2. 跨集评审       | 制作人向运行在 `pi-agent-core` 上的审稿角色分派只读证据工具和评估目标。意见经 Go 写回私有画布，采用后针对新修订复评。                                                      | 报告证据召回、无答案误报和改文盲评。重开同一画布能定位原意见，撤权后受限引用不可读。                         |
| 3. 流程和迁移切换 | 让可编辑流程在付费清单处挂起，分别在审批决定已保存但流程尚未继续、供应商已受理但响应丢失时重启，并让两个工作进程尝试恢复。切换新请求前核对在途运行、已报价任务和素材绑定。 | 使用原任务、冻结输入和报价。重复事件只产生一次派发、一次钱包核销和一个目标绑定。结果未知时先核对原回执。     |

目前已有项目证据读工具、画布业务命令和独立离线评分器。画布工作流当前交付阶段文本；版本化事实自动入库、Pi 受权实调、真实剧本盲评及画布复评闭环均待产品入口联验。评测器从各阶段取样，可在同一批数据上重放。对新作品，创作者可在私有画布核对出处和待核项，作品级准确率以人工标注语料估计。[解析评测设计](./content/design/50-创作项目知识库设计.md#parse-content-evals)

## 6. 知识库设计

工程知识由 Git 维护。本页和 [PROJECT](./PROJECT.md) 放在 Workspace 服务根目录，按需求、设计、PRD 与 Plan 管理的专题仍在 `content/`，由 Fumadocs 提供阅读、搜索与 Markdown 原文。

创作项目知识库首版拟覆盖已采用剧本、项目设定、共享约定及显式纳入的 TXT／Markdown。维护者发布就绪版本后可查；撤回先阻断读取，再清理派生索引。创作者与 Agent 共享项目证据范围，检索、入模与打开引用根据当前授权和版本复核。接口、数据、降级和验收见[创作项目知识库设计](./content/design/50-创作项目知识库设计.md)。

用户问“这一镜采用哪件外套”时按镜头引用读取正式形象版本；问“为什么这时换装”时从获准剧本检索事件及反证；问“样片中实际穿了什么”时检查绑定媒体的版本和时间码。词法检索、Milvus 语义补充及重排的增益用同一份中文材料分别测量。角色记忆和自动摘要保留来源关系，撤权后重新装配子任务上下文时也要复核。[项目证据与向量检索](./content/design/50-创作项目知识库设计.md#project-vector-retrieval)

- [Archify · 文本资料入库、版本发布与撤回](/design/project-knowledge/knowledge-intake.html)
- [Archify · 文本证据检索、Agent 引用与回源](/design/project-knowledge/knowledge-retrieval.html)
- [入库图源](/design/project-knowledge/knowledge-intake.workflow.json) · [检索图源](/design/project-knowledge/knowledge-retrieval.workflow.json) · [Archify 许可](/design/project-knowledge/archify-license.txt)

## 7. 关键取舍

- Go 通过进程内接口组织业务域，跨域不变量使用 PostgreSQL 事务；跨服务接线使用版本化 Protobuf。详细约束见 [Go 模块化单体设计](./content/design/47-Go模块化单体架构与RPC集成设计.md)。
- 项目源资料由所属业务域维护，证据索引可以重建，Agent 对话与偏好独立维护。现有词法检索可独立使用，语义召回由项目策略及模型预算控制。
- 收费请求使用统一模型网关和原始回执。重放、恢复和正式采用各自保留业务身份和版本。 已确认的目标架构由 Agent 服务统一执行模型调用并编排计费，Go 管理模型接入、预设、验证发布及钱包写入。现有部署拓扑沿上文。 [设计48 §7.4.1](./content/design/48-Agent服务Pi架构与技术选型设计.md#ai-runtime-ownership-review)。

## 8. 实施与验证入口

| 要看什么                     | 入口                                                                     |
| ---------------------------- | ------------------------------------------------------------------------ |
| 工程工具、运行合同与质量门禁 | [PROJECT](./PROJECT.md)                                                  |
| 需求、方案、验收和实施       | [知识库首页](./content/index.mdx)                                        |
| 产品范围与交付接受           | [产品总览 PRD](./content/prd/10-产品总览与交付边界.md)                   |
| 当前待办与阻塞               | [BACKLOG](https://github.com/StephenQiu30/glowloom/blob/main/BACKLOG.md) |

源码依赖、状态所有权与重构验收见[架构治理台账](./content/operations/03-架构治理台账.md)。

验证按改动范围记录构建、浏览器、隔离集成和实际供应商结果；实施和真实部署以对应环境证据为准。
