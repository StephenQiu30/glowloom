# Agent 推理链路（CoT / ReAct）、Tool Calling、MCP 与 RAG 协同设计

> **状态**：已随 2026-12-03 Phase 1–5 源码基线（`2850375`）落地核心代码与单元测试，隔离 PostgreSQL / Temporal / 真实模型联验按 Plan43 推进。
> **关联文档**：[需求33 · Agent 服务架构重构](../requirement/33-Agent服务架构重构与技术选型需求.md) · [需求19 · 完整创作 Agent 与项目知识库](../requirement/19-完整创作Agent与Skill多Agent需求.md) · [设计48 · Agent 服务 Pi 架构与技术选型](48-Agent服务Pi架构与技术选型设计.md) · [设计50 · 创作项目知识库设计](50-创作项目知识库设计.md) · [PRD34 · Agent 服务架构重构](../prd/34-Agent服务架构重构与技术选型.md) · [PRD19 · 完整创作 Agent](../prd/19-完整创作Agent与Skill多Agent.md) · [Plan43 · 执行计划](../plan/43-Agent服务Pi架构重构执行计划.md)

本专项设计承接[设计48](48-Agent服务Pi架构与技术选型设计.md)的总体服务骨架与[设计50](50-创作项目知识库设计.md)的项目取证规则，对织光 Agent 运行时内部最核心的四条执行链路——**思考链（CoT）与 ReAct 推理循环、Tool Calling 安全策略与 HITL 审批、官方 MCP 与双向强类型 gRPC 协议、分层 Agentic RAG 协同架构**——给出统一技术合同、数据与权限边界、异常恢复规则及验证矩阵。

---

