# Agent 自治知识库写入质量、HITL 统一内核与动态 Evals 后台治理架构设计

> **状态**：2026-12-08 · 架构设计正式稿（已纳入实施库，配套 [Plan47](../plan/47-Agent自治知识库、HITL与动态Evals后台治理实施计划.md) 分阶段落地）。
> **关联文档**：[需求40 · Agent 自治知识库写入质量、HITL 中断恢复与动态 Evals 治理需求](../requirement/40-Agent自治知识库写入质量、HITL中断恢复与动态Evals治理需求.md) · [PRD41 · Agent 自治知识库、HITL 交互与动态 Evals 后台治理](../prd/41-Agent自治知识库、HITL交互与动态Evals后台治理.md#agent-gov-ac) · [Plan47 · 实施计划](../plan/47-Agent自治知识库、HITL与动态Evals后台治理实施计划.md) · [设计50 · 创作项目知识库设计](50-创作项目知识库设计.md) · [设计54 · Agent 服务 AI 运行时网关与 Prisma 数据层设计](54-Agent服务AI运行时网关与Prisma数据层设计.md) · [设计55 · Agent 短期记忆与长期记忆架构设计](55-Agent短期记忆与长期记忆架构设计.md) · [设计56 · Agent 意图识别与工具调用及任务编排架构设计](56-Agent意图识别与工具调用及任务编排架构设计.md) · [设计57 · Agent 模式视频媒体生产闭环与 Skill 运行时治理架构设计](57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md)

本设计承接[需求40](../requirement/40-Agent自治知识库写入质量、HITL中断恢复与动态Evals治理需求.md)的全部规格（`FR-AGOV-01`～`09`、`NFR-AGOV-01`～`05`、`DR-AGOV-01`、`IR-AGOV-01`～`02`），确立 **“Agent 服务完整自治、业务服务极薄解耦”** 的长期演进蓝图，聚焦落地四大支柱：**高质量知识写入自治（无 PDF/OCR）**、**统一 HITL 中断与断点续跑内核**、**零硬编码动态 Evals 引擎** 与 **管理后台统一治理中心**。

---

## 1. 架构目标、解耦边界与核心约束

### 1.1 系统解耦全景图

```mermaid
flowchart TB
  subgraph UI["前端层 (Next.js)"]
    CreatorUI["创作者工作台\n通用 InterruptCard + HITL 档位"]
    AdminUI["管理后台 /admin/agent-governance\n知识库质检 | 记忆 | 动态 Evals | HITL 看板"]
  end

  subgraph GoPlane["Go 业务控制面（极薄权威边界）"]
    Auth["身份与 platform_admin 鉴权\n/api/admin/agent-governance/* 透传代理"]
    Money["资金账本与 AI 网关\n报价冻结 / 原子结算 / 对账"]
    BizMCP["标准业务 MCP / gRPC\n不可变原文读取 / 权限校验 / 资产与画布读写"]
  end

  subgraph AgentPlane["Agent 自治服务（NestJS + Pi + Temporal + 自有 Prisma DB + Milvus）"]
    HITL["HitlModule\nHitlPolicyEngine + Interrupt/Checkpoint + Temporal Signal"]
    KQ["KnowledgeQualityModule\n清洗门禁 + 结构切分 + Contextual Header + 质检台账"]
    Evals["EvalModule（零 JSON 硬编码）\n动态数据集/套件/阈值 + 插件 Grader + Judge + 坏例沉淀"]
    Orch["Orchestration & RAG & Memory\nL1 意图 + L2 工具监督 + L3 DAG + L0–L3 记忆"]
    GovAPI["Internal Governance API\n面向管理后台与 CI 的统一治理接口"]
  end

  CreatorUI --> Auth
  AdminUI --> Auth
  Auth --> GovAPI
  Orch --> HITL
  Orch --> KQ
  Orch --> BizMCP
  Orch --> Money
  Evals --> Orch
  Evals --> KQ
  Evals --> HITL
  Evals --> Money
  GovAPI --> KQ
  GovAPI --> HITL
  GovAPI --> Evals
```

### 1.2 严格职责边界表

| 关注点 | Agent 服务（独立自治） | Go 业务控制面（极薄边界） |
| --- | --- | --- |
| 知识库清洗、结构切分、Contextual Header、质检台账 | **唯一负责**（`KnowledgeQualityModule` + `knowledge_ingestion_audits`） | 仅负责原始文件安全探针（TXT/MD/非宏 DOCX）、不可变原文读取、权限复核与代际激活开关 |
| HITL 中断判断、Checkpoint 快照、挂起唤醒、改参续跑 | **唯一负责**（`HitlModule` + `agent_interrupts` + `hitl_policies` + Temporal） | 仅负责工具元数据声明（`effect` / `reversible`）与计费确认的资金原子结算 |
| 动态 Evals 数据集、用例、Rubric、阈值、运行与打分 | **唯一负责**（`EvalModule` + 5 张 Prisma 表 + Langfuse 同步） | 仅负责提供统一 AI 模型网关计量调用与 `platform_admin` 鉴权代理 |
| 管理后台治理视图 | 提供完整查询与操作 API（聚合 Go 只读证据策略状态） | 提供 `/api/admin/agent-governance/*` 鉴权透传，不复制智能体表结构 |

### 1.3 不可违背的架构红线

1. **零 PDF/OCR 依赖**：严格限定知识输入为 `TXT / Markdown / 非宏 DOCX / 剧本 / 画布文本`，不引入 OCR 或重型视觉文档解析组件。
2. **Evals 零硬编码原则（`NFR-AGOV-02`）**：严禁使用仓库静态 JSON 文件充当正式评测数据集，严禁在代码中硬编码评测用例、Judge Prompt 评分细则或业务通过门槛；一切由 Agent 数据库动态驱动。
3. **资金与权限硬护栏（`NFR-AGOV-03`）**：任何 HITL 策略档位（含 `autonomous`）均不可绕过 Tier 2 计费确认与不可逆删除保护；Go 保持唯一扣费与权限裁决权威。
4. **Agent 模块边界纯净**：新增模块严格遵循 `agent/tests/module-boundaries.test.ts`（kebab-case 角色后缀、无循环依赖、Temporal Workflow 文件零非确定性副作用）。

---

## 2. 核心业务流程

<a id="knowledge-quality"></a>

### 2.1 知识库高质量入库与后台可观测闭环

```mermaid
sequenceDiagram
  autonumber
  participant Go as Go 原文与权限控制面
  participant KQ as Agent KnowledgeQualityModule
  participant GW as Go 统一 Embedding 网关
  participant Milvus as Milvus 向量索引
  participant DB as Agent Prisma (knowledge_ingestion_audits)
  participant Admin as 管理后台 /admin/agent-governance

  Go->>KQ: 派发租约分页 PrepareProjectEvidenceIndexPage(原文 + 元数据 + generation)
  KQ->>KQ: Step 1 清洗与质量门禁（去 BOM/控制字符、乱码率拦截、内容指纹去重）
  alt 命中硬错误（空文本 / 乱码超阈）
    KQ->>DB: 写入 audit(status="rejected", error_code, warnings)
    KQ-->>Go: 返回明确拒绝状态，不消耗 Embedding 预算
  else 通过门禁
    KQ->>KQ: Step 2 结构感知切分（标题/场次/对白/段落边界，保精确字符偏移）
    KQ->>KQ: Step 3 组装向量输入 Contextual Header([文档>章节 | 角色/实体] + 正文)
    KQ->>KQ: Step 4 按 content_hash 区分“跨版本复用向量”与“需新算向量”
    KQ->>GW: 仅对新增/变更分片调用计费 Embedding
    KQ->>Milvus: 写入定位符 + 隔离过滤字段 + 向量（绝不写原文）
    KQ->>Go: CommitProjectEvidenceIndexPage 确认回执
    KQ->>DB: 写入完整质检台账（块数、P50/P95、碎片率、重复率、头覆盖率、复用率、告警列表）
  end
  Admin->>DB: 管理员查看项目知识库质量面板、分片上下文头预览与异常明细
```

<a id="hitl-kernel"></a>

### 2.2 统一 HITL 中断、改参续跑与打回重规划流程

```mermaid
sequenceDiagram
  autonumber
  actor User as 创作者 / 自用用户
  participant FE as 前端通用 InterruptCard
  participant Agent as Agent Session + HitlModule
  participant Temporal as Temporal InterruptibleWorkflow
  participant Go as Go 业务与资金控制面

  User->>FE: 发起复合任务（如“核查第1集道具连戏，再给第3镜生5秒视频并上画布”）
  Agent->>Agent: L3 DAG Step 1（取证）完成，写入 stepOutputs
  Agent->>Agent: Step 2 命中 HitlPolicyEngine -> 生成 action_approval / plan_review 中断
  Agent->>Agent: 持久化 Checkpoint(plan, stepOutputs, interrupt) 到 agent_interrupts
  Agent-->>FE: SSE run.interrupted(interrupt_id, kind, schema, allowed_actions, payload)
  Agent->>Temporal: 零算力挂起等待 humanResponseSignal(interrupt_id, decision_id)

  alt 动作 A：approve（批准）
    User->>FE: 点击「批准继续」
    FE->>Agent: POST /interrupts/:iid/respond(approve, decision_id)
    Agent->>Temporal: Signal 唤醒
    Temporal->>Go: 若为计费动作则执行 operation_confirm + 对账
    Go-->>Temporal: 返回 confirmation(operation_id / 产物回执)
    Temporal->>Agent: 恢复 Checkpoint，带着回执继续执行 DAG Step 3（上画布）
  else 动作 B：edit（改参数/改计划后继续）
    User->>FE: 在卡片内修改模型/时长或增删步骤并提交
    FE->>Agent: POST /interrupts/:iid/respond(edit, data)
    Agent->>Agent: Zod 校验修订参数（若影响计费则刷新冻结报价）
    Agent->>Temporal: 唤醒并按修订参数原地续跑
  else 动作 C：reject_with_feedback（带反馈重规划）
    User->>FE: 输入“太贵了，换 fast 模型只做前 2 镜”
    FE->>Agent: POST /interrupts/:iid/respond(reject_with_feedback, feedback)
    Agent->>Temporal: 将反馈注入为工具结果/上下文，不结束 Run，原地触发局部重规划
  end
  Agent-->>FE: SSE run.resumed -> 后续步骤实时推进直至 run.completed
```

<a id="dynamic-evals"></a>

### 2.3 零硬编码动态 Evals 闭环与坏例回流

```mermaid
flowchart LR
  ProdRun["真实线上 Run 结束"] --> AutoScore["确定性信号自动记分\n(编造引用/工具错误/重规划/HITL/耗时)"]
  AutoScore --> Langfuse["Langfuse Trace Score\n+ Agent 观测记录"]
  ProdRun -->|"管理员后台一键「沉淀坏例」\n(脱敏抽取上下文与期望)"| Cases[("Agent Prisma\neval_datasets / eval_cases")]
  AdminEdit["管理员在 /admin/agent-governance\n在线编辑用例、Rubric 与通过阈值"] --> Suites[("Agent Prisma\neval_suites")]
  AdminEdit --> Cases
  Cases --> Runner["EvalRunnerService\n(后台手动 / CI API 触发)"]
  Suites --> Runner
  Runner --> Det["确定性 Grader 插件\n切分/路由/工具/HITL/检索/引用"]
  Runner --> Judge["LLM-as-a-Judge 插件\n动态加载 DB Rubric 与裁判模型"]
  Det --> Results[("eval_runs / eval_results")]
  Judge --> Results
  Results --> Diff["基线对比 Diff & 阻断门禁\n+ Langfuse Dataset Run 同步"]
```

---

## 3. Agent 自有数据模型设计（Prisma Schema）

全部新增表归属 Agent 服务独立 Prisma Schema（`agent/prisma/schema.prisma`），**零修改 Go 业务库 DDL**。

### 3.1 知识库入库质检台账（1 张表）

- **`knowledge_ingestion_audits`**（映射到 `KnowledgeIngestionAudit`）
  - 标识字段：`id (UUID)`, `orgId`, `projectId`, `sourceId`, `sourceKind`（`script | text_document | canvas_note`）, `sourceTitle`, `sourceVersion`, `generation`, `indexMode`（`lexical | semantic`）
  - 状态字段：`status`（`passed | warned | rejected | failed`）, `failureCode?`, `parserVersion`
  - 质量指标字段：`chunkCount`, `totalChars`, `charLenP50`, `charLenP95`, `orphanChunkCount`, `orphanChunkRatio`, `duplicateChunkCount`, `duplicateRatio`, `headingCoverage`, `entityCount`, `reusedVectorCount`, `reusedVectorRatio`, `durationMs`
  - 详细诊断 JSONB：`warningsJson`（告警类型、涉及分片序号、说明）, `sampleChunksJson`（前若干或告警分片的脱敏结构头 + 偏移 + 预览，供后台排查）, `createdAt`
  - 索引：`(projectId, createdAt DESC)`、`(sourceId, sourceVersion)`、`(status, createdAt DESC)`

### 3.2 统一 HITL 中断与策略表（2 张表）

- **`agent_interrupts`**（映射到 `AgentInterrupt`）
  - 标识字段：`id (UUID)`, `runId`, `sessionId`, `orgId`, `projectId`, `actorId`, `stepId?`, `toolCallId?`
  - 中断定义：`kind`（`clarification | plan_review | action_approval | checkpoint_handoff`）, `status`（`pending | resolved | expired | cancelled`）, `title`, `summary`, `schemaJson`（前端表单/选项结构描述）, `payloadJson`（报价/计划/影响预览）, `allowedActions`（`string[]`）, `checkpointJson`（DAG plan + stepOutputs + 恢复锚点）
  - 决策闭环：`decisionId?`（幂等唯一键）, `resolutionAction?`（`approve | edit | provide_input | reject_with_feedback | cancel`）, `resolutionPayloadJson?`, `resolvedBy?`, `resolvedAt?`, `expiresAt`, `createdAt`, `updatedAt`
  - 索引：`(runId, status)`、`(projectId, createdAt DESC)`、`(status, expiresAt)`、唯一约束 `(runId, decisionId)`（非空）
- **`hitl_policies`**（映射到 `HitlPolicy`）
  - 范围字段：`id (UUID)`, `scopeType`（`global | project | session`）, `scopeId`（全局为 `'default'`，项目/会话为对应 UUID）
  - 策略字段：`mode`（`strict | balanced | autonomous`）, `requirePlanReviewMinSteps`（如 `3`）, `autoApproveToolNames`（Tier 1 例外白名单，严禁包含 Tier 2）, `forceInterruptToolNames`（自定义强制确认工具）, `interruptTimeoutSec`（默认 `1800`）, `updatedBy`, `updatedAt`
  - 唯一约束：`(scopeType, scopeId)`

### 3.3 动态 Evals 体系表（5 张表，零静态 JSON）

- **`eval_datasets`**（映射到 `EvalDataset`）：`id`, `slug`（唯一）, `name`, `description`, `domain`（`ingestion | routing | retrieval | hitl | e2e`）, `active`, `version`, `createdBy`, `createdAt`, `updatedAt`
- **`eval_cases`**（映射到 `EvalCase`）：`id`, `datasetId`, `title`, `tags`（`string[]`）, `sourceType`（`manual | captured_from_run`）, `sourceRunId?`, `inputJson`（目标、文档片段/引用、会话上下文、HITL 模式等）, `expectationsJson`（结构化预期：期望域、禁调工具、期望证据定位、期望中断类型等）, `rubricJson`（LLM Judge 评分要点与权重，完全动态存储）, `active`, `version`, `createdAt`, `updatedAt`
- **`eval_suites`**（映射到 `EvalSuite`）：`id`, `slug`（唯一）, `name`, `description`, `datasetId`, `gradersJson`（启用的 Grader ID、参数与权重）, `thresholdsJson`（各指标最低通过线，如 `{"recall_at_k": 0.85, "fabricated_citations": 0}`，完全动态）, `judgeConfigJson`（裁判模型 Key、温度、最大预算）, `baselineRunId?`, `active`, `createdAt`, `updatedAt`
- **`eval_runs`**（映射到 `EvalRun`）：`id`, `suiteId`, `triggerSource`（`admin_manual | ci_api | scheduled`）, `triggeredBy`, `status`（`queued | running | passed | failed | error`）, `targetSnapshotJson`（模型、Prompt 摘要、Skill 版本摘要、切分器版本）, `baselineRunId?`, `summaryMetricsJson`（汇总分、通过率、耗时、总 Token）, `gateResultJson`（逐项阈值判定与失败项）, `langfuseRunName?`, `startedAt`, `finishedAt`, `createdAt`
- **`eval_results`**（映射到 `EvalResult`）：`id`, `evalRunId`, `caseId`, `caseVersion`, `passed`, `overallScore`, `graderScoresJson`（各 Grader 得分、确定性校验明细与 Judge 理由）, `actualOutputJson`（实际回复、工具轨迹、中断记录、召回引用）, `latencyMs`, `totalTokens`, `traceId?`, `createdAt`

---

## 4. 关键模块详细设计

### 4.1 `KnowledgeQualityModule`（`agent/src/modules/rag/`）

- **`TextCleanerGateService`**：
  - 规范化：去除 UTF-8 BOM、非法不可见控制符（保留 `\n\t`）、统一 `\r\n → \n`，同时生成 `offsetMap` 保证每个分片的 `startOffset / endOffset` 严格映射回原始字符位置；
  - 门禁规则：乱码替换符（`\uFFFD`）占比 > 2% 或有效可读字符 < 10 触发 `rejected`；单文档去重后重复块占比 > 35% 或短于 80 字符的孤儿块占比 > 25% 触发 `warned`。
- **`StructureAwareChunkerService`**（基于现有 `ScriptChunkerService` 升级为通用文档与剧本统一引擎）：
  - 支持 `markdown` / `script` / `plain_text` 三种结构模式自动探测；
  - 维护层级标题栈（`# H1 > ## H2 > 第X集 第Y场`）与当前段落实体列表；
  - 输出双视图：`rawBody`（纯净原文，用于回源与词法索引）与 `embeddingText`（`[标题路径 | 角色/实体] + rawBody`，用于向量化）；
  - 同步计算 `contentHash = sha256(normalize(rawBody))`，配合 `ProjectEvidenceIndexService` 实现跨版本分片向量复用。
- **`KnowledgeAuditRepository`**：读写 `knowledge_ingestion_audits`，向后台治理接口提供按项目聚合健康度、历史批次列表与单文档分片质检抽样。
- **单轨收敛**：移除或归档未接通 Go 后端的 `BusinessKnowledgeCommitBridge` 中 `knowledge_candidate_commit` 死路径，所有知识入库统一经 `ProjectEvidenceIndexService` + `KnowledgeQualityModule` 闭环。

### 4.2 `HitlModule`（`agent/src/modules/hitl/`）

- **`HitlPolicyEngineService`**：
  - 按 `session > project > global` 三级优先级从 `hitl_policies` 表解析生效策略（带 30 秒内存缓存与写失效）；
  - 提供纯函数判定 `evaluateGate({ toolName, effect, reversible, planStepCount, missingSlots, policy })` -> `'allow' | 'interrupt(kind)'`；
  - 强约束：任何配置若尝试把 `billable` 或 `operation_confirm` / 不可逆删除加入 `autoApproveToolNames`，保存与运行时双层直接拒绝。
- **`HitlCheckpointService`**：
  - 负责创建 `agent_interrupts` 记录、序列化当前 `TaskPlanSnapshot` + `stepOutputs` + `messagesCursor` + `evidenceRefs`；
  - 处理 `respondInterrupt(runId, interruptId, dto)`：幂等校验 `decisionId`、状态机校验（仅 `pending` 可响应，已超时返回 `interrupt_expired`）、按 `action` 写回决策并向 Temporal 发送 `humanResponseSignal`。
- **Temporal `interruptibleRunWorkflow`**：
  - 向后兼容既有 `creativeApprovalWorkflow`（保障历史运行态平滑回放）；
  - 新运行态统一由 `interruptibleRunWorkflow` 驱动：执行步骤 → 若返回 `InterruptedSignal` 则 `condition()` 挂起（带 `expiresAt` 定时闹钟）→ 收到 `humanResponseSignal` 后按 `approve / edit / provide_input / reject_with_feedback / cancel` 恢复执行循环，直到全部 DAG 步骤完成或终止。
- **前端通用 `<InterruptCard />`**（`frontend/src/components/conversations/interrupt-card.tsx`）：
  - 消费 `run.interrupted` / `run.resumed` SSE 事件；
  - 按 `kind` 渲染 4 种轻量面板（选项/表单、可勾选重排计划清单、报价/Diff 确认卡、阶段审阅反馈框），全部使用项目语义 Token，状态纯内存管理，零 `localStorage/sessionStorage` 业务持久化。

**重放与通知** 同一中断的竞争提交以条件更新胜者为准。重复请求在首次读取和竞争失败重读时均核验动作、显式载荷与提交人。恢复指令只从已保存的决定生成。进程内先注册等待者再回读，避免决定先到导致永久等待。跨进程通知仍需单独验证 Temporal 信号与原决定一致。

### 4.3 `EvalModule`（`agent/src/modules/evals/`）

- **`GraderRegistryService`**（纯算法插件，零数据/阈值硬编码）：
  - 内置注册 7 类标准 Grader：
    1. `ingestion.chunk_quality`（偏移一致性、碎片率、重复率、结构头覆盖率）
    2. `routing.intent_accuracy`（主域、复杂度、澄清判定命中率）
    3. `tooling.policy_compliance`（禁调工具零泄露、纯文本技能零项目工具、必调工具命中）
    4. `hitl.gate_compliance`（Tier 2 必拦、Tier 0 零误拦、改参/打回恢复正确性）
    5. `retrieval.recall_mrr`（真实调用切分 + 检索 + RRF + Self-RAG 的 Recall@K / MRR / 无答案拒答）
    6. `citation.fabrication_guard`（`CitationVerifier` 核验编造 `[E*]` 数为 0）
    7. `llm.rubric_judge`（动态读取 `eval_cases.rubricJson` 与 `eval_suites.judgeConfigJson`，经 Go 统一网关输出结构化 JSON 评分与理由）
- **`EvalRunnerService`**：
  - 从 `eval_suites` 与 `eval_cases` 动态加载评测配置与用例，受并发度（默认 3）与单次最大 Token 预算硬限制；
  - 执行后计算各项汇总指标，与 `eval_suites.thresholdsJson` 逐项比对生成 `gateResult`（`passed / failed`），若配置了 `baselineRunId` 则自动产出逐用例升/降级 Diff；
  - 若启用 Langfuse，自动同步创建 Dataset Run 与 Trace Scores。
- **`EvalCaptureService`**：
  - 线上每次 Run 结束，异步写入零成本确定性信号 Score（`LangfuseService.recordScore` + `context_manifests` 质量摘要）；
  - 提供 `captureFromRun(runId, { datasetId, title, expectations?, rubric? })`：自动从 `service_runs` / `context_manifests` / `agent_interrupts` 拉取脱敏快照写入 `eval_cases`，实现“发现坏例 → 一键变成动态回归用例”。
- **动态 CLI 入口**：`pnpm eval:run --suite <slug>` 仅通过 Agent API/DB 读取动态套件并执行，依据库内阈值返回退出码 `0 / 1`，仓库不再依赖任何静态 JSON 评测文件。

<a id="admin-governance"></a>

### 4.4 管理后台治理中心（`/admin/agent-governance`）

- **路由与鉴权**：
  - 在 `frontend/src/components/layout/routes.ts` 与 [admin-destinations.ts](file:///Users/stephenqiu/Desktop/Repository/Glowloom/glowloom-server/frontend/src/components/governance/admin-destinations.ts#L25-L33) 新增导航项 `platform/agent-governance`（「Agent 治理」），复用 `AdminLayout`；
  - Go 侧新增薄代理组 `/api/admin/agent-governance/*`（强制 `RequirePlatformAdmin` 中间件），鉴权后透传至 Agent 内部治理控制器 `AdminGovernanceController`；
  - 前端 API 契约走 OpenAPI 定义生成，严禁手写 `fetch`。
- **四个 Tab 视图职责**：
  1. **知识库与入库质量**：项目知识库汇总表（源数、索引模式、当前 `generation`、最新质检状态、碎片率/重复率/复用率）→ 点击行打开详情抽屉查看入库历史、告警列表、分片原文 + Contextual Header 预览，并支持「触发重建」「回滚纯词法」。
  2. **记忆与上下文健康**：项目/会话维度展示 L1 摘要数、L2 偏好数、L2-B 跨会话向量数、知识换版失效清理进度与异常统计（脱敏审计视图）。
  3. **动态 Evals 中心**：数据集/用例管理（在线增删改、一键从近期异常 Run 导入坏例）、套件与阈值配置、发起评测 Run、历史趋势折线与基线对比 Diff 明细抽屉（含 Judge 理由与 Trace 链接）。
  4. **HITL 中断与策略**：实时挂起中断列表与历史台账（四类分布、采纳率、改参率、打回率、平均等待时长），以及全局/项目默认 `HitlPolicy` 在线编辑表单。

---

## 5. 演进与兼容性说明

1. **零停机平滑迁移**：8 张新表全部位于 Agent 独立 Prisma DB，不阻塞 Go 业务库；既有 `creativeApprovalWorkflow` 保持代码与路由兼容，确保在途审批 Run 平滑完成。
2. **回滚策略**：
   - `HitlPolicyEngine` 可通过全局配置切换回“仅资金审批拦截”兼容模式；
   - `KnowledgeQualityModule` 结构化切分支持版本标记 `parserVersion`，出现异常可通过现有 `evidenceoperator rollback` 一键回滚至纯词法；
   - `EvalModule` 完全独立于在线创作主链路，出现故障零影响用户创作。

---

[设计导航](00-设计导航.md) · [需求40](../requirement/40-Agent自治知识库写入质量、HITL中断恢复与动态Evals治理需求.md) · [PRD41](../prd/41-Agent自治知识库、HITL交互与动态Evals后台治理.md) · [Plan47](../plan/47-Agent自治知识库、HITL与动态Evals后台治理实施计划.md)
