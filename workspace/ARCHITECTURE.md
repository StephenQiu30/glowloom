---
title: 织光总体架构设计
description: Glowloom 的通用创作 Agent、领域子 Agent 与 Skill、业务权威、部署拓扑及项目知识设计入口。
---

本文是织光的项目级架构入口。运行命令、工具链与质量门禁见[项目工程规范](./PROJECT.md)。产品范围和交付边界见[产品总览](content/04-Go核心服务/design/04-产品总览与交付边界设计.md)。当前拓扑根据仓库源码和 Compose 配置整理，项目知识库扩展为待评审设计。

## 1. 摘要

Glowloom 为个人和团队提供剧本、主体、画布、分镜、媒体生成与制作工作台。Go 模块化单体拥有业务权限、正式数据、任务和费用。独立模式下 Canvas 持有画布文档和协作状态，Agent 运行时负责编排。独立 Workspace 从 Git 文档构建研发知识站。

独立 Canvas 已接入浏览器协作、Agent MCP 和 Backend 生命周期 RPC。独立模式下，资产与分镜命令、生成结果绑定、项目复制和到期清理均由 Canvas 保存。Backend 负责项目权限、素材事实、任务与费用。隔离验收和部署切换条件见[设计59](content/03-Canvas画布服务/design/01-独立Canvas服务架构设计.md)。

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
  Agent["Agent 与内嵌网关<br/>NestJS 12 · Pi · Prisma 7"]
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
  Backend <-->|会话与网关 HTTP、SSE| Agent
  Backend --> Postgres
  Canvas --> CanvasDB
  Canvas -->|提交事件| Infra
  Agent -->|受限 Agent 数据| Postgres
  Backend --> Infra
  Agent -->|网关推理| Providers
  Backend -->|模型发现、图片账单等| Providers
  Backend -.->|迁移中的候选计算| Yjs
