---
archived: true
---

# Agent 服务架构与技术选型调研

现行架构见[设计48](../design/48-Agent服务Pi架构与技术选型设计.md)。以下路径仅对应调研时点。

> 观察日期：2026-11-25 ～ 2026-12-01\
> 研究对象：Agent 框架与执行内核（Mastra、Pi、DeepSeek Harness、Vercel AI SDK、LangChain、LangGraph）、AI 网关（Bifrost / LiteLLM / Portkey / New-API）、同赛道开源项目（[`glanderness/BeefTV`](https://github.com/glanderness/BeefTV) / [`HBAI-Ltd/Toonflow-app`](https://github.com/HBAI-Ltd/Toonflow-app)）、异步编排引擎（Temporal / Restate / DBOS）与双轨 Evals\
> 关联文档：[需求33](../requirement/33-Agent服务架构重构与技术选型需求.md) · [设计48](../design/48-Agent服务Pi架构与技术选型设计.md) · [PRD34](../prd/34-Agent服务架构重构与技术选型.md) · [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md)\
> 适用边界：本文记录公开源码事实、架构对比与选型依据，不替代用户确认，不作为工程实现或验收证明。

## 1. 生产级 AI Agent 服务语言与核心框架选型

### 1.1 语言生态格局

生产级 Agent 服务呈现 **TypeScript 与 Python 双主流**，Go 主要用于下层业务网关、计费与高并发基础设施：

| 维度 | TypeScript 阵营（SaaS / Web 产品内置 Agent 主流） | Python 阵营（复杂图编排 / 数据与 ML 主流） |
| --- | --- | --- |
| **代表框架** | Vercel AI SDK、Mastra、LangGraph.js、官方 TS SDK + 轻量自研 Harness | LangGraph、PydanticAI、Google ADK、OpenAI/Claude SDK |
| **服务壳趋势** | 趋向轻量化（Hono / Fastify / 纯内核库 + gRPC），重型 NestJS 较少见 | FastAPI 为绝对主流 |
| **持久化恢复** | Postgres Checkpoint（`@mastra/pg`）、自建租约表、Restate/Temporal | LangGraph Postgres Checkpointer、Temporal + PydanticAI |
| **核心优势** | 与 Next.js/React 同语言、端到端类型安全、流式与 MCP 生态一线 | 模型与数据科学包最全、复杂有状态图编排生态丰富 |

### 1.2 Agent 内核与服务宿主

2026-11-30 用户确认 **织光 Agent 服务采用 Pi，Vercel AI SDK 作为服务内模型网关，Temporal 承担长任务的持久执行**。当前 Mastra 包承担的角色和工作流职责需要逐步交接。已有 SDK Provider、模型授权头和预算中间件可继续复用。Producer、创作专家、审稿以及画布工作流的推理节点均由同一 Node 服务运行 Pi。Pi 负责角色委派，Temporal 记录长流程控制历史，Go 维护项目数据、权限和钱包。[需求确认](../requirement/33-Agent服务架构重构与技术选型需求.md#src-agv2-10) · [完整技术选型](../design/48-Agent服务Pi架构与技术选型设计.md#agent-stack-contract) · [Pi 核心库与宿主职责](#parse-harness-trial)

| 路径 | 能力与取舍 |
| --- | --- |
| Pi 核心库 | `pi-agent-core` 执行每个角色的模型与工具循环，宿主通过 `streamFn` 将模型请求交给 Vercel AI SDK。Pi 消息与事件在适配层转换，项目、Run、调用身份和授权贯穿同一次尝试。该组合适用于单步解析、跨角色协作和流程图中的推理步骤。[Pi Agent 接口](https://github.com/earendil-works/pi/blob/2786a5989ecfff70acacf8151bc232c73cd1b276/packages/agent/README.md#L202-L256) |
| BeefTV 的 Pi 宿主 | 上游为桌面助手装配 `pi-coding-agent`、`pi-ai` 和 `pi-durable`，在 SQLite 中保存会话。织光以 Temporal 恢复长流程，项目数据、产品进度和消费回执按原业务身份写入 PostgreSQL。[BeefTV 包清单](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/package.json) · [会话仓库](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/durable-session-repository.mjs#L185-L215) |
| 现有 Mastra + Vercel AI SDK | Mastra 提供会话、工具、文件工作流及检查点。Vercel AI SDK 的 Provider 工厂和模型中间件继续作为目标网关的实现基础。迁移须核对已受理运行的归属、可恢复步骤和已发生的业务效果。[本地依赖清单](../../../agent/package.json) |

## 2. BeefTV Agent 服务源码拆解与可复用工程模式

BeefTV 定位**本地优先桌面工作台**（Wails + Go + SQLite），内置创作助手 `agent-host/` 作为 Go 托管的 Node ESM 子进程运行，通过本地 HTTP / Unix Socket（`BEEFTV_OPS_PIPE`）与 Go 后端协作。剥离单机桌面特有约束（SQLite WAL、`BEEFTV_OPS_PIPE`、`X-Desktop-Token` 本地信任模型）后，其在 AI 影视/画布创作 Agent 上沉淀了 6 项高价值模式：

| 维度 | BeefTV 源码模块 | 核心工程机制 | Glowloom 零手写出网落地方式 |
| --- | --- | --- | --- |
| **有界画布读取视图** | `canvas-read-view.mjs` | 模型读取强制 `<40KB` UTF-8，返回 `revision` + 有界节点索引 + 分页 + JSON Pointer（`fieldPath`）按需下钻；截断字段显式标注 `complete: false` | Go/Canvas 负责权威分页与指针读取，Agent MCP Wrapper 做 `<40KB` 裁剪与标记 |
| **同轮写链 Rebase 与冲突熔断** | `operation-bridge.mjs` / `canvas-turn.mjs` | 同轮并行局部写操作（`REBASABLE_WRITES`）自动 Rebase 到最新 `revision`；整文档提交不 Rebase；外部变更立即触发 `canvas_context_changed` 熔断 | Go/Canvas 守 `expectedRevision` CAS，Agent MCP Wrapper 维护同轮写链 Rebase |
| **付费提案与提交** | Go `operations/` 与宿主操作身份 | 冻结待生成目标，按有效授权提交，重复提交取原任务。BeefTV 另提供可选的小额自动确认和制作额度 | Glowloom 每次付费生成以前台确认的明确清单为准。编辑已批参数、增项和主动重抽需要新确认 |
| **异步媒体任务等待** | `await-business-tasks.mjs` 与 Pi Durable | 当前路径向 Go 登记原任务，保存检查点并挂起，收到业务信号后核对进度。没有可用信号时定时回查。指定了目标节点时还要检查真实画布绑定 | 用原任务 ID、工作流恢复和 Go 交付回执实现相同效果。下节的短等待分片是 Glowloom 的策略。[BeefTV 信号与回查](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/await-business-tasks.mjs#L377-L408) · [绑定校验](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/await-business-tasks.mjs#L335-L374) |
| **多协议透传、Cache 锚点与持久预算** | `prompt-cache.mjs` / `model-fetch-proxy.mjs` / `model-stream-idle.mjs` / `durable-turn-budget.mjs` | 4 协议原生适配；将 `cache_control` 从易变末尾 `<studio_digest>/<plan>` 前移到前一个稳定历史块并固定 `metadata.user_id`；派发前落盘扣减请求/步数预算；流式空闲超时 | Pi 的模型请求交给 Vercel AI SDK 网关，绑定授权、派发前预算和取消信号。逐协议核对稳定缓存字段、空闲超时和实际用量，PG 保存预算消耗 |
| **结果态离线评测台** | `eval/sim-go.mjs` + `scenarios.mjs` + `request-efficiency-gate.mjs` | 内存版 Go 权威模拟器 + 确定性模型桩，零模型费跑全链路；判分只看终态画布/任务绑定/无重复扣费/请求效率 | Vitest 驱动 Pi、模拟模型和受控业务工具，按最终作品、任务身份和钱包回执断言 |

## 3. 异步媒体任务与审批恢复

Go 受理已批准的业务操作并返回稳定任务身份。长流程由 Temporal Workflow 持久等待审批、供应商回调或定时核对；Worker 只在实际有工作时运行 Activity。短等待仍可通过受权 `task.wait` 查询原任务。用户取消、迟到回调、Activity 超时或重试均先核对原请求、可信用量、已有素材及画布绑定。测试用同一份授权清单模拟审批落库后通知丢失、派发后崩溃和回调与计时器同时到达。[BeefTV 的业务信号和回查](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/await-business-tasks.mjs#L377-L408) · [Temporal 持久计时器](https://docs.temporal.io/develop/typescript/workflows/timers)

## 4. AI 网关与双轨 Evals 选型对照

### 4.1 AI 网关与同赛道对照

| 方案 | 核心技术栈 / 许可 | 优势 | 局限与选型结论 |
| --- | --- | --- | --- |
| **织光模型网关** | 当前 SDK Provider 指向受权 Go 入口，目标运行时网关由 Agent 内的 Vercel AI SDK Core 与官方 Provider 执行 LLM 调用 | 统一文本及多模态调用的派发、预算、计量、取消和可信用量归集 | 模型目录、价格、权限与钱包由 Go 维护。各客户端共用同一业务入口。[网关归属](../design/48-Agent服务Pi架构与技术选型设计.md#ai-runtime-ownership-review) |
| **Bifrost** | Go / Apache 2.0 | 微秒级低延迟、内置重试/降级/语义缓存 | 高级 RBAC 在企业版，可作为可选上游而非强依赖 |
| **LiteLLM** | Python / MIT 核心 | 厂商覆盖快 | 需独立 Python 运行时，流式开销高且协议转译偶吞特性（已否决） |
| **New-API** | Go / **AGPLv3** | 开箱即用多租户额度后台 | **AGPLv3** 存在商用合规传染风险（已排除） |

### 4.2 离线评测与线上观测双轨对照

| 工具 / 平台 | 定位与许可 | 适用分工 |
| --- | --- | --- |
| **Vitest、独立评分器、可控模型和模拟业务工具** | 离线回归 | 内容评测比对解析事实及证据、召回与盲评分镜建议。Pi 角色桩用于循环单测，模型网关另用 SDK Provider 测试替身或受控上游检验真实事件映射。按任务终态、画布回执与钱包记录测运行正确性。[Pi 测试 Provider](https://github.com/earendil-works/pi/blob/2786a5989ecfff70acacf8151bc232c73cd1b276/packages/ai/README.md#L1568-L1597) |
| **自托管 Langfuse（选定：线上观测）** | 开源 LLM 工程平台 / MIT 核心 | OTel 全链路 Tracing（串联 `traceparent`）、Prompt 版本管理（配本地缓存兜底）、坏 Case 沉淀 Dataset 与线上采样 |
| **Promptfoo / Braintrust** | CLI 红队 / 商业云托管 | Promptfoo 偏黑盒矩阵；Braintrust 闭源托管不满足自托管主权要求 |

## 5. 调研限制

- 本文结论基于 2026-11-25 至 2026-11-30 的公开资料、固定提交的类型定义与参考项目源码核查，未在本地实际编译运行 BeefTV 桌面端或压测 Bifrost/Langfuse。
- Pi 的 Go 工具绑定、受权模型调用、Temporal Worker 重启与历史重放、Go 费用回执均需隔离联调。已有 Mastra 的测试结果只证明原执行路径。

<a id="durable-agent-platforms"></a>

## 6. 通用 Agent 服务与在途运行治理

2026-11-27 核对公开技术文档。整体架构应覆盖资源发布、编排与检查点、工具权限、模型调用、观测和评测。

| 参考体系 | 已核对机制 | 织光采用的边界 |
| --- | --- | --- |
| Mastra | 会话与工作流依赖持久化存储，挂起运行由快照恢复。版本化 Skill Source 可从内容寻址存储装配技能树。 [存储](https://mastra.ai/docs/storage) · [Skills](https://mastra.ai/docs/sandbox/skills#custom-skill-sources) | 旧 Mastra 工作流依靠其快照恢复。目标由 Pi 执行角色，Temporal 调度长流程，PostgreSQL 保存作品与进度投影。在途工作流冻结实际定义与资源。 |
| LangGraph / LangSmith Agent Server | PostgreSQL 持有 Run、会话、记忆与检查点，Redis 承担 Worker 通信及临时元数据。审批恢复从被中断的节点重新进入。修改节点或数据形状之前须考虑已有检查点。 [数据平面](https://docs.langchain.com/langsmith/data-plane) · [中断](https://docs.langchain.com/oss/javascript/langgraph/interrupts#resuming-interrupts) · [兼容性](https://docs.langchain.com/oss/javascript/langgraph/backward-compatibility) | Redis 可用于产品事件通知。PG 保留用户进度与业务回执，长流程重放取 Temporal 历史。业务工具沿 Go 的授权、稳定操作身份和幂等回执承接重复执行。 |
| Langfuse | 发布标签可重新指向不同版本，具体版本可精确读取。 [Prompt 版本化](https://langfuse.com/docs/prompt-management/features/prompt-version-control) | 发布标签供新 Run 解析。运行持久化实际 Prompt 正文、内容摘要和可用的来源版本。 |
| Temporal | Pinned Worker 将运行绑定到特定 Worker 发布版本，旧运行可在旧构建排空。 [Worker Versioning](https://docs.temporal.io/worker-versioning#pinned-workflows) | 织光沿用同一个 Agent 服务合同。Temporal Worker 上线前回放冻结历史，保留能完成存量运行的构建或兼容逻辑，运行始终引用固定版本的业务资源。 |

<a id="workflow-engine-fit"></a>

### 6.1 Temporal 长任务与 Mastra 模块复评

2026-11-30 用户确认长任务需要 Temporal。当前 Agent 包、Go 依赖和 Compose 仍使用原有调度链。已有的 PG 恢复扫描查找租约过期的任务，并将有工作流标识的运行标记为待审批；Mastra 仍实际承担步骤挂起与恢复。采用 Temporal 的目标是稳定跨审批、跨进程和跨服务的长流程；收益用恢复时间、重复消费、人工介入及独立节点并行吞吐衡量。现行审批恢复（`agent/src/sessions/service.ts`） · 运行存储（`agent/src/sessions/store.ts`） · [需求确认](../requirement/33-Agent服务架构重构与技术选型需求.md#src-agv2-10)

| 复核对象 | 现有能力与织光取舍 |
| --- | --- |
| 原生 Temporal TypeScript SDK | Workflow 通过历史重放确定性控制逻辑，Activity 执行模型、工具、持久化和外部 API。Signal 可异步投递业务事件，调用方需要 Workflow 处理结果时可选 Update；持久计时器用于到期回查。生产路径首选原生 SDK，以冻结的画布 DAG 为数据，平台部署的解释器调度预先注册的节点。审批与供应商操作仍需稳定业务身份、可靠转发和幂等回执。[工作流边界](https://docs.temporal.io/workflow-definition) · [消息与响应](https://docs.temporal.io/develop/typescript/workflows/message-passing) · [Activity 幂等](https://docs.temporal.io/activity-definition#idempotency) |
| Mastra 定义流程，Temporal 执行 | 官方 `@mastra/temporal` 将步骤映射为 Activity，复用固定模板的输入输出 schema、步骤组合与通过步骤恢复的接口。核对 npm 发布包 0.6.3，自述标注实验性；要求 Node ≥22.13、Mastra Core ≥1.85.1-0 且低于 2.0.0-0；仓库 Node 24、锁定 Core 1.86.0 符合这两项版本条件。官方兼容表要求静态 Workflow ID 与可在构建时解析的链。工具无法为 Temporal 运行提供 Mastra 流式事件和 Studio 运行历史。织光文件流程使用 `state/setState`，用户画布会动态构造步骤并访问前序结果。这些语义要改写或单独实现。已有 Mastra 快照也不会因此自动进入 Temporal 历史。[固定发布包](https://www.npmjs.com/package/@mastra/temporal/v/0.6.3) · [官方支持与限制](https://mastra.ai/integrations/deploy/temporal#compatibility) · 文件流程（`agent/src/mastra/pipeline-engine.ts`） · 画布流程（`agent/src/mastra/canvas-workflow.ts`） |
| Mastra Agent 与 Memory | 迁移前，Mastra 定义制作人和专家，并配置最近 20 条消息与工作记忆。现行制作人和专家由 Pi 装配，宿主从当前会话读取历史。记忆模块有复用价值的场景是历史会话读取与偏好装配。以同一用户跨项目隔离、撤权、删除和恢复原会话为测试集，评估经 Pi 独立访问所需的适配、依赖与维护成本。Pi 角色装配（`agent/src/pi/team.ts`） · [官方 Memory](https://mastra.ai/docs/memory/overview) |
| MCP 客户端 | 当前 `@mastra/mcp` 能为每个项目和 Run 注入授权头、超时和 trace；此处经 Pi 继续调用 Go 即可单独测试。保留现有客户端可减少迁移工作，标准 MCP 客户端可缩小长期依赖。比较工具列表、取消、撤权、工具结果归一与连接释放，连同依赖成本决定。现有业务客户端（`agent/src/business/mcp-client.ts`） |
| Evals / Studio | `createScorer` 已用于短剧和轨迹评测，适合以开发依赖保留可重复的规则、既有错例和报告。须校准旧规则，例如短剧夹具把 `manualCanvasRedraw` 视为许可，现行付费合同需要创作者确认重抽对应的清单与报价。本次定向运行 `pnpm exec vitest run evals/short-drama.eval.test.ts evals/trajectory.eval.test.ts`，两个文件的 5 项离线测试通过；这组结果反映当前夹具接受的行为。迁移时补入明确批准和缺批准两例。首次解析的事实与有据事实 F1、召回和盲评仍按独立标准判断。Studio 可供开发者调试，实际画布与用户进度依旧由产品界面呈现。短剧评分器（`agent/evals/short-drama.eval.test.ts`） · 独立事实评分（`agent/evals/script-facts.ts`） · [Mastra Evals](https://mastra.ai/docs/evals/overview) |
| 可观测性及 Prompt | 项目 Prompt 注册器已直接调用 Langfuse 客户端；源码另有构建 `@mastra/langfuse` exporter 的函数。后者的注册、生效和上报需用 Trace 验证。新路径统一关联 Run、Workflow、Activity、模型调用与 Go 回执，验收可见性、敏感输入处理、重复上报后再定 exporter 的保留范围。项目接线（`agent/src/observability/langfuse.ts`） · [Mastra 观测](https://mastra.ai/docs/observability/overview) |

**对照怎么做。** 用同一份固定短剧六阶段模板和一张由创作者改过的 DAG。先用原生 Temporal 跑通；隔离分支用锁定的 Mastra 适配器测同一批冻结输入。记录可编译的节点和改写点，比较审批传递、结果回到 Pi、前端事件、更换 Worker 的历史重放，以及重复回调下的真实作品效果和钱包回执。实验组隔离，使用模拟供应商保证同一份报价不会产生两次真实消费。当前建议是原生 SDK 承载生产长流程、保留现有离线评分资产，并分别评估固定模板的 Mastra 编排接口和独立工具模块。包版本范围满足仅是安装前提，两条路径均未在本轮对照实跑。[产品设计](../design/48-Agent服务Pi架构与技术选型设计.md#workflow-engine-choice)

目录资源发布和检查点生命周期由[设计48 §7.8](../design/48-Agent服务Pi架构与技术选型设计.md#agent-resource-layout)维护。模型、工具与计费的业务权威见[设计07（原33）](../design/07-AI平台接入市场调研与架构设计.md#agent-gateway-billing)。

## 7. Toonflow 的 Agent 资源与工具装配

2026-11-27 通过 GitHub 核对 Toonflow 提交 `eecf51547`。其 Agent 入口使用 Pi 的会话运行时，装配模型、工具和资源。子 Agent 创建独立会话，向父会话转发工具与进展事件。 [运行入口](https://github.com/HBAI-Ltd/Toonflow-app/blob/eecf51547af47eb504822186bd3f2dee369125ff/apps/server/src/agent/runtime/index.ts#L1-L50) · [委派](https://github.com/HBAI-Ltd/Toonflow-app/blob/eecf51547af47eb504822186bd3f2dee369125ff/apps/server/src/agent/runtime/delegation.ts#L19-L51)

其资源装配组合工作区约定、系统 Prompt、当轮工具和 Skill 目录。默认 Prompt 指导模型按需读 Skill 正文及相关附件，并检查当前工具权限。织光由 Pi 宿主给每个角色装配独立指令、按需加载的 Skill 和本次运行获准的工具。计费归其独立的多租户模块，接入与用量证据见专项研究。 [资源装配](https://github.com/HBAI-Ltd/Toonflow-app/blob/eecf51547af47eb504822186bd3f2dee369125ff/apps/server/src/agent/runtime/resources.ts#L12-L47) · [Prompt](https://github.com/HBAI-Ltd/Toonflow-app/blob/eecf51547af47eb504822186bd3f2dee369125ff/apps/server/src/agent/runtime/prompt.ts#L13-L19) · [计费调研](06-模型号池与多供应商路由调研.md#agent-gateway-billing)

## 8. 面向分集知识与可编辑画布流程的选型

2026-11-30 核对既有画布流程和项目证据工具。对于创作者连线的「整理剧本、抽取设定、审稿」流程，画布表达依赖、分支与输入输出，Pi 承接每个推理步骤。工程上的分工见下表。[完整选型](../design/48-Agent服务Pi架构与技术选型设计.md#agent-stack-contract)

| 问题 | 织光采用的方式 |
| --- | --- |
| 哪一镜需要重新跑 | 受理时保存流程图、节点和所用资源。Temporal 的 Workflow 依照冻结图协调依赖、重试和审批，核对受影响的下游。调用 Pi 时给出本节点的角色、资料、工具和范围。 |
| 跨集事实怎样引用 | Go 在项目和来源修订的权限范围内由 Milvus 返回向量候选，再从 PostgreSQL 回读原文。Pi 专家拿到同一镜头、出处与状态变更，形成可校验的意见和修改建议。[项目知识库](../design/50-创作项目知识库设计.md#episode-agent-rag) |
| 建议如何落到画布 | Go 按预期修订和稳定操作身份接收结果。画布把评审卡关联到原镜头，保留具体引文、采用状态与修改后的复评入口。 |
| 怎样检验质量 | 从工作区的旧实现保留基线结果，给 Pi 固定题面、模型、资源和预算。分别测首次解析、检索、审稿和交付，记录不能执行的题与严重错例。[解析评测](../design/50-创作项目知识库设计.md#parse-content-evals) |

<a id="parse-harness-trial"></a>

## 9. Pi 的生产职责与 PoC 验证边界

以下结论基于 Pi 固定提交 `2786a598`。采用 Pi 已确定，PoC 验证具体实现能否在本项目的授权、恢复、收费与作品质量约束下交付。

| 能力 | 上游可核查的接口 | 织光的责任 |
| --- | --- | --- |
| 角色循环与委派 | `@earendil-works/pi-agent-core` 的 `Agent` 可注入 `streamFn` 和受控 `AgentTool`，支持工具前后钩子、取消与事件。工具可在一轮中并行或顺序执行。[Agent 选项](https://github.com/earendil-works/pi/blob/2786a5989ecfff70acacf8151bc232c73cd1b276/packages/agent/README.md#L202-L256) · [工具签名](https://github.com/earendil-works/pi/blob/2786a5989ecfff70acacf8151bc232c73cd1b276/packages/agent/src/types.ts#L478-L512) | Producer 和各专家使用 Pi。宿主记录父子关系、预算、取消、结果和恢复位置。内部 MCP 客户端只将已授权的业务工具映射给指定角色，Go 在执行时再校验权限。 |
| 模型请求 | Pi 支持注入 `streamFn`。Vercel AI SDK 在一次 `generateText` 或 `streamText` 调用中接收模型、消息和工具定义，工具声明的 `execute` 可省略，结果包含工具提议、结束原因和用量。[Pi 模型函数](https://github.com/earendil-works/pi/blob/2786a5989ecfff70acacf8151bc232c73cd1b276/packages/agent/README.md#L202-L256) · [AI SDK Core](https://ai-sdk.dev/docs/ai-sdk-core/generating-text) · [工具声明](https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling) | 宿主实现单轮转换，向 Vercel Provider 提交消息、授权和纯工具声明，由 Pi 执行返回的工具提议并发起下一轮。调研时的 Go Run 入口只接受非流式，先以 `generateText` 验证完整结果至 Pi 事件的映射。流式线路另测 `streamText`、取消、实际用量与重复事件。有副作用的调用由授权网关统一管理尝试次数。[当时的网关实现](https://github.com/StephenQiu30/glowloom/blob/5af1eceac032e25d17103c6cc6707cafb1027091/backend/internal/agent/adapter/http/llm_gateway.go#L149-L156) |
| 持久化与恢复 | 独立 `pi-durable` 包标为实验性，展示 SQLite 的会话恢复。BeefTV 使用该包提供其本地桌面会话。[上游状态](https://github.com/earendil-works/pi/blob/2786a5989ecfff70acacf8151bc232c73cd1b276/packages/durable/README.md#L1-L7) · [SQLite 示例](https://github.com/earendil-works/pi/blob/2786a5989ecfff70acacf8151bc232c73cd1b276/packages/durable/README.md#L117-L123) | 目标由 Temporal 历史恢复长任务控制位置，PostgreSQL 提供会话、已批准清单、资源及用户事件，Go 按业务身份确认实际副作用。 |
| DSH 与市场 Skill | DSH 在开发者预览中，通过作用域管理 Skill，按需装配静态资源。[DSH 状态](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/README.md#developer-preview) · [作用域](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/docs/subsystems/skills.zh.md#L225-L235) | 借鉴项目作用域和资源装配。作者自助发布声明式内容，平台绑定已有工具，运行冻结实际生效的 Skill、Prompt 及附件。 |

**PoC 的判据。** 以同一份获准使用的多集剧本验证 Pi 从解析到跨集审稿的路径。保存首次结构化产物，用独立标注核对事实 F1、有原文支持的事实 F1、证据召回、无答案误报与人工盲评。另在隔离 Temporal、PostgreSQL 与模拟模型上执行父子委派、授权拒绝、采纳建议后重评、审批时重启与受理后重放，验证回到同一任务、画布对象与钱包回执。对照原实现只用于定位回归和修正 Pi 实现。质量差距、协议不通或恢复失败都需修复并复测，再扩大切换范围。[解析评测设计](../design/50-创作项目知识库设计.md#parse-content-evals)

<a id="beeftv-service-integration"></a>

## 10. BeefTV 行为对标与 Glowloom 自研范围

2026-11-30 核对 `glanderness/BeefTV` 的 `main` 指向 `f46f5c44`。一笔分镜制作在 BeefTV 跨过三处边界：本地 JS 宿主用 Pi 调模型并选工具，Go 操作层读写真实工程，前端凭修订和节点身份呈现变化。Glowloom 以交付、审批、恢复和分享时用户能观察到的结果为对标依据。团队独立编写业务代码、工具合同、Skill 正文、模板、示例和测试，依托自己的项目权限、PostgreSQL、Yjs 和钱包。BeefTV 的代码、技能包和素材仅限研究。产品技术选型与统一接口以[设计48](../design/48-Agent服务Pi架构与技术选型设计.md#agent-stack-contract)为准。

| 能力 | BeefTV 主干实做 | Glowloom 的实现位置 |
| --- | --- | --- |
| 助手与编排 | 依赖 `pi-coding-agent`、`pi-ai`、`pi-durable` 和 Chord 1.6.0。当前持久会话由 `Harness.open` 打开会话对应的 SQLite。对话里的 `plan_update` 是有状态的制作清单，一次最多一项进行中。[包清单](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/package.json) · [会话](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/durable-session-repository.mjs#L185-L215) · [计划](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/plan.mjs#L36-L76) | Node 服务统一运行 Pi。Producer 委派、解析和审稿使用受权角色和工具，流程图和审批在应用库留存，Temporal 记录长任务历史并恢复控制流。解析和审稿需要可校验、能定位来源的结构化成果 |
| 模型接入 | Go 提供选定渠道的模型、协议和连接配置，宿主注册 Pi Provider，派发前预留请求次数并记录请求身份。[Go 渠道](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/backend/internal/assistant/provider.go#L38-L51) · [注册与选模](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/server.mjs#L93-L105) · [派发](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/model-fetch-proxy.mjs#L86-L125) | 首轮只试一个已发布文本模型，经当前 Go 受权入口保留项目、Run、预算、取消和用量。该入口会拒绝 `stream: true`。用注入的 Pi `streamFn` 通过 Vercel AI SDK 的非流式调用完成该线路的接入，校验实际出站参数与返回事件。统一模型执行迁入 Agent 是既定方向，Go 管目录、价格和钱包。[网关分工](../design/48-Agent服务Pi架构与技术选型设计.md#ai-runtime-ownership-review) |
| Skill 与项目知识 | 宿主按画布和会话取已选 Skill，通过 Go 的 `skill.catalog`、`skill.get` 按版读取。Creative Bible 保存人物、场地、风格和镜头约定，摘要随画布上下文注入。[宿主装配](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/server.mjs#L289-L313) · [版本校验](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/skill-resource.mjs#L16-L50) · [设定集](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/backend/internal/creativebible/store.go#L19-L65) | 市场只接受声明式 Skill。由平台将能力名称绑定到已登记工具，每次执行再按用户和项目授权过滤。项目摘要服务快速定向，跨集事实另存集场、实体、极性、来源和版本，由 Go 的 `search_project_evidence` 与 `read_project_evidence` 检索、回源。[项目知识与评测](../design/50-创作项目知识库设计.md#episode-agent-rag) |
| 画布和分享 | `canvas.script.prepare` 可建立分镜行、相邻的首帧与视频草稿及连线。前端收到变更后高亮，用户点选才平移到目标。工程包包含画布和媒体，导入创建可编辑副本。[分镜布局](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/backend/internal/canvas/storyboard_prepare.go#L158-L239) · [点击定位](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/web/src/pages/canvas/use-canvas-project-actions.tsx#L435-L451) · [导入副本](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/web/src/stores/canvas/use-canvas-store.ts#L197-L223) | Agent 返回来源版本、镜头身份和结构化候选，Go 通过 `canvas_commands` 核对预期修订并提交 Yjs 变更。回执补齐本次实际影响的节点，让评审卡默认折叠在原镜头旁，支持跳转和刷新。只把作者明确导出的可分享内容放入副本 |
| 收费和交付 | 先冻结目标。有可选的会话小额自动确认。任务受理后可挂起至业务信号，恢复时核对原任务；目标画布已绑定才报告该镜交付成功。[自动确认条件](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/backend/internal/operations/assistant_auto_confirm.go#L114-L143) · [原任务与绑定](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/await-business-tasks.mjs#L335-L408) | 提示词、素材、参数和任务清单可在提交前编辑。Go 对明确清单报价并受理用户确认。执行和回收复用同一操作身份。素材已保存但卡片未绑定时，只修复绑定。验证重放时核对原订单、原任务、一份钱包回执及同一画布对象 |
| Evals 与 DSH | 内置评测以最终画布、任务、审批、重复数、冲突恢复和 Skill 保持率等打分。S7 用模拟缺陷描述。外部对照可用 DSH、Codex 或 Claude Code 驱动同一模拟器，部分宿主场景只适用于内置助手。[指标和限制](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/eval/README.md#L143-L159) · [外部驱动](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/agent-host/eval/README.md#L196-L217) | 复用以业务结果判分的办法。另用独立标注衡量解析的事实与有据事实 F1、检索的 Recall@6 和无答案误报，分镜修改建议请创作者盲评。DSH 的外部驱动可作为研究参考。研发验证 Pi 迁移时固定同一模型、工具可见范围、Skill、语料和重试预算，并保留迁移前结果 |

**两份原版 Skill 的只读兼容性实验。** 取上述提交中 `beeftv-canvas` 和 `beeftv-media-review` 的完整技能目录（各仅一份 `SKILL.md`），交给 Glowloom 的 `pinSkill` 与 `filterToolsByAllowlist`。两者都能解析并固定内容摘要，读出的 `allowedTools` 都为空。放入两个现有证据工具后，过滤结果均为零。该结果说明本次读取覆盖的格式和权限行为。Glowloom 自行编写审片准则并绑定受权工具，例如评审成片需要画帧或声音做依据，评审文字分镜则引用镜头和剧本原文。[画布 Skill](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/plugins/beeftv-skills/skills/beeftv-canvas/SKILL.md#L33-L52) · [审片 Skill](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/plugins/beeftv-skills/skills/beeftv-media-review/SKILL.md#L10-L42)

**首轮对标的验收样例。** 使用相同输入准备两镜。第一镜需首帧和视频，第二镜沿用已有道具。记录实际节点、行与素材的关联。准备结束应可预览、编辑且没有付费任务。确认列出的生成项后模拟断线并重放，核对一份原任务、一张原卡及正确素材。接着只改第二镜，刷新并检查第一镜的内容与布局。两端用同一验收表记录准备、授权、绑定和局部编辑。Glowloom 的跨集审稿额外要求从意见跳回原文和复评，并在获准剧本上报告作品数、题数和实质错例。此次验证覆盖上游源码和本地 Skill 加载。两产品同模型实跑及真实付费、视觉质量仍待对照。

[调研导航](00-调研导航.md) · [需求33](../requirement/33-Agent服务架构重构与技术选型需求.md) · [设计48](../design/48-Agent服务Pi架构与技术选型设计.md)

<a id="pi-langchain-langgraph"></a>

## 11. Pi、LangChain 与 LangGraph 对照

**观察日期 2026-12-01。** 按全新服务的业务边界对照 TypeScript 方案。框架能力依据上游文档，工程代价从项目权限、业务回执、用户编辑的流程图和资金控制要求推导。本轮未做不同框架的吞吐或生成质量排名。

| 方案 | SDK 已提供的能力 | 全新服务的落地代价和取舍 |
| --- | --- | --- |
| Pi Agent Core + Vercel AI SDK + Temporal | Pi 提供可替换模型流、工具循环、事件、取消和上下文转换钩子。网关统一模型协议和用量。Temporal 管长流程调度、持久等待、重放和 Activity 重试。 | 能分别实现独立角色、Go 工具授权及资金回执。宿主需要实现会话查询、上下文预算、压缩和角色隔离。开发维护成本主要在这一层。优先基线。[Pi Core](https://raw.githubusercontent.com/earendil-works/pi/main/packages/agent/README.md) · [AI SDK 模型调用](https://ai-sdk.dev/docs/ai-sdk-core/generating-text) · [Temporal Activity](https://docs.temporal.io/activity-definition) |
| LangChain JS `createAgent` | 组合模型、工具、Prompt 与 middleware，内置历史摘要 middleware，可接 checkpointer 保存线程状态。工具和模型集成丰富。 | 可作为 Agent 循环的备选。选用后需装配 Vercel Provider、原生工具事件、Go 工具授权、历史恢复、计量和追踪。摘要 middleware 能减少实现量，业务事实、访问权限和来源撤回仍由织光处理。[LangChain 概览](https://docs.langchain.com/oss/javascript/langchain/overview) · [短期记忆与摘要](https://docs.langchain.com/oss/javascript/langchain/short-term-memory) |
| LangGraph JS | 显式图状态、边、子图、按线程检查点、interrupt、状态回查和恢复。可独立于 LangChain 使用。 | 适用于图状态和人机中断为主要运行模型的系统。接入本项目的同一长流程会与 Temporal 重叠，需要重新定义哪方推进节点，哪方负责等待、取消、恢复和状态查询。图可视化可借鉴其节点、状态和中断的展示方式，画布 DAG 依旧由织光定义。若将来做对照，为同一流程实例指定唯一调度者。[LangGraph 概览](https://docs.langchain.com/oss/javascript/langgraph/overview) · [持久化](https://docs.langchain.com/oss/javascript/langgraph/persistence) · [故障恢复](https://docs.langchain.com/oss/javascript/langgraph/fault-tolerance) |

Pi 自动压缩的参考实现位于 `coding-agent` 宿主，包含保留最近消息、摘要旧消息和分支摘要。当前使用的 Core 提供上下文转换能力，织光需自行定义何时压缩、摘要怎么持久化、怎样审查证据访问权限。采用 LangChain 或 LangGraph 同样需要这些业务规则。[Pi Core 消息流](https://raw.githubusercontent.com/earendil-works/pi/main/packages/agent/README.md) · [Pi 压缩参考](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/compaction.md)

**Mastra 的选择。** 新服务用 Mastra MCP 作为受控的工具连接适配，Skill 的发布、授权与冻结归织光。历史工作流和数据的承接独立验证。上游 Observational Memory 用 Observer 记录较早对话并由 Reflector 再压缩。可把此方法当作长对话质量对照，统一用织光控制的会话存储、模型网关和评测样本衡量。可选的 Memory、Workflow 和向量组件各自按需要复评，当前落地由[设计48](../design/48-Agent服务Pi架构与技术选型设计.md#agent-context-and-memory)定责。[Mastra MCP](https://mastra.ai/docs/connections/mcp) · [Observational Memory](https://mastra.ai/docs/memory/observational-memory)

**复评条件。** 用同一模型、Prompt、Skill、工具权限、样本和预期回执比较。Pi 在长对话中若持续无法满足上下文质量或维护成本要求，才做 LangChain 摘要和循环的窄范围对照。只有产品明确要求当前流程图与 Temporal 无法合理表达的持久图语义时，再立项比较 LangGraph。判断依据为关键约束保留、内容正确率、重复业务效果、故障恢复和改造量。数据与向量存储依据见[研究11](11-创作项目知识库向量检索技术选型调研.md)。
