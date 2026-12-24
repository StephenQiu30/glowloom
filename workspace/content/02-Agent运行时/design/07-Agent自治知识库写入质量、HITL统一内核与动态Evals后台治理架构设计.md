---
owner: agent
status: accepted
---

# Agent 解析质量、HITL 与动态 Evals 治理设计

> **状态**：2026-12-08 · 架构设计正式稿（已纳入实施库，配套 [Plan47](../plan/02-Agent自治知识库、HITL与动态Evals后台治理实施计划.md) 分阶段落地）。
> **关联文档**：[需求40 · Agent 解析质量、HITL 中断恢复与动态 Evals 治理需求](../requirement/07-Agent自治知识库写入质量、HITL中断恢复与动态Evals治理需求.md) · [PRD41 · Agent 解析质量、HITL 交互与动态 Evals 后台治理](../prd/06-Agent自治知识库、HITL交互与动态Evals后台治理.md#agent-gov-ac) · [Plan47 · 实施计划](../plan/02-Agent自治知识库、HITL与动态Evals后台治理实施计划.md) · [设计50 · 创作项目知识库设计](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md) · [设计54 · Agent 服务 AI 运行时网关与 Prisma 数据层设计](02-AI运行时网关与Prisma数据层设计.md) · [设计55 · Agent 短期记忆与长期记忆架构设计](04-Agent短期记忆与长期记忆架构设计.md) · [设计56 · Agent 意图识别与工具调用及任务编排架构设计](05-Agent意图识别与工具调用及任务编排架构设计.md) · [设计57 · Agent 模式视频媒体生产闭环与 Skill 运行时治理架构设计](06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md)

本设计承接需求40。项目事实与核对记录归 Go，Agent 维护中断、记忆与评测。管理入口按权限汇总各方结果。

**2026-12-19 边界复核（FR-AGOV-10）**　保留原评审状态。下列跨服务接续是补充评审方案。当前[生产审批](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/session/session-approval.service.ts#L52-L80)、[治理端中断管理](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/governance/admin-governance.controller.ts#L295-L340)和[手动样本采集](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/governance/admin-governance.controller.ts#L206-L214)有不同调用方。不能由管理页面存在推断生产已统一。审批原单按[服务分工](01-Pi架构与技术选型设计.md#agent-service-owners)处理。

---

## 1. 架构目标、解耦边界与核心约束

### 1.1 系统解耦全景图

```mermaid
flowchart TB
  subgraph UI["前端层 (Next.js)"]
    CreatorUI["创作者工作台\n通用 InterruptCard + HITL 档位"]
    AdminUI["管理后台 /admin/agent-governance\n解析质量 | 记忆 | 动态 Evals | HITL 看板"]
  end

  subgraph GoPlane["Go Backend · 业务控制与持久回执"]
    Auth["身份、项目和管理权限校验"]
    Money["原决定、订单、价格与资金账本"]
    BizMCP["项目原文、资产和授权业务操作"]
  end

  subgraph AgentPlane["Agent 服务 · NestJS、Pi、Temporal 与受限数据"]
    HITL["HitlModule\nHitlPolicyEngine + Interrupt/Checkpoint + Temporal Signal"]
    Evals["EvalModule（零 JSON 硬编码）\n动态数据集/套件/阈值 + 插件 Grader + Judge + 坏例沉淀"]
    Orch["Orchestration & Memory\nL1 意图 + L2 工具监督 + L3 DAG + L0–L3 记忆"]
    GovAPI["Internal Governance API\n面向管理后台与 CI 的统一治理接口"]
  end

  CreatorUI --> Auth
  AdminUI --> Auth
  Auth --> Quality["Go 项目解析质量汇总"]
  Auth --> GovAPI
  Orch --> HITL
  Orch --> BizMCP
  Orch --> Money
  Evals --> Orch
  Evals --> HITL
  Evals --> Money
  GovAPI --> HITL
  GovAPI --> Evals
```

### 1.2 严格职责边界表

| 关注点 | Agent 服务 | Go 服务 |
| --- | --- | --- |
| 项目解析质量 | 提交带出处的候选，评测错例 | 沿用来源状态和场次核对结果，提供脱敏统计 |
| 中断与恢复 | 判断缺项、保存非计费交互和检查点，关联原审批回执。根据决定恢复获准步骤 | Backend 验证实际操作者、清单版本、预算、审批与受理结果。Canvas 对采用和写入再次查权 |
| 评测与打分 | 维护数据集、用例、规则、执行和结果。按核准预算调用模型 | Backend 验证管理员和项目访问权，执行发布与资金规则。管理权限不授予项目原文访问 |
| 治理视图 | 返回获准的运行、记忆与评测汇总 | Backend 直接提供项目质量数据，对 Agent 所有的视图做鉴权转发 |

### 1.3 不可违背的架构红线

1. **零 PDF/OCR 依赖**：严格限定知识输入为 `TXT / Markdown / 非宏 DOCX / 剧本 / 画布文本`，不引入 OCR 或重型视觉文档解析组件。
2. **Evals 零硬编码原则（`NFR-AGOV-02`）**：严禁使用仓库静态 JSON 文件充当正式评测数据集，严禁在代码中硬编码评测用例、Judge Prompt 评分细则或业务通过门槛；一切由 Agent 数据库动态驱动。
3. **资金与权限硬护栏（`NFR-AGOV-03`）**：任何 HITL 策略档位（含 `autonomous`）均不可绕过 Tier 2 计费确认与不可逆删除保护；Go 保持唯一扣费与权限裁决权威。
4. **Agent 模块边界纯净**：新增模块严格遵循 `agent/tests/module-boundaries.test.ts`（kebab-case 角色后缀、无循环依赖、Temporal Workflow 文件零非确定性副作用）。

---

## 2. 核心业务流程

<a id="knowledge-quality"></a>

### 2.1 解析质量

按 [设计50](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md#subject-occurrence) 从来源回执和场次核对结果统计处理失败、未归场、待核、有效依据和纠正次数。失败计入总量。平台权限不授予原文读取或项目改写权。管理员可定位故障批次，授权创作者在原项目纠错。
<a id="hitl-kernel"></a>

### 2.2 统一 HITL 中断、改参续跑与打回重规划流程

<a id="human-decision-authority"></a>

| 交互 | 唯一决定及恢复依据 | 禁止越过的条件 |
| --- | --- | --- |
| 澄清、计划审核、阶段反馈 | Agent 持久化用户输入、原步骤与决定，重核范围后只继续受影响步骤 | 同意计划不含支付授权。编辑不得扩大授权。已完成步骤按证据复用 |
| 收费确认 | Backend 持有原报价、用户决定与原订单。Agent 用原决定标识和执行修订接收投递，既有审批工作流查证 | 编辑价格相关输入须重报并再次批准。后台处理人员不能代付。已受理的清单不得追改 |
| 采用、不可逆操作 | 目标业务域按当前用户授权和对象版本另行办理。文档写入以 Canvas 回执为准 | 任务完成、审批完成或通过评测均不能代替采用 |
| 取消、过期或撤权 | 停止后续分派。已发出的动作由其业务服务查证，用户仍可在有权范围内核对 | 控制请求已收件不能显示已撤销、已退款或已停止供方任务 |

```mermaid
sequenceDiagram
  participant U as 创作者
  participant B as Go Backend
  participant A as Agent 宿主
  participant W as 原工作流与 Activity
  U->>B: 修改或确认当前清单
  B->>B: 核验身份、原清单、决定和最新修订
  alt 修改或驳回
    B-->>A: 旧清单结果与反馈
    A-->>B: 保留取证，准备新方案
    B-->>U: 返回新报价，等待新决定
  else 原决定有效
    B->>A: 投递已登记决定
    A->>W: 按原运行和决定去重唤醒
    W->>B: 受信处理器核对原单并确认
    B-->>W: 已受理、拒绝或待核
    W-->>A: 记录已核实结果及等待位置
    A-->>B: 更新公开进度
    B-->>U: 返回原任务和后续可用结果
  end
```

先统一查询与交互，再接入非收费中断。生产审批保持原决定、原确认键与单一接管者。恢复时由 Activity 读取最新授权和原单。等到有可读输出才解锁真正依赖素材的步骤，采用按[用户明确选择](06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#media-receipts)执行。通知丢失按原决定补投，不得从对话推断已批准。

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
  Runner --> Det["确定性 Grader 插件\n场次/路由/工具/HITL/检索/引用"]
  Runner --> Judge["LLM-as-a-Judge 插件\n动态加载 DB Rubric 与裁判模型"]
  Det --> Results[("eval_runs / eval_results")]
  Judge --> Results
  Results --> Diff["基线对比 Diff & 阻断门禁\n+ Langfuse Dataset Run 同步"]
```

---

## 3. Agent 自有数据模型设计（Prisma Schema）

`backend/db/schema.sql` 引入 `backend/db/schema/18-agent-runtime.sql`，已有本节七张表。Prisma 只映射 `agent` schema。先核对现有字段、索引和版本，不重复建表或单独执行 ORM 迁移。下文为职责和数据需求，字段是否落库按对应版本判定。

### 3.1 来源与出场

使用剧本域记录，不在 Agent 建立入库台账或原文抽样副本。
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
- **`eval_runs`**（映射到 `EvalRun`）：`id`, `suiteId`, `triggerSource`（`admin_manual | ci_api | scheduled`）, `triggeredBy`, `status`（`queued | running | passed | failed | error`）, `targetSnapshotJson`（模型、Prompt 摘要、Skill 版本摘要、解析器版本）, `baselineRunId?`, `summaryMetricsJson`（汇总分、通过率、耗时、总 Token）, `gateResultJson`（逐项阈值判定与失败项）, `langfuseRunName?`, `startedAt`, `finishedAt`, `createdAt`
- **`eval_results`**（映射到 `EvalResult`）：`id`, `evalRunId`, `caseId`, `caseVersion`, `passed`, `overallScore`, `graderScoresJson`（各 Grader 得分、确定性校验明细与 Judge 理由）, `actualOutputJson`（实际回复、工具轨迹、中断记录、召回引用）, `latencyMs`, `totalTokens`, `traceId?`, `createdAt`

---

## 4. 关键模块详细设计

### 4.1 质量查询

Go 按组织、项目和结构修订聚合质量指标。Agent 治理接口只返回其负责的记忆、审批和评测信息。对话不能修改项目确认状态。
### 4.2 `HitlModule`（`agent/src/modules/hitl/`）

- **`HitlPolicyEngineService`**：
  - 按 `session > project > global` 三级优先级从 `hitl_policies` 表解析生效策略（带 30 秒内存缓存与写失效）；
  - 提供纯函数判定 `evaluateGate({ toolName, effect, reversible, planStepCount, missingSlots, policy })` -> `'allow' | 'interrupt(kind)'`；
  - 强约束：任何配置若尝试把 `billable` 或 `operation_confirm` / 不可逆删除加入 `autoApproveToolNames`，保存与运行时双层直接拒绝。
- **中断与控制投递**　非收费中断由 `HitlCheckpointService` 保存恢复数据，按中断、提交人、决定及参数摘要验证。生产支付只引用 Backend 决定。计划步骤引用现有私有检查点，避免复制长正文、密钥或签名地址。
- **工作流兼容**　保留 `creativeApprovalWorkflow`，不为每张中断卡另起工作流。旧稿中的 `interruptibleRunWorkflow` 与统一事件为候选设计。如需新版本，先证明必要性、旧历史可回放与没有双重派发。
- **展示**　通用卡片按类型给出补充、批准、编辑、反馈或取消。浏览器只经 Go 公开入口，使用服务端允许的动作与当前状态。保留既有审批卡兼容读取，不能将管理端响应接口作为用户付款入口。

**重放与通知** 同一中断的竞争提交以条件更新胜者为准。重复请求在首次读取和竞争失败重读时均核验动作、显式载荷与提交人。恢复指令只从已保存的决定生成。进程内先注册等待者再回读，避免决定先到导致永久等待。跨进程通知仍需单独验证 Temporal 信号与原决定一致。

### 4.3 `EvalModule`（`agent/src/modules/evals/`）

- **`GraderRegistryService`**（纯算法插件，零数据/阈值硬编码）：
  - 内置注册 7 类标准 Grader：
    1. `scene.source_coverage` 核对场次覆盖与原文定位一致性
    2. `routing.intent_accuracy`（主域、复杂度、澄清判定命中率）
    3. `tooling.policy_compliance` 分别核验可见、调用与实际效果。只写提示词允许零业务工具。需要读取素材时先查授权，禁止写入或付费的要求必须生效。
    4. `hitl.gate_compliance`（Tier 2 必拦、Tier 0 零误拦、改参/打回恢复正确性）
    5. `subject.occurrence_accuracy` 分角色和道具核对预期与实际集场集合、错误身份和无依据误报
    6. `citation.fabrication_guard`（`CitationVerifier` 核验编造 `[E*]` 数为 0）
    7. `llm.rubric_judge`（动态读取 `eval_cases.rubricJson` 与 `eval_suites.judgeConfigJson`，经 Backend 授权计量和 Agent 网关输出结构化 JSON 评分与理由）
- **`EvalRunnerService`**：
  - 从 `eval_suites` 与 `eval_cases` 动态加载评测配置与用例，受并发度（默认 3）与单次最大 Token 预算硬限制；
  - 执行后计算各项汇总指标，与 `eval_suites.thresholdsJson` 逐项比对生成 `gateResult`（`passed / failed`），若配置了 `baselineRunId` 则自动产出逐用例升/降级 Diff；
  - 数据库提交后，已启用的 Langfuse 仅接收不透明标识、版本、通过标记与数值分数，用于建立 Dataset Run 和 Trace Scores。上报失败不改写已提交的结果。
- **`EvalCaptureService`**：
  - 管理员通过 Go 授权的 `captureFromRun` 按最小范围从异常运行提取脱敏候选，同源查重。新采集样本默认停用。核对预期行为、范围与版本并审核启用后才参与评分。回放使用隔离数据，不能写原画布或创建媒体订单。
- **动态 CLI 入口**：`pnpm eval:run --suite <slug>` 仅通过 Agent API/DB 读取动态套件并执行，按门槛是否通过返回 `0 / 1`，参数或令牌缺失返回 `2`。命令 `pnpm eval:paired` 单独处理作品的封存、去标识分发和配对评分，治理套件的分数不能替代独立评审。

<a id="admin-governance"></a>

### 4.4 管理后台治理中心（`/admin/agent-governance`）

- **路由与鉴权**：
  - 管理入口复用 `frontend/src/components/layout/routes.ts`、`frontend/src/components/governance/admin-destinations.ts` 的 `platform/agent-governance` 及 `AdminLayout`。
  - Backend 校验 `platform_admin`。对 Agent 治理数据由 `/api/platform/agent-governance/*` 转发至 `/internal/admin/governance/*`，项目质量汇总由 Backend 提供。
  - 前端 API 契约走 OpenAPI 定义生成，严禁手写 `fetch`。
- **四个 Tab 视图职责**：
  1. **解析质量**：查看脱敏失败码、未处理范围和待核数量，项目内核对沿用剧本入口。
  2. **记忆与上下文健康**：项目/会话维度展示 L1 摘要数、L2 偏好数、L2-B 跨会话摘要数、知识换版失效清理进度与异常统计（脱敏审计视图）。
  3. **动态 Evals 中心**：数据集/用例管理（在线增删改、一键从近期异常 Run 导入坏例）、套件与阈值配置、发起评测 Run、历史趋势折线与基线对比 Diff 明细抽屉（含 Judge 理由与 Trace 链接）。
  4. **HITL 中断与策略**：实时挂起中断列表与历史台账（四类分布、采纳率、改参率、打回率、平均等待时长），以及全局/项目默认 `HitlPolicy` 在线编辑表单。

---

## 5. 演进与兼容性说明

1. **切换**　先只读关联治理中断和原生产审批，复核两端决定与受理身份。存量审批由原执行者收尾。新路径上线前回放旧历史，验证控制投递不重复推进。
2. **回滚策略**：
   - 停用新增非计费中断接续，保留原审批、删除保护、实时权限和原单核验。未确认的风险动作保持暂停。
   - `EvalModule` 完全独立于在线创作主链路，出现故障零影响用户创作。

---

[设计导航](../../index.mdx) · [需求40](../requirement/07-Agent自治知识库写入质量、HITL中断恢复与动态Evals治理需求.md) · [PRD41](../prd/06-Agent自治知识库、HITL交互与动态Evals后台治理.md) · [Plan47](../plan/02-Agent自治知识库、HITL与动态Evals后台治理实施计划.md)