```

Frontend 和 Workspace 使用宿主回环端口。Backend 的 API、Canvas 的 HTTP 与 MCP、各服务的 gRPC 都使用 Compose 私有网络。`--role=all` 进程运行 Backend API、Worker 与 Kafka Relay，`--role=canvas` 进程接收画布命令、保存并广播修订。[应用入口](../docker-compose.yml) · [基础设施入口](../docker-compose-env.yml)

当前 Compose 由 Go 访问 Agent 地址。Agent 默认装配[本地网关](../agent/src/app.module.ts)，由 [Pi 适配器](../agent/src/modules/pi/pi-gateway.adapter.ts)承接文本调用。[会话客户端](../backend/internal/agent/adapter/runtimeclient/client.go)和[模型调用客户端](../backend/internal/agent/adapter/runtimeclient/ai_gateway.go)使用内部 HTTP，流式文本使用 SSE。[独立网关入口](../agent/src/gateway-app.module.ts)已存在，仍需迁移模型发现、探测回退与费用查询等路径。详见[已核实的出口](content/01-AI网关/research/01-Magpie与织光AI网关路由调研.md#gw-current)和[现状图](/design/ai-gateway/current.html)。

## 4. 业务域与权威数据

| 边界                 | 拥有的事实或职责                                                                                                                                                            | 设计入口                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 身份与空间           | 账号、会话、个人空间、团队成员资格及项目访问范围                                                                                                                            | [用户系统](content/05-用户与团队系统/design/01-用户系统总体设计.md) · [团队创作](content/05-用户与团队系统/design/01-用户系统总体设计.md)                                                                                                                                                                                                                                     |
| 创作与媒体           | 项目、正式剧本、主体及媒体资产的当前版本和采用关系。媒体域维护对象定位与可见性                                                                                              | [项目与画布](content/03-Canvas画布服务/design/03-项目与画布创建及一致性详细设计.md) · [主体库](content/06-创作工作台与资产主体/design/02-统一主体库与创作引用设计.md) · [文件与对象存储](content/04-Go核心服务/design/02-文件上传服务调研与架构设计.md)                                                                                                                       |
| Canvas               | 独立 Go 服务接收 MCP 调用，在独立库保存修订并通过 WebSocket 广播。同容器的 Yjs 进程生成协作候选                                                                             | [独立 Canvas](content/03-Canvas画布服务/design/01-独立Canvas服务架构设计.md)                                                                                                                                                                                                                                                                                                  |
| Agent 与执行         | 独立 `agent/` 服务以 Prisma 7（`agent` schema）保存会话、运行、记忆与网关派发轨迹，通过 `pi-ai` 执行文本推理与流式响应。Go 校验业务授权、管理模型发布与定价，并独占钱包写入 | [Agent 架构](content/02-Agent运行时/design/01-Pi架构与技术选型设计.md) · [AI 运行时网关与 Prisma](content/02-Agent运行时/design/02-AI运行时网关与Prisma数据层设计.md) · [短剧编排](content/07-短剧工作室与导演台/design/03-AI短剧制作三层Agent与六阶段Workflow设计.md) · [模型号池与采购对账](archive/legacy-ai-gateway/design/40-模型号池与路由设计.md#procurement-metering) |
| Workspace 与项目知识 | Workspace 发布 Git 工程文档；登录后的项目知识由 Go 受权读取，项目证据由来源业务维护                                                                                         | [Workspace 设计](content/04-Go核心服务/design/05-Workspace官方Fumadocs设计.md) · [创作项目知识库](content/07-短剧工作室与导演台/design/04-创作项目知识库设计.md)                                                                                                                                                                                                              |

PostgreSQL 保存业务记录、版本、回执和持久任务。`backend/db/schema.sql` 按依赖顺序加载数据库结构模块，Agent 通过受限数据库角色访问框架记忆与服务级运行状态。对象存储保存媒体字节，数据库登记关联及访问状态。部署和离线结构变更按[工程规范](./PROJECT.md#3-数据与契约)执行。

## 5. 关键链路

1. **项目与画布。** 浏览器经前端同源入口发起业务请求或协作连接；Go 验证会话、空间和项目。协作候选经 Canvas 计算后由 Go 核对修订、持久化并广播。
2. **Agent 创作。** Go 核对请求范围与运行授权，经内部 HTTP 启动 Agent。Agent 维护会话、角色、运行和事件，以授权工具取证或提交候选。模型网关按批准的线路调用并报告用量，Backend 保有原单、任务和钱包。当前仅部分入口能写入草稿或处理单项业务回执。正式接入要求从同一运行追到可定位的画布节点、采用版本和请求的交付物。[生产运行与交付合同](content/02-Agent运行时/design/01-Pi架构与技术选型设计.md#agent-production-contract)
3. **资料查询。** 现有 Agent 工具查询当前项目证据并带回来源、版本和定位。拟新增项目知识库面板和资料管理流程，复用同一 Go 检索及权限边界。

<a id="creative-agent-architecture"></a>

### 5.1 通用创作服务的目标架构

Agent 负责本轮决策与委派，Backend 负责业务授权、项目作品和用户付款决定的核验。独立模式下 Canvas 持有文档内的采用关系与修订。[服务分工与故障交接](content/02-Agent运行时/design/01-Pi架构与技术选型设计.md#agent-service-owners) · [固定提交复验](archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#glowloom-execution-review)。详见[服务设计](content/02-Agent运行时/design/01-Pi架构与技术选型设计.md)和[编排评审稿](content/02-Agent运行时/design/05-Agent意图识别与工具调用及任务编排架构设计.md)。早期流程与评测方案见[存档](archive/legacy-docs/operations/05-架构与选型存档.md)。

### 5.2 尚未完成的切换

| 范围 | 现状                                                                             | 切换前核对                                                                                 |
| ---- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 画布 | 独立库接收协作修订。Backend 仍装配素材创建、素材命令和部分本地存储，并可直连 Yjs | 按入口核对目标库、撤权、回写、复制与清理。备份演练、存量比对和浏览器协作通过后再退役旧路径 |
| 模型 | Agent 已有文本推理和 Provider 工厂，Backend 管理模型发布、报价、钱包及业务任务   | 分别核对文本、图像、视频、语音的派发、异步查证及用量回执。结算只由 Backend 写入            |
| 会话 | 普通回复、计划、逐场交付与审批有不同收尾路径。确认提交后可查原任务               | 分离运行结束、素材就绪和作品交齐。逐项核对撤权、停止、重放、手改及响应未知时的恢复         |

## 6. 知识库设计

工程知识由 Git 维护。本页和 [PROJECT](./PROJECT.md) 放在 Workspace 服务根目录，按需求、设计、PRD 与 Plan 管理的专题仍在 `content/`，由 Fumadocs 提供阅读、搜索与 Markdown 原文。

项目采用剧本后，Go 按当前授权从 PostgreSQL 读取集场、已确认出场、项目约定和原文。创作者与 Agent 共用[项目上下文与出场查询](content/07-短剧工作室与导演台/design/04-创作项目知识库设计.md#subject-occurrence)。镜头引用证明制作选择，实际成片须核对绑定媒体与时间码。撤权、换版后重新核验依赖的摘要与引用。

旧版资料入库与检索流程图见[存档](archive/legacy-docs/operations/05-架构与选型存档.md)。

## 7. 关键取舍

- Go 通过进程内接口组织业务域，跨域不变量使用 PostgreSQL 事务；跨服务接线使用版本化 Protobuf。详细约束见 [Go 模块化单体设计](content/04-Go核心服务/design/01-Go模块化单体架构与RPC集成设计.md)。
- 项目查询不依赖模型、独立 RAG 服务或向量库。Agent 按授权装配任务上下文，个人记忆与项目证据隔离，资料归原业务域。
- 收费请求使用统一模型网关和原始回执。重放、恢复和正式采用各自保留业务身份和版本。 已确认的目标架构由 Agent 服务统一执行模型调用并编排计费，Go 管理模型接入、预设、验证发布及钱包写入。现有部署拓扑沿上文。 [设计48 §4.4](content/02-Agent运行时/design/01-Pi架构与技术选型设计.md#ai-runtime-ownership-review)。

**2026-12-29 提案，待评审。** [独立 AI 网关](content/01-AI网关/design/02-独立AI网关与号池调度架构设计.md#gw-ownership)拟向业务提供统一模型 API，独立控制流量、探活、降级与出站，保留 Agent 任务编排和 Go 授权、核销。厂商直连、自建推理与外部中转分别接入。限流和熔断采用[现成组件](content/01-AI网关/design/02-独立AI网关与号池调度架构设计.md#gw-components)。参见[运行诊断](/design/ai-gateway/diagnostics.html)、[服务总览](/design/ai-gateway/guide.html)、[目标服务边界](/design/ai-gateway/architecture.html)和[按入口迁移与回退](content/01-AI网关/plan/02-独立AI网关迁移与验收计划.md#gw-matrix)。

## 8. 实施与验证入口

| 要看什么                     | 入口                                                                     |
| ---------------------------- | ------------------------------------------------------------------------ |
| 工程工具、运行合同与质量门禁 | [PROJECT](./PROJECT.md)                                                  |
| 需求、方案、验收和实施       | [知识库首页](./content/index.mdx)                                        |
| 产品范围与交付接受           | [产品总览 PRD](content/04-Go核心服务/prd/03-产品总览与交付边界.md)       |
| 当前待办与阻塞               | [BACKLOG](https://github.com/StephenQiu30/glowloom/blob/main/BACKLOG.md) |

历史依赖和重构验收见[架构治理台账](./content/11-运维与治理/03-架构治理台账.md)。

验证按改动范围记录构建、浏览器、隔离集成和实际供应商结果；实施和真实部署以对应环境证据为准。