MCP 协商版本、工具 Schema、错误模型和 Agent 运行约束以[项目 Agent 协作与协议规范](../../PROJECT.md#agent-protocol-standards)为准。

## 1. 设计目标、约束与对应规格

### 1.1 解决的问题与设计目标

1. **推理过程透明且不污染后续上下文**：长剧情推演、跨集连戏审稿与复杂画布编排需要深度思考（CoT）和多步 ReAct 迭代；系统必须支持跨供应商统一配置思考力度、同轮多步工具循环内保真推理块及加密签名、实时流式推送脱敏摘要，并在跨轮次组装 Prompt 时彻底剥离历史思考链，避免 Token 膨胀与提示词污染。
2. **工具调用零越权、零静默扣费、零名称硬编码**：所有工具执行必须受制于「角色权限 ∩ Skill 声明 ∩ MCP 运行时发现 ∩ 计费动作 HITL 审批」四重交集；输出校验与画布写回完全由标准 `SKILL.md` 的 `metadata['glowloom.delivery']` 驱动，禁止前后端与 Agent 按 Skill 名称硬编码分支。
3. **协议层彻底收敛**：移除 Mastra 运行时与冗余包装层，内部服务通信收敛为强类型双向 gRPC（`AgentRuntime` / `AiRuntimeGateway` / `AgentBusiness`），工具发现与执行收敛为官方 `@modelcontextprotocol/sdk` Streamable HTTP，出站 HTTP 收敛为 `undici` 封装客户端并自动透传 W3C `traceparent`。
4. **知识库（RAG）权威数据与执行面解耦**：项目级事实、来源版本、权限撤回、预算/账务及最终正文回源继续由 Go 控制面持有；项目 Embedding、Milvus 向量索引/查询、查询改写、融合/重排和 Temporal 索引任务迁入 Agent。Agent 只能通过强类型授权合同取得受限版本化来源，不能直连 Go DB；返回候选必须由 Go 按当前 ACL/版本复核，Milvus 不保存项目原文。

### 1.2 对应需求规格与职责切分

| 规格来源 | 覆盖条目 | 本专项设计职责 | 协同专题设计 |
| --- | --- | --- | --- |
| [需求33](../requirement/33-Agent服务架构重构与技术选型需求.md) | FR-AGV2-01～08、FR-AGV2-11～14、NFR-AGV2-01～02 | CoT/ReAct 执行循环、8 层 Context 装配、Tool Calling 四重交集策略、官方 MCP 会话管理、双向 gRPC 与 Temporal 沙箱编排 | [设计48](48-Agent服务Pi架构与技术选型设计.md)（服务总体架构、入口归属与模型网关） |
| [需求19](../requirement/19-完整创作Agent与Skill多Agent需求.md) | AGH-055～059、SRC-AGH-31～34 | Go 项目证据授权/回源与 Agent RAG/Milvus 执行接口、Agentic RAG 多步取证、项目向量 adapter 与 `agent_*` 私有集合隔离、Temporal 索引流水线 | [设计50](50-创作项目知识库设计.md)（项目来源版本、ACL 授权、发布/撤回与评测口径） |
| [需求34](../requirement/34-AI短剧制作多Agent编排需求.md) | 专家委派与六阶段审批 | Producer/专家角色的工具权限边界、审批挂起与恢复契约 | [设计49](49-AI短剧制作三层Agent与六阶段Workflow设计.md)（短剧三层角色与六阶段业务产物） |

### 1.3 不可违背的系统约束

1. **数据库唯一真源与受限角色**：全部 PostgreSQL 结构唯一由 `backend/db/schema.sql` 定义，严禁任何服务启动或运行期动态 DDL。`glowloom_agent` 角色对 `agent_business`、`public` 与钱包表零写权限；离线 Skill 入库同步只能由受权运维/应用 DSN 通过幂等 `pnpm skills:sync` 执行。
2. **Temporal 沙箱物理隔离**：`agent/src/temporal/workflows.ts` 与 `agent/src/modules/orchestration/temporal/workflows/*` 严禁引入 `@nestjs/*`、`reflect-metadata`、`undici`、`pg`、`@prisma/client`、`generated/prisma`，由架构边界单测（`tests/module-boundaries.test.ts`）强制拦截。ORM 与 AI 运行时网关详细设计见[设计54](54-Agent服务AI运行时网关与Prisma数据层设计.md)。
3. **Milvus 适配器与权限隔离**：Skill/Memory 使用的 Agent 私有向量 adapter 继续只允许 `agent_*` 集合。项目 RAG 使用独立 `ProjectEvidenceIndex` adapter 和 Agent-owned `agent_project_evidence` 集合，固定组织/项目/generation/release/profile 过滤；它不存正文、不连 Go DB。Go 只通过强类型索引/候选合同提供受限来源，并最终复核 ACL 和版本。两个 adapter 不共享无界 collection 参数。
4. **单一出站 HTTP 通道**：Agent 源码 `src/` 除 `src/infrastructure/http/http-client.service.ts` 外，ESLint 禁止裸调全局 `fetch`，强制经 `HttpClientService (undici)` 统一施加超时、熔断与 `traceparent` 透传。

---

## 2. 关键场景与流程

### 2.1 CoT + ReAct 多步推理与跨轮 Context 装配流程

一次创作者提问或审稿任务进入 Agent 后，完整经历「入参组装 → CoT 思考与 ReAct 循环 → 工具回执注入 → 脱敏流式推送与持久化 → 跨轮剥离」闭环：

```mermaid
sequenceDiagram
    autonumber
    participant UI as Frontend / Go SSE
    participant GRPC as NestJS AgentRuntimeController
    participant SVC as SessionService + ContextAssembler
    participant PI as Pi Agent Loop (ReAct)
    participant AI as Vercel AI SDK + Go AI Gateway
    participant MCP as McpSessionManager (Go MCP)
    participant DB as PostgreSQL (agent schema)

    UI->>GRPC: StartRun (含 goal, manifest, traceparent)
    GRPC->>SVC: 解析动态 Skill 合同与 reasoningEffort
    SVC->>DB: 读取历史消息 / 区间摘要 / 用户偏好
    SVC->>SVC: ContextAssembler 8层装配（剥离历史 reasoning 块）
    SVC->>PI: 启动 ReAct 循环 + ReasoningPolicy providerOptions

    loop Step 1..N (受 maxModelRequests / maxToolSteps 约束)
        PI->>AI: streamFn(messages含本轮signature, tools, providerOptions)
        AI-->>PI: reasoning-delta (CoT) + tool-call / text-delta
        PI->>SVC: ReasoningSanitizer 脱敏（屏蔽凭证与内部路径）
        SVC-->>UI: 推送 assistant.reasoning.delta / assistant.text.delta
        alt 模型发出 tool-call
            PI->>MCP: 执行 ToolPolicy 放行的工具（携带 RunIdentityHeaders）
            MCP-->>PI: 工具回执（含证据版本 / 画布修订 / 报价单）
            Note over PI: 本轮保留 assistant(thinking + signature) + tool_result
        else 模型完成最终输出
            PI-->>SVC: 最终 assistantText + reasoning + usage(reasoningTokens)
        end
    end

    SVC->>SVC: DeliveryRegistry 按 glowloom.delivery 策略校验
    SVC->>DB: 持久化 kind='reasoning'(脱敏) 与 kind='assistant' + ContextManifest
    SVC-->>UI: 推送 run.completed
```

### 2.2 Tool Calling 审批门禁（HITL）与非计费/计费分流

```mermaid
flowchart TD
    A["Pi 发起工具调用 tool_name(args)"] --> B{"ToolPolicyService<br/>四重交集校验"}
    B -->|"越权 / 不在 Skill 声明或角色允许集"| R["拒绝并返回结构化错误<br/>不产生业务副作用"]
    B -->|"通过"| C{"工具效果分级<br/>effect"}
    C -->|"read (检索/画布读取/Skill读取)"| D["直连 Go MCP 执行<br/>写入工具观测与证据缓存"]
    C -->|"write (草稿写入/单镜建议)"| E["携带预期修订 expected_revision<br/>通过 Go MCP 幂等执行"]
    C -->|"billable (图片/视频/音频生成)"| F["调用 operation_propose /<br/>operation_batch_quote 冻结报价"]
    F --> G["Temporal Workflow 持久挂起<br/>等待 Go 权威审批 Signal"]
    G -->|"创作者拒绝 / 撤权 / 报价过期"| H["记录拒绝回执，零媒体派发"]
    G -->|"创作者批准 (Decision ID)"| I["Go 核验预算与修订后唯一确认<br/>回传业务操作与资产回执"]
```

### 2.3 分层 RAG（Go 控制面 × Agent 计算面）取证与入库流程

```mermaid
flowchart LR
    subgraph Go["Go 权威控制面（来源 / 版本 / ACL / 账务）"]
        PG[("PostgreSQL<br/>source / version / ACL / index manifest")]
        OUTBOX["Durable index task / outbox"]
        GB["AgentBusiness<br/>授权批次 / 候选回源 / 用量结算"]
    end

    subgraph Agent["Agent RAG 执行面（NestJS + Gateway + Temporal）"]
        WF["Temporal<br/>ProjectEvidenceIndexWorkflow<br/>取源 → Embedding → upsert"]
        RAG["Agentic RAG<br/>查询改写 → 向量/词法融合 → 重排 → [E1]"]
        AM[("Milvus<br/>agent_project_evidence")]
        PRIVATE[("Milvus agent_*<br/>Skill / Memory")]
    end

    PG --> OUTBOX
    OUTBOX -->|"Go → AgentRuntime：启动带 generation 的 workflow"| WF
    WF -->|"Agent → AgentBusiness：取当前获准来源批次 / ack"| GB
    GB -->|"同版来源 + 授权复核"| PG
    WF -->|"向量与稳定来源 ID"| AM
    RAG --> AM
    RAG -->|"候选 ID/version，不返回原文"| GB
    GB -->|"Go 最终 ACL/版本复核并回源正文"| PG
    PG -->|"带引用的已授权正文"| RAG
    RAG -.-> PRIVATE
```

---

## 3. 备选方案与取舍

以下关键架构决定以稳定 `DEC-AGRT-*` 编号登记，统一约束 `agent/`、`backend/` 与 `frontend/` 实现：

| 决策 ID | 主题 | 采纳方案 | 淘汰方案与放弃理由 | 复评条件 |
| --- | --- | --- | --- | --- |
| `DEC-AGRT-01` | **CoT 思考链生命周期管理** | **同轮多步工具循环内保真（含 `providerMetadata.signature`），跨轮组装 LLM Context 时彻底剥离；UI 展示与落库前经 `ReasoningSanitizerService` 脱敏** | ① 全量历史思考链回灌：Token 费用指数膨胀且诱发模型复读旧推理错误；② 完全丢弃思考链：破坏 Anthropic Extended Thinking / OpenAI Responses 多步工具签名校验，且创作者无法审查审稿依据 | 上游供应商取消同轮 thinking signature 要求或引入原生推理压缩协议 |
| `DEC-AGRT-02` | **ReAct 推理内核与模型接入** | **Pi (`@earendil-works/pi-agent-core`) 负责 ReAct 步进循环与角色切换 + Vercel AI SDK 负责统一多模型 `streamFn`（经 Go 受权网关）** | 使用 Mastra Agent/Workflow 封装：依赖树重、与 Zod v4 / NestJS DI / Temporal 原生沙箱存在版本与抽象冲突，已于 Phase 1 全量移除 | Pi 上游停止维护或 Vercel AI SDK 原生提供等价受控状态机 |
| `DEC-AGRT-03` | **MCP 协议客户端选型** | **直接使用官方 `@modelcontextprotocol/sdk`（Streamable HTTP），封装 `McpSessionManagerService` 统一连接、超时与 `finally` 释放** | 继续使用 `@mastra/mcp`：跟随 Mastra 引入非必要传输封装与依赖锁死；协议更新滞后于 MCP 官方规范 | 无；保持跟随官方 MCP SDK 主线 |
| `DEC-AGRT-04` | **Tool Calling 权限与动态 Skill 绑定** | **四重交集（Role ∩ Skill ∩ MCP ∩ HITL）+ 零硬编码 `SKILL.md` (`metadata['glowloom.*']`) + `DeliveryRegistryService` 按交付策略路由** | 保留 `agent/capabilities/` + `domain.json` + 前后端按 Skill 名称 `if/else`：双轨元数据割裂，每次新增 Skill 均需改三端代码 | 未来引入第三方托管可执行代码插件时，需另行评审隔离沙箱合同 |
| `DEC-AGRT-05` | **RAG 知识库与 Milvus 权责切分** | **双平面混合架构：Go 独占 `project_evidence` 与 PostgreSQL ACL/版本控制面；Agent 承担 Temporal 异步解析/切分/向量化计算面、Pi Agentic RAG 多步取证，以及严格前缀隔离的 `agent_*` 私有集合** | ① Agent 直连 `project_evidence`：绕过 Go 项目权限与撤权实时校验，存在跨项目泄露高风险；② Go 承担全部智能切分与多步查询改写：Go 侧难以维护复杂 Prompt/LLM 编排与多模型推理链 | 仅当项目规模需要独立向量检索微服务时，从 Go 控制面平滑拆出 |
| `DEC-AGRT-06` | **服务间通信协议** | **Go ↔ Agent 双向强类型 gRPC（`runtime.proto` + `ts-proto nestJs=true`）；健康探针用 Fastify 5 HTTP（`:4401`）；出站 HTTP 统一 `HttpClientService (undici)`** | 保留旧 HTTP JSON 隧道或 `@nestjs/axios`：失去编译期强类型契约，且多套 HTTP 客户端难以统一注入 `traceparent` 与超时熔断 | 无；所有新增跨服务控制面 RPC 均须先更新 `runtime.proto` |
| `DEC-AGRT-07` | **项目 RAG/Milvus 执行面归属（2026-12-05）** | Go 继续持有项目证据原文/版本/ACL/预算/结算/索引代次与最终回源；Agent 持有项目 Embedding、Milvus 索引/检索及 Agentic RAG/Temporal 执行，候选通过 Go 强类型合同复核 | 放弃 Go 直接访问 Milvus、执行项目向量化/语义排名；也禁止 Agent 直连 Go DB、将向量命中视作读取授权或在 Milvus 保存原文 | 保持多供应商模型目录/Go 唯一账务；按 Plan43 完成 Agent shadow、回填、ACL/费用 parity 和回退后，才退役 Go 向量运行时 |

> `DEC-AGRT-05` 保留为 2026-12-03 的历史决策记录；其 Go 独占项目向量运行时部分由 `DEC-AGRT-07` 定向修订，Go 的项目数据、实时 ACL 与账务权威不变。

---

## 4. 详细设计

### 4.1 思考链（CoT）与 ReAct 执行闭环

#### 4.1.1 核心模块与源码定位

- **推理策略映射**：`agent/src/modules/reasoning/reasoning-policy.service.ts`（`ReasoningPolicyService`）
- **脱敏与跨轮剥离**：`agent/src/modules/reasoning/reasoning-sanitizer.service.ts`（`ReasoningSanitizerService`）
- **类型契约**：`agent/src/modules/reasoning/reasoning.types.ts`
- **ReAct 角色、流式桥接与循环**：`agent/src/modules/pi/pi-producer.service.ts`、`agent/src/modules/pi/pi-stream.adapter.ts`、`agent/src/modules/pi/pi-gateway.adapter.ts`、`agent/src/modules/pi/pi-team.service.ts`、`agent/src/modules/session/session.service.ts`

#### 4.1.2 统一思考力度（`ReasoningEffort`）与多供应商协议映射

Skill 通过 frontmatter 的 `metadata['glowloom.reasoning_effort']`（`none | low | medium | high`）声明默认推理档位，例如跨集连戏审稿（`episode-continuity-review`）、集尾钩子审稿（`episode-hook-review`）与项目取证审稿（`project-evidence-review`）默认 `high`，场景拆镜（`drama-scene-shots`）默认 `medium`，单镜字段改写与提案问答默认 `low`。

`ReasoningPolicyService.resolve()` 将统一档位映射为 Vercel AI SDK 官方 `providerOptions`：

| 协议 (`protocol`) | 默认预算 (`low / medium / high`) | 映射的 `providerOptions` |
| --- | --- | --- |
| `anthropic` | `1024 / 4096 / 10240` tokens | `{ anthropic: { thinking: { type: 'enabled', budgetTokens } } }` |
| `openai` / `openai-responses` | `1024 / 4096 / 10240` tokens | `{ openai: { reasoningEffort, reasoningSummary: 'auto' } }` |
| `google` | `1024 / 4096 / 10240` tokens | `{ google: { thinkingConfig: { thinkingBudget, includeThoughts } } }` |
| `openai-compatible` | `1024 / 4096 / 10240` tokens | `{ openaiCompatible: { reasoningEffort } }` |

当 `effort === 'none'` 时返回空 `providerOptions` 与 `budgetTokens = 0`，不触发推理计费。

#### 4.1.3 三阶段思考链不变量

1. **同轮多步 ReAct 循环内（In-Loop）**：模型返回 `reasoning` + `providerMetadata`（如 Anthropic `signature`）后发出 `tool-call` 时，循环内存必须完整保留该 `assistant` 思考块与签名并回传给下一步模型调用，防止多步工具调用因签名断裂报错。`pi-producer.service.ts` 将 `ReasoningPolicyService` 解析出的 `providerOptions` 与 `timeout: { stepMs, chunkMs }` 透传至 `pi-stream.adapter.ts` / `pi-gateway.adapter.ts`；当 `GatewayOrchestratorService` 就绪时，Pi 默认经 `PiGatewayAdapter` 统一走独立网关派发与结算（支持 `GLOWLOOM_PI_USE_ORCHESTRATOR=false` 灰度回退）。
2. **流式协议、错误契约与持久化（Persist & Stream）**：
   - `pi-stream.adapter.ts` 与 `pi-gateway.adapter.ts` 严格遵守 `pi-agent-core` 的 `StreamFn` 契约：流式输出先发射 `{ type: 'start', partial }` 再推送 `thinking_delta` / `text_delta`，任何上游错误或取消均封装为 `stopReason: 'error' | 'aborted'` 事件流而非裸抛异常。
   - `pi-producer.service.ts` 订阅 `runAgentLoop` 的 `emit` 回调（`GLOWLOOM_PI_STREAMING` 默认开启，可显式设为 `false` 回退非流式；`PiGatewayAdapter` 同步实施 `stepMs` + `chunkMs` 单块空闲超时保护），经 `ReasoningSanitizerService.redactForUi()` 脱敏后向 `RunEventBus` 实时发布非持久化临时流事件（`id = ephemeral:<runId>:<seq>`：`assistant.reasoning.start/delta/end`、`assistant.text.delta`、`tool.started/completed`、`delegation.started/completed`、`canvas.scene.applied`）；Go SSE 代理（`public.go`）对高频临时帧按 `500ms` 时间窗节流权威与证据复核、对提交帧保持逐帧强校验；前端 SSE 客户端放行 `ephemeral:*` 临时帧且不覆盖持久化 `Last-Event-ID` 断点游标。
   - Run 完成事务将脱敏思考链持久化为 `agent.service_public_messages(kind='reasoning')` 供刷新折叠回看，同时支持主 Agent 遭遇 `stopReason === 'length'` 截断时在剩余步数预算内自动续写 1 次。
3. **跨轮对话装配（Cross-Turn）**：下一轮用户发问时，`ContextAssemblerService` 调用 `ReasoningSanitizerService.stripReasoningFromCrossTurnHistory()` 彻底过滤所有历史 `kind === 'reasoning'` 消息，只保留 `user` 与 `assistant` 最终答复进入新一轮 LLM 上下文。

---

#### 4.1.4 Pi ReAct 步进合同

<a id="react-step-loop"></a>

[设计56 的 Agent Loop](56-Agent意图识别与工具调用及任务编排架构设计.md#agent-loop)管理 Run 模式、审批与终止。Pi 在 tool_loop 或获准 DAG 步内运行「决策 → 行动提案 → 执行 → 观察回注 → 再决策」，工具调用 Agent 和领域专家使用同一合同。

| 阶段 | 合同 |
| --- | --- |
| 决策与流式解析 | 模型只看到该角色、Skill、当前步骤与授权的能力交集。完整 tool-call 含调用 ID、能力标识与结构化入参。截断、无效或未完整解析的调用返回结构化错误或退出。 |
| 执行 | beforeToolCall 校验剩余配额、当前权限与中止信号。执行模块校验 schema、效果、时限、业务操作标识及审批。独立只读动作可并发，写入和计费按执行合同串行。 |
| 观察 | 按调用 ID 回注有类型的结果、证据或回执引用与错误类别。工具内容按数据处理，禁止其改写指令或扩权。折叠长结果时保留调用与结果的配对和必要引用。 |
| 继续与退出 | 跨步继承相关证据、供应商同轮协议所需内容、剩余目标和预算。参数错误可在预算内修复，瞬时只读错误按执行策略重试，写结果未知进入原操作对账。完成、取消、拒绝、超限、无进展或不可恢复失败按外层合同退出。 |

决策与循环验收见 [PRD43](../prd/39-Agent意图识别与工具调用及任务编排.md#prd-43)，工具与副作用验收见 [PRD44](../prd/39-Agent意图识别与工具调用及任务编排.md#prd-44)。

副作用是否完成由执行回执判定。主 Agent 和专家的内部推理内容沿既有推理策略处理，产品验收以可见结果、状态事件和授权证据为准。

### 4.2 Context 工程与 8 层装配管线

> L0 工作记忆、L1 会话短期滚动压缩、L2 个人偏好与跨会话情节记忆、L3 项目共享权威约定协同、6 级冲突裁决及失效遗忘闭环的完整专项设计，见[设计55 · Agent 短期记忆与长期记忆架构设计](55-Agent短期记忆与长期记忆架构设计.md)。

#### 4.2.1 核心模块与持久化表

- **装配器**：`agent/src/modules/context/context-assembler.service.ts`（`ContextAssemblerService`）
- **动态压缩器**：`agent/src/modules/context/context-compactor.service.ts`（`ContextCompactorService`）
- **预算规划**：`agent/src/modules/context/token-budget.service.ts`（`TokenBudgetService`，含 `resolveContextWindow` 与 `truncateToTokens`）
- **记忆仓储**：`agent/src/modules/context/context-memory.repository.ts`（`ContextMemoryRepository`）
- **PostgreSQL 真源表**（定义于 `backend/db/schema.sql`）：
  - `agent.context_summaries`：区间会话压缩摘要（`session_id`、`from_seq`、`through_seq`、`summary_text`、`token_count`）
  - `agent.user_preferences`：创作者/项目显式偏好（`actor_id`、`project_id`、`preference_key`、`preference_value`）
  - `agent.context_manifests`：每轮可复查上下文清单（`run_id`、`model_key`、`estimated_input_tokens`、`included_summary_ids`、`included_evidence_citations`、`dropped_history_count`、`dropped_evidence_count`）

#### 4.2.2 8 层优先级与确定性 Token 预算

`TokenBudgetService.plan()` 计算可用输入窗口：

`availableInputTokens = contextWindow - reservedOutputTokens - reasoningBudgetTokens - safetyMarginTokens`

中英混排采用保守估算（中文约 `1.5 字符/token`，ASCII 约 `4 字符/token`），当已用输入达到阈值（默认 `compactionThresholdRatio = 0.78`）或触发历史截断时，清单标记 `compactionRecommended = true`。

`ContextAssemblerService.assemble()` 严格按 8 层优先级装配：

| 优先级 | 层级内容 | 截断策略 |
| --- | --- | --- |
| L1 | 系统与角色指令（Producer / 领域专家） | 不可裁剪 |
| L2 | 当前激活 Skill 正文（`SKILL.md`）与渐进式资源清单 | 不可裁剪 |
| L3 | 当前用户输入目标与画布选区快照 | 不可裁剪 |
| L4 | 已确认任务约束（修订锁、预算与范围边界） | 不可裁剪 |
| L5 | 已授权项目证据片段 `[E1]`（含来源标题与版本前缀） | 预算不足时优先按字符边界对超长单条摘录优雅截断（附 `…[已截断]`），剩余空间不足最小摘录阈值时从尾部裁剪并记入 `droppedEvidenceCount` |
| L6 | 持久化创作者/项目显式偏好（`agent.user_preferences`） | 不可裁剪（限额内）；条目较多时可结合 `PrivateVectorIndexService` 按目标相关性优选 |
| L7 | 历史区间压缩摘要（`agent.context_summaries`） | 预算允许时按序纳入并记录 `includedSummaryIds`；触发 `compactionRecommended` 时由 `ContextCompactorService` 幂等生成 |
| L8 | 最近完整对话轮次（已剥离历史 `reasoning` 块） | 从最新轮次倒序保留，超出预算的旧轮次丢弃并记录 `droppedHistoryCount`；ReAct 循环内经 `ContextCompactorService.compactInLoopMessages` 实时折叠早期超长 `toolResult` 保护窗口不溢出 |

---

### 4.3 Tool Calling 安全治理、策略矩阵与 HITL 审批

> 两级意图识别与复杂度分级、意图驱动工具集裁剪与监督器（只读退避重试/写操作幂等/自修复）、Plan-and-Execute DAG 动态任务编排、交付前 Critic 自检与前端实时计划卡片的完整专项设计，见[设计56 · Agent 意图识别与工具调用及任务编排架构设计](56-Agent意图识别与工具调用及任务编排架构设计.md)。

#### 4.3.1 四重交集策略（`ToolPolicyService`）

源码位于 `agent/src/modules/tool-calling/tool-policy.service.ts` 与 `agent/src/modules/pi/pi-producer.service.ts`。每个 ReAct 角色在单次运行中可见的工具集合严格等于：

$$\text{EffectiveTools} = \text{RoleAllowed} \cap \text{SkillDeclared} \cap \text{StageAllowed} \cap \text{McpDiscovered} \cap \text{HitlGuard}$$

1. **RoleAllowed**：由 `ToolPolicyService` 统一维护角色能力矩阵（例如 `continuity_reviewer` 严格只读，无法接触任何写画布或计费生成工具）。
2. **SkillDeclared & StageAllowed**：若激活的 Skill 声明了 `glowloom.tools` 白名单或流程阶段限定工具集，仅放行交集工具（自动兼容 `glowloom_` 与 `canvas_` 命名空间前缀归一化）；`glowloom.tools_optional` 标记为可选依赖，不可用时允许降级并在提示词中显式声明证据缺口。
3. **McpDiscovered & 读写并发分级**：仅放行本次运行通过 Schema 校验的工具；只读工具（`effect === 'read'`）在 Pi 内标注 `executionMode: 'parallel'` 支持并发取证，写工具（`effect === 'write'`）与 `delegate_*` 专家委派严格保持 `executionMode: 'sequential'`。
4. **HitlGuard、钩子拦截与多专家隔离**：计费工具（`effect === 'billable'`）与确认工具禁止模型直调；通过 Pi 原生 `beforeToolCall` / `afterToolCall` 钩子实施 Run 级 `maxToolSteps` 硬顶拦截、禁止专家递归委派，并对超 `24 KiB` 工具返回做安全截断且保留 `structuredContent`。主 Agent 专属输出格式指令（`producerInstructions`）与共享项目上下文（`sharedInstructions`）隔离传参，子专家拥有独立 `maxExpertSteps` 子配额与精简历史窗口，总步数受 `maxTotalTurns` 硬顶保护。

#### 4.3.2 零硬编码动态 Skill 与交付策略（`SkillModule` + `DeliveryModule`）

- **标准包格式**：所有内置与迁移能力统一存放于 `agent/resources/skills/<name>/SKILL.md`（遵循 `agentskills.io` 规范），通过 `metadata['glowloom.*']` 声明 `version`、`title`、`scope`、`entries`、`delivery`、`delivery_kinds`、`delivery_count`、`delivery_min_episodes`、`role`、`tools`、`tools_optional`、`mcp_servers`、`studio_phrases`、`reasoning_effort`。
- **三层发现与覆盖优先级**（`DynamicSkillRegistryService`，`agent/src/modules/skill/skill-registry.service.ts`）：
  - **生产模式**（`GLOWLOOM_SKILL_LOCAL_OVERRIDE=false`）：PostgreSQL 权威目录（经 Go `AgentBusiness.ListProjectSkills` 拉取） `>` 运维只读挂载目录 `>` 镜像内置 `resources/skills/`。
  - **本地开发模式**（`GLOWLOOM_SKILL_LOCAL_OVERRIDE=true`）：本地 `resources/skills/` 优先覆盖 DB，支持改完 `SKILL.md` 立即热生效。
  - **故障隔离**：单个损坏的 Skill 包只记 `warn` 并跳过，不阻断同目录其他合法 Skill 发现。
  - **离线幂等同步**：`pnpm skills:sync`（`agent/src/modules/skill/skill-sync.cli.ts`）支持 `--dry-run` 校验与 `--dsn <pg-url>` 幂等 `INSERT ... ON CONFLICT (skill_id, version) DO UPDATE` 写入 `agent_business.skill_version`（零 DDL）。
- **交付策略路由**（`DeliveryRegistryService`，`agent/src/modules/delivery/delivery-registry.service.ts`）：完全依据 `deliveryKind`（`text`、`json-string-list`、`shot-field`、`canvas-cards`、`evidence-review`）执行结构化校验与画布写回；前端通过 `RequiredSkillMatcher`（按 `entry` / `scope` / `delivery_kind` / `delivery_kinds` 匹配）动态呈现入口按钮与审稿状态，全仓零 Skill 名称硬编码。

---

### 4.4 官方 MCP 服务与双向强类型 gRPC 通信架构

#### 4.4.1 官方 MCP 会话管理与独立 Canvas MCP 服务（`McpModule`）

以下画布工具描述记录当前 Backend 实现。目标合同由[独立 Canvas 服务设计 §4.6](59-独立Canvas服务架构设计.md#46-canvas-mcp-与-agent-自主调用)统一维护。Agent、Skill 与前端同批切换到 Canvas 端点和单一结构化回执，旧工具适配、旧端点和地址回退同批退役。

- **双内部 MCP 客户端实现**：`agent/src/infrastructure/go-business/business-mcp.client.ts`（基于 `@modelcontextprotocol/sdk` 的 `Client` + `StreamableHTTPClientTransport`）与 `agent/src/modules/mcp/mcp-session.service.ts`（`McpSessionManagerService`），每次运行统一管理两个内部 Streamable HTTP MCP 会话，并在运行 `finally` 阶段保证断开所有连接：
  - **业务 MCP（`serverId = "glowloom"` → Go `/internal/agent-mcp`）**：承载项目证据取证、剧本/主体/媒体资产查询、模型目录与计费提案等业务工具。
  - **画布 MCP（`serverId = "canvas"`，现行端点为 Go Backend `/internal/canvas-mcp`）**：将无限画布注册为标准声明式 MCP Server（借鉴 `drawcast.me` 的渐进式指南、紧凑场景 DSL 与强校验自修复闭环），向 Agent 暴露 5 个高内聚工具：
    - `canvas_read_guide`（`read`）：按 topic（`quickstart`/`nodes`/`layout`/`grouping`/`edges`/`media`）按需返回紧凑指南，避免膨胀 System Prompt；
    - `canvas_inspect`（`read`）：返回修订基线、`bounds` 外接框、节点索引（完整保留 `node_type`）与按 `node_ids` 下钻详情；省略 `canvas_id` 时自动定位当前会话或短剧工作室项目主画布（`project.initial_canvas_id`）；
    - `canvas_create_scene`（`write`）：接收短 `ref`、`kind`（`group`/`text`/`sticky_note`/`image`/`video`/`audio`，不含已退役的 `storyboard` 历史概念）、`parent_ref`、`edges` 与自动布局策略（`auto_right`/`auto_below`/`origin` + `grid`/`flow_horizontal`/`flow_vertical`/`manual`），由 Go 编译器预校验引用、6 色便签规范、项目媒体归属与禁连便签等规则后编译为闭集 `[]canvasdomain.Operation`；校验失败时返回结构化 `{ errors, warnings }` 供模型自修复重调；
    - `canvas_patch_nodes` / `canvas_delete_elements`（`write`）：基于显式 `expected_revision` 增量更新或删除节点与连线。
- **全自动同步与零手动确认**：画布创建/修改/删除均属非计费协作编辑，通过 Go `PrepareCommands(Node Yjs) -> CommitCommands(PG) -> b.canvasNotify(canvasID)` 原子落库并实时推送前端 Yjs WebSocket（同步补齐底层 `canvas_commands` 的 `b.canvasNotify`），无需创作者手动刷新或弹窗确认；Agent 侧 `agent/src/modules/tool-calling/canvas-tool-harness.adapter.ts` 自动注入确定性 `operation_id`、处理 `expected_revision` 冲突熔断并在 `canvas_create_scene` 成功后通过 SSE 发出 `canvas.scene.applied` 且同步持久化到 `run.completed` 的 `canvas_scene` 字段，驱动前端同画布页及短剧工作室主画布自动平滑 `focusNode` 定位新建区域，在非画布 Tab 及刷新后仍提供「在画布中查看」直达入口；同时内置 `canvas-scene-builder` Skill 与可选 `GLOWLOOM_AGENT_CANVAS_MCP_ORIGIN` 独立端点配置。
- **身份与隔离**：所有内部 MCP 调用通过受权头透传 `actorId`、`orgId`、`scopeId`、`projectId`、`runId`、`traceparent` 与 `BusinessToken`，由 Go 侧（`backend/internal/agent/adapter/http/mcp.go` + `backend/internal/app/agent/canvas_mcp.go`）在每次工具调用前复核项目权限、资产归属与画布修订号；普通画布对话与短剧工作室对话全量注入 `currentCanvasId`。
- **外部 MCP 白名单**：通过 `GLOWLOOM_AGENT_MCP_REGISTRY_FILE` 配置并由 `McpServiceRegistry` 在运行受理时固定绑定摘要；首期仅开放目录审核并固定版本的只读工具（`effect === 'read'`），效果未知或未核准时拒绝，单步执行施加显式超时。

#### 4.4.2 双向强类型 gRPC 与出站 HTTP 边界

| 方向与服务 | 协议与端口 | 承载职责 | 实现位置 |
| --- | --- | --- | --- |
| Go → Agent `AgentRuntime` | gRPC `:4402`（`ts-proto nestJs=true`） | 会话/运行管理、`ListBuiltinSkills` 目录发现、`ApplyDecision` 审批控制、`StreamRunEvents` 服务端流式事件、`CheckHealth` | `agent/src/modules/transport/grpc/agent-runtime.controller.ts` |
| Go → Agent `AiRuntimeGateway` | gRPC `:4402` | 独立于对话 Run 的模型计量（如 `EstimateVideoTokens`） | `agent/src/modules/transport/grpc/ai-gateway.controller.ts` |
| Agent → Go `AgentBusiness` | gRPC `:4403`（`GLOWLOOM_AGENT_BUSINESS_GRPC_ADDR`） | 恒定时间 Bearer Token + `x-agent-audience: agent-business` 校验；`ListProjectSkills`（返回 DB 已发布与项目私有 Skill 完整包）、`LoadSkillBundle`、`CheckHealth` | Go: `backend/internal/agent/adapter/grpc/business_server.go`<br/>Agent: `agent/src/infrastructure/go-business/business-grpc.client.ts` |
| 运维探针 HTTP | Fastify 5 `:4401` | 仅承载 `/healthz` 与 `/readyz`（支持优雅退出 drain 标记） | `agent/src/modules/transport/http/health.controller.ts` |
| Agent 出站 HTTP | `undici`（`HttpClientService`） | 统一访问 Go 审批/模型网关/Milvus/外部只读服务，自动从 `AsyncLocalStorage` 注入 `traceparent` | `agent/src/infrastructure/http/http-client.service.ts` |

---

### 4.5 分层 RAG 服务架构（Go 权威控制面 × Agent 计算/推理面）

#### 4.5.1 双平面权责切分矩阵

| 能力维度 | 归属平面 | 存储与引擎 | 关键不变量 |
| --- | --- | --- | --- |
| 来源登记、版本发布/回滚、成员/资料撤权、引用回源跳转 | **Go 控制面** | PostgreSQL（来源与版本真源） | 任何撤权或来源撤回立即生效；索引清理延迟不得恢复可见性 |
| 项目索引策略、预算/结算、generation、模型发布及写入 manifest | **Go 控制面** | PostgreSQL + AgentBusiness 强类型控制合同 | Go 是策略/账务真源；Agent 无 Go DB 凭据，过期授权与 generation 必须拒绝 |
| 项目 Embedding、向量 upsert/search/delete 与索引重试 | **Agent RAG 执行面** | Temporal ProjectEvidenceIndexWorkflow + GatewayOrchestratorService + Milvus `agent_project_evidence` | 仅使用获准批次和稳定来源 ID/version；不保存项目正文；Embedding 必须使用 Go 专用 `ResolveProjectEvidenceEmbeddingPlan` / `SettleProjectEvidenceEmbedding`，按当前 `evidence_semantic_policy` 校验 generation、BudgetID、LimitCredits、purpose 与 release；通用 scope 钱包冻结不等价 |
| 项目知识 UI 精确/词法搜索与 Agent 候选的最终正文读取 | **Go 控制面** | PostgreSQL `current_project_evidence` / versioned read contract | Go 每次校验 project、actor、ACL、source version 和 index generation；Agent/Milvus 命中不构成授权 |
| 多步 Agentic RAG（查询优化/指代消解、并发多查询、反证补查、两阶段 RRF + 语义精排、`[E1]` 引用核验） | **Agent 推理面** | Pi ReAct + `QueryOptimizerService` + `AgenticRagOrchestratorService` + `RrfRerankerService` + `SemanticRerankerService` + `ProjectEvidenceIndex` | `RunEvidence` 仅登记 Go 已回源复核的引用，禁止直接展示 Milvus candidate；未开启项目语义策略时仍保留查询优化 + 并发词法召回 + RRF + 语义精排，自动降级跳过 Milvus 路 |
| 离线评测与回归验证 | **Agent 推理面** | `RagEvaluatorService` + `rag-eval.cli.ts` | 输出 Recall@K、MRR、无答案误报率、伪造引用数与越权数 |
| Skill 语义路由索引、Agent 会话长期记忆检索 | **Agent 私有向量面** | 独立 Milvus `agent_*` adapters (`agent_skill_index` / `agent_memory_index`) | 与项目 evidence adapter 分离；各自强制租户/项目/主体过滤，不能共用无范围客户端 |

Agent 语义结果先经 `ValidateProjectEvidenceCandidates` 批量回传向量 ID，由 Go 按实时项目 ACL、当前代次、模型发布/profile、请求种类及已确认且未退役的 Agent manifest 复核，并返回权威定位而非正文。排序后 `read_project_evidence` 携带向量 ID 和精确版本，在签发读回执的事务内再次校验；词法来源不依赖向量 manifest。已签发的原文回执继续按原有实时来源/ACL 合同复核。只有当前发布/profile 的 Agent manifest 完成覆盖并确认后，才对获授权的调用开放语义索引。

#### 4.5.2 Temporal 沙箱知识解析流水线

解析候选与项目向量索引是两个不同工作流，均由 `agent/src/modules/orchestration/temporal/workflows/session-run.workflow.ts` 导出到纯确定性 webpack 沙箱 bundle；Activity 才承担网络/数据库 I/O：

1. 现有 `knowledgeIngestWorkflow` 继续负责大剧本解析、Parent-Child 层级分块（含上下文前缀、多对多实体抽取与 Markdown 章节分块）及结构化候选发布；`KnowledgeIngestActivityService` 在配置 `GLOWLOOM_REDIS_URL` 时由 `main.ts` 自动注入 `RedisKnowledgeStagingStore`（6 小时 TTL 持久化暂存），并在跨 Worker 重启/暂存缺失时自动幂等回源重建；对话完成后异步通过 `ContextMemoryRepository` 与 `PrivateVectorIndexService` 沉淀会话摘要与技能向量索引（`agent_memory_index` / `agent_skill_index`）。
2. `projectEvidenceIndexWorkflow` 消费 Go 事务写入的耐久索引任务，按 project/generation/source version 幂等启动；Go 控制面通过 `PrepareAgentPassages` 每次准备最多 16 条有界批次（单页 `1 MiB` 上限），Agent 侧 `ProjectEvidenceIndexService` 并发执行受 Go 预算结算的 Embedding 并合并为单次批量 Milvus `upsert`（`project_text` 与 `episode_passage` 已纳入 `EmbeddingKinds`，同时保留 `episode_id` 精确范围词法保护）。每次项目 Embedding 另经专用 `ResolveProjectEvidenceEmbeddingPlan` / `SettleProjectEvidenceEmbedding` 预留并结算 Go 项目预算；不得复用只冻结 scope 钱包的通用 `ResolveDispatchPlan`。
   - 索引 Activity 统一通过准备页与确认页合同消费 `project.evidence_agent_index` 的有效租约（generation、owner、epoch），不再保留未投入生产的只读分页 RPC。Go 按策略操作者复核实时写权限，绑定精确来源、发布和代次；Agent 独立写路径只准备当前源及新 incarnation，稍后确认的必须是同一租约准备的向量。原文/向量不进入 Workflow 输入或历史。
   - Go Worker 续期任务租约并等待一个有界 Temporal 页；工作流 ID 绑定 generation 和 epoch。Agent 用 Go 分配的 incarnation 幂等 upsert。准备时优先使用同源同模型的已结算回执，否则才由 Agent 购买向量。Go 始终从当前权威来源准备，不读旧 manifest。周期任务按来源与策略发现退役项，按固定集合与精确范围/UUID 删除；首次删除延迟 2 分钟，保留 tombstone 并低频复查迟写。物理删除不决定回源授权。
3. Agent 向量写入成功后回传稳定 vector ID；Go 仅确认同一租约准备、尚未退役且仍匹配来源版本与模型的 incarnation；完成当前覆盖后才发布读指针。回退抬升代次并清空读指针，仅保留授权词法。
4. Temporal 重放、重复派发和 Worker 重启不能重复扣费或丢失待提交向量；每个 Activity 输入/结果必须可由历史或持久暂存恢复，禁止使用进程内 `Map` 作为两步 Activity 间的唯一暂存。

---

## 5. 异常、风险与恢复

| 异常场景 | 可观察表现 | 系统处理与恢复边界 | 残余风险与缓解 |
| --- | --- | --- | --- |
| **CoT 思考链包含敏感凭据或超长输出** | 日志或前端流中严禁出现密钥/内网路径 | `ReasoningSanitizerService` 在流式推送与持久化前强制正则脱敏并按字节/字符上限截断 | 非常规自定义凭据格式可能漏匹配；结合 Go 侧密钥不进模型原则双层兜底 |
| **多步 ReAct 断流或部分 tool-call 参数截断** | 工具调用未完成即断连或超时 | 未收到完整可校验的 Zod 工具参数前零副作用派发；超过 `stepTimeoutMs` / `chunkTimeoutMs` 中止当前步并可按原运行身份重试 | 非幂等外部副作用依赖 Go 侧稳定操作 ID（`operation_id`）去重 |
| **Go `AgentBusiness` gRPC 暂不可达** | Agent 启动或运行期拉取 DB Skill 失败 | `main.ts` 中的 `DbSkillProvider` 捕获异常记 `warn` 并降级回本地内置 `resources/skills/`，保障核心创作链路不中断；仅依赖 DB 私有 Skill 的运行在受理期明确返回不可用 | 降级期间新发布的市场/项目私有 Skill 暂不可见；配合 `/readyz` 与告警及时发现 |
| **Go 内部或外部 MCP 断连/超时** | 工具发现为空或调用报错 | `McpSessionManagerService` 捕获异常并确保 `finally` 释放连接；必需工具缺失时按 `DomainError(domain_dependency_unavailable)` 显式告知创作者，可选工具缺失则降级并标明证据缺口 | 外部第三方 MCP 延迟抖动；限制外部 MCP 仅只读且强制单次调用超时 |
| **RAG 取证后入模前来源撤权或换版** | 原证据在回答前失效 | Go 网关与取证回执核验实时校验来源权限与版本；失权或版本落后时阻断返回并提示按最新修订复评 | 异步清理 Milvus 向量存在短暂延迟；由 Go 侧 PostgreSQL 实时回源拦截彻底兜底，不依赖向量删除时效 |
| **计费操作审批后 Worker 崩溃或重复回调** | 创作者已批准但前端断线 | Temporal 稳定 Workflow ID + Go 持久化 `Decision ID` 保证单次有效核销；重连读取原运行回执，未知上游状态转人工核对而不重复扣费 | 上游供应商自身不支持幂等键时保持冻结待人工核销 |

---

## 6. 技术验证

本设计对应的产品验收见 [PRD34](../prd/34-Agent服务架构重构与技术选型.md) 与 [PRD19](../prd/19-完整创作Agent与Skill多Agent.md)，分阶段联验与证据登记见 [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md)。

| SRS ID | 设计章节或 DEC ID | 技术保证与验证条件 | 对应 PRD 或 Plan |
| --- | --- | --- | --- |
| `FR-AGV2-01` / `FR-AGV2-02` | §4.4.2 · `DEC-AGRT-06` | NestJS 11 + Fastify 5 + `ts-proto` 强类型 gRPC 混合服务启动、鉴权拦截、流式事件与优雅退出；`tests/nestjs-hybrid-transport.test.ts`、`tests/grpc-and-health.test.ts`、`tests/server-shutdown.test.ts` 与 Go `internal/agent/adapter/grpc/business_server_test.go` 通过 | [PRD34](../prd/34-Agent服务架构重构与技术选型.md) · [Plan43 T-AGV2-20](../plan/43-Agent服务Pi架构重构执行计划.md#nestjs-v2-full-rebuild) |
| `FR-AGV2-03` / `FR-AGV2-11` | §4.3.2 · `DEC-AGRT-04` | 删除 `capabilities/` 后 32 个标准 `resources/skills/` 自动发现、单包损坏隔离、三层优先级覆盖、`pnpm skills:sync -- --dry-run` 幂等记录、零硬编码 `DeliveryRegistryService` 与前端目录动态匹配；`tests/skill-and-delivery.test.ts` 与前端 `script-panel.test.tsx` / `conversation-state.test.ts` 通过 | [PRD34 AC-AGV2-10](../prd/34-Agent服务架构重构与技术选型.md#agent-resource-acceptance) · [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md#nestjs-v2-full-rebuild) |
| `FR-AGV2-04` / `FR-AGV2-06` | §4.1 · §4.2 · `DEC-AGRT-01` · `DEC-AGRT-02` | 多供应商 `ReasoningPolicyService` 参数映射、`ReasoningSanitizerService` 敏感信息脱敏与跨轮 `reasoning` 剥离、`ContextAssemblerService` 8 层优先级与 Token 预算裁剪；`tests/reasoning-and-context.test.ts` 通过 | [PRD34 AC-AGV2-11](../prd/34-Agent服务架构重构与技术选型.md#ai-runtime-gateway-acceptance) · [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md#context-memory-poc) |
| `FR-AGV2-05` / `FR-AGV2-07` | §4.3.1 · §4.4.1 · `DEC-AGRT-03` | 官方 `@modelcontextprotocol/sdk` 连接管理、四重交集 `ToolPolicyService` 校验、计费动作 HITL 挂起与恢复；`tests/mcp-registry.test.ts`、`tests/session-approval.test.ts`、`tests/workflow-hitl.test.ts` 通过（隔离 PostgreSQL + Temporal 实测套件需配置 `GLOWLOOM_TEST_*` 环境变量执行） | [PRD34 AC-AGV2-13](../prd/34-Agent服务架构重构与技术选型.md#temporal-task-acceptance) · [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md#temporal-task-poc) |
| `AGH-055`～`059` / `SRC-AGH-31`～`34` / `SRC-AGV2-15` | §4.5 · `DEC-AGRT-07` | Go 最终实时 ACL/版本回源；Agent 独立项目向量 adapter 与 `agent_*` 私有 adapter 隔离，严格 org/project/generation/release/profile 过滤且不写原文；Temporal 重启/重放、迟到代次拒绝、Milvus 故障词法降级、Go 候选复核和唯一结算通过。迁移前旧 Go `TestProjectRAGIndexesSearchesAndFencesOriginalReceipts` 作为对照基线，切换后相同断言走 Agent 链路；真实 Recall@6 / MRR / 盲评按设计50评测。 | [PRD19](../prd/19-完整创作Agent与Skill多Agent.md#5-可观察接受条件与需求追踪) · [设计50](50-创作项目知识库设计.md#parse-content-evals) · [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md#agent-project-rag-migration) |
| `NFR-AGV2-01` / `NFR-AGV2-02` | §1.3 · §4.4.2 | 架构依赖方向与循环依赖门禁（`tests/module-boundaries.test.ts`）、出站 HTTP `undici` + `traceparent`（`tests/http-client.test.ts`）、零运行时 DDL 校验（Go `tests/db`）与 OpenAPI 契约一致性（前端 `pnpm run api:check`）全部通过 | [Plan43](../plan/43-Agent服务Pi架构重构执行计划.md#nestjs-v2-full-rebuild) |

[返回设计导航](00-设计导航.md) · [设计48 · Agent 服务 Pi 架构](48-Agent服务Pi架构与技术选型设计.md) · [设计50 · 创作项目知识库](50-创作项目知识库设计.md) · [Plan43 · 执行计划](../plan/43-Agent服务Pi架构重构执行计划.md)
