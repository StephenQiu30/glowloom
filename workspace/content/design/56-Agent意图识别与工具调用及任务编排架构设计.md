# Agent 意图识别与工具调用及任务编排架构设计

> **状态**：2026-12-07 · 架构设计评审稿（待评审通过后立项实施）。
> **关联文档**：[需求38 · Agent 意图识别与工具调用及任务编排需求](../requirement/38-Agent意图识别与工具调用及任务编排需求.md) · [PRD39 · Agent 意图识别与工具调用及任务编排](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) · [设计57 · Agent 模式视频媒体生产闭环与 Skill 运行时治理](57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md) · [设计48 · Agent 服务 Pi 架构与技术选型](48-Agent服务Pi架构与技术选型设计.md) · [设计49 · 短剧领域 Agent 与六阶段工作流](49-AI短剧制作三层Agent与六阶段Workflow设计.md) · [设计53 · Agent 推理链路与工具调用及 MCP 与 RAG 协同](53-Agent推理链路与工具调用及MCP与RAG协同设计.md) · [设计55 · Agent 短期记忆与长期记忆架构设计](55-Agent短期记忆与长期记忆架构设计.md)

本设计承接[需求38](../requirement/38-Agent意图识别与工具调用及任务编排需求.md)的全部软件需求规格（`FR-ORCH-01`～`08`、`NFR-ORCH-01`～`04`、`DR-ORCH-01`、`IR-ORCH-01`），作为[设计53 §4.3](53-Agent推理链路与工具调用及MCP与RAG协同设计.md#43-tool-calling-安全治理策略矩阵与-hitl-审批)的专项深化，建立织光（Glowloom）创作 Agent 的 **四段式统一编排控制环**：**两级意图路由（`IntentRouterService`） → 意图驱动工具编排与监督器（`ToolOrchestratorService`） → Plan-and-Execute DAG 任务编排引擎（`TaskOrchestratorService`） → 交付前约束自检与流式可视审计（`CriticGate` + Live Plan UI）**。

---

## 1. 设计目标、约束与对应规格

### 1.1 设计目标

1. **精准意图识别与复杂度分级**：在进入推理前明确区分纯问答、单域工具调用与跨多域复合任务，支持显式 Skill 优先、工作室短语精确匹配、确定性规则直达与轻量 LLM 语义兜底；对低置信度缺参写请求先澄清再执行，对简单问答零规划开销直出。
2. **工具调用“少而准、稳且可控”**：在既有四重权限交集基础上按意图域动态裁剪暴露给模型的工具集合，避免工具 Schema 膨胀与误调；通过统一监督层实现只读瞬时失败退避重试、写操作幂等禁止盲重、校验错误结构化自修复与耗时观测。
3. **动态 DAG 与静态 Pipeline 统一编排内核**：将动态拆解的 `TaskPlan`（2～6 步有向无环图）与既有 `PipelineRegistry` 静态 SOP 收敛到同一套拓扑调度引擎，实现无依赖只读步并发、写步串行、计费步挂起 Temporal HITL，并在单步失败时保留已完成成果执行局部重试、可选降级或最多 1 次动态重规划。
4. **交付前质量把关与全链路实时可视**：多步任务收口前对照 L3 项目约定、已打开 `[E1]` 证据与用户子目标执行轻量自检，并通过既有 SSE 通道与 `agent.context_manifests` 实现零 DDL 的前端实时计划步骤条与事后排障审计。

### 1.2 对应需求规格与职责分工

| 规格来源 | 覆盖条目 | 本设计承接职责 | 协同专题设计 |
| --- | --- | --- | --- |
| [需求38](../requirement/38-Agent意图识别与工具调用及任务编排需求.md) | `FR-ORCH-01`～`08`、`NFR-ORCH-01`～`04`、`DR-ORCH-01`、`IR-ORCH-01` | 两级意图路由、动态 Skill 推荐、工具集裁剪与监督器、Plan-and-Execute DAG 引擎、动态重规划、Critic 自检与实时计划 UI 协议 | 本设计为主设计 |
| [需求33](../requirement/33-Agent服务架构重构与技术选型需求.md) | `FR-AGV2-04`、`FR-AGV2-05`、`FR-AGV2-07` | 遵守既有 Pi ReAct、官方 MCP、四重工具策略与 Temporal HITL 审批契约 | [设计53](53-Agent推理链路与工具调用及MCP与RAG协同设计.md) · [设计54](54-Agent服务AI运行时网关与Prisma数据层设计.md) |
| [需求34](../requirement/34-AI短剧制作多Agent编排需求.md) | 短剧三层角色与六阶段 SOP | 静态短剧阶段模板接入统一 `TaskOrchestratorService` 调度内核 | [设计49](49-AI短剧制作三层Agent与六阶段Workflow设计.md) |
| [需求37](../requirement/37-Agent短期记忆与长期记忆需求.md) | L0–L3 记忆与 6 级冲突裁决 | 消费 L3 项目约定与个人偏好作为规划和 Critic 自检约束，将编排摘要写入 `context_manifests` | [设计55](55-Agent短期记忆与长期记忆架构设计.md) |

### 1.3 不可违背的架构约束与未知项

1. **权限只收不放（`NFR-ORCH-01`）**：意图分类器、工具裁剪器与任务规划器无权绕过 `ToolPolicyService` 四重权限交集；任何 `effect === 'billable'` 步骤必须走 Temporal HITL 挂起并经 Go 唯一确认扣费。
2. **零新增业务库 DDL（`NFR-ORCH-04`）**：意图路由结果、任务计划与步骤执行轨迹复用 `agent.context_manifests.manifest` JSONB 与现有 `run.completed` / `run.failed` 持久事件，不新建数据库表。
3. **严格资源与成本硬顶（`NFR-ORCH-03`）**：`maxPlanSteps <= 6`、`maxReplans <= 1`、单步超时独立控制，全部步骤共享单次 Run 的 `maxTotalTurns` 与 `maxToolSteps` 总预算，杜绝无限循环。
4. **NestJS 5 层与 Temporal 沙箱边界**：新增模块放置于 `agent/src/modules/orchestration/` 与 `agent/src/modules/tool-calling/`，遵循 kebab-case 角色后缀（`*.service.ts`、`*.types.ts`、`*.adapter.ts`），Temporal Workflow 文件严禁引入 NestJS/Prisma/HTTP 依赖。
5. **待确认与待验证事项**：
   - `OPEN-ORCH-01`（待确认）：多步非计费写入计划是默认自动推进并实时展示步骤条（建议），还是执行前暂停等待用户确认计划。
   - `OPEN-ORCH-02`（待确认）：低置信度反问澄清阈值（建议 `0.55`）。
   - `NFR-ORCH-02`（待验证）：规则路由 P95 `<= 20 ms`、LLM 意图兜底 P95 `<= 800 ms`、计划生成 P95 `<= 2500 ms` 需上线实测校准。

---

## 2. 关键场景与流程

### 2.1 四段式统一编排控制环全景

```mermaid
flowchart TB
  Start["创作者输入 Goal + Manifest + Context"] --> Router["L1 IntentRouterService\n显式Skill > 短语精确匹配 > 规则路由 > 轻量LLM兜底"]
  Router -->|"低置信度 且 缺必填槽位"| Clarify["返回聚焦澄清问题\n零副作用直出"]
  Router -->|"complexity = direct"| Direct["直答路径\n零规划开销 + 仅保留轻量记忆/只读工具"]
  Router -->|"complexity = tool_loop"| ToolLoop["单域 ReAct 路径\nToolOrchestrator 动态裁剪工具 + 监督执行"]
  Router -->|"complexity = planned_dag"| Planner["L3 TaskPlanner\n生成 2..6 步结构化 TaskPlan DAG"]

  Planner --> Validate{"DAG 无环校验\n+ 四重权限预检"}
  Validate -->|"规划非法 / 超时"| ToolLoop
  Validate -->|"通过 (发射 plan.created)"| Scheduler["DAG 拓扑调度器\n无依赖只读并发 / 写步串行 / 计费挂起 HITL"]

  Scheduler --> Supervisor["L2 ToolOrchestratorService\n参数校验自修复 / 只读退避重试 / 写步幂等熔断"]
  Supervisor --> StepResult{"单步结果"}
  StepResult -->|"成功 (plan.step.updated)"| NextLayer{"还有下游步骤?"}
  StepResult -->|"可选步失败"| SkipStep["标记 skipped + 记录缺口"] --> NextLayer
  StepResult -->|"必需步失败且 replans < 1"| Replan["局部动态重规划\n保留已完成成果，重排剩余步骤"] --> Validate
  StepResult -->|"不可恢复 / 审批拒绝"| PartialFinish["诚实汇总已完成与失败原因"]

  NextLayer -->|"是"| Scheduler
  NextLayer -->|"否"| Critic["L4 CriticGate + CitationVerifier\n核查 L3 项目约定 / [E1] 引用 / 目标完整性"]
  Direct --> Audit["落盘 ContextManifest + run.completed + Langfuse Trace"]
  ToolLoop --> Critic
  Critic --> Audit
  PartialFinish --> Audit
```

### 2.2 复合多域任务执行时序示例

场景：创作者发送“先查第 1～3 集林晚银戒的伏笔矛盾，再在画布整理出人物线索板，顺便记住以后分镜默认用表格输出”。

```mermaid
sequenceDiagram
  autonumber
  participant UI as 前端对话流 (Plan 卡片)
  participant SVC as SessionService
  participant IR as IntentRouterService
  participant TO as TaskOrchestratorService
  participant SUP as ToolOrchestratorService
  participant MCP as Go Business & Canvas MCP

  SVC->>IR: classify(goal, history, skills, manifest)
  IR-->>SVC: composite_workflow (planned_dag, confidence=0.93)
  SVC-->>UI: SSE intent.classified
  SVC->>TO: buildPlan(intent, availableTools, L3Constraints)
  TO-->>SVC: TaskPlan [S1:查1-3集银戒(read), S2:记表格偏好(write), S3:画布建线索板(write, deps=S1)]
  SVC-->>UI: SSE plan.created

  par Layer 1 无依赖并发/独立步
    TO->>SUP: 执行 S1 (continuity_reviewer, 只读RAG工具子集)
    SUP->>MCP: search_and_verify_project_knowledge
    MCP-->>SUP: [E1][E2] 授权原文与矛盾点
    TO-->>UI: SSE plan.step.updated (S1 completed)
  and
    TO->>SUP: 执行 S2 (producer, 记忆工具子集)
    SUP-->>TO: 已保存偏好 (发射 memory.preference.updated)
    TO-->>UI: SSE plan.step.updated (S2 completed)
  end

  Note over TO,MCP: Layer 2 依赖 S1 结论，串行执行写画布
  TO->>SUP: 执行 S3 (producer, Canvas MCP 工具子集 + S1 精炼摘要)
  SUP->>MCP: canvas_inspect -> canvas_create_scene (带确定性 operation_id)
  MCP-->>SUP: 自动同步画布修订 + created_node_ids
  TO-->>UI: SSE plan.step.updated (S3 completed)

  TO->>SVC: CriticGate 核对 L3 约定 + CitationVerifier 核验 [E1][E2]
  SVC-->>UI: run.completed (含 intent, task_plan, canvas_scene, memory_updates)
```

---

## 3. 备选方案与取舍

以下关键架构决定以稳定 `DEC-ORCH-*` 编号登记，统一约束 `agent/`、`backend/` 与 `frontend/` 实施：

| 决策 ID | 主题 | 采纳方案 | 淘汰方案与放弃理由 | 复评条件 |
| --- | --- | --- | --- | --- |
| `DEC-ORCH-01` | **意图识别实现策略** | **两级路由：显式选择/精确短语 > 零延迟确定性规则（高置信直达） > 网关轻量 LLM 结构化分类（`reasoningEffort: 'none'`，3 秒超时自动降级规则）** | ① 纯规则正则路由：无法应对自然语言同义表达与复杂复合意图；② 所有请求强制调用大模型分类：给简单问答增加不必要的延迟和计费成本 | 网关推出亚 100ms 专用端侧/轻量分类模型时可放宽 LLM 触发比例 |
| `DEC-ORCH-02` | **三档复杂度执行分级** | **按复杂度分流为 `direct`（零规划直答）、`tool_loop`（单域 ReAct）、`planned_dag`（2～6 步结构化 DAG 编排）** | 对全部请求一律先跑 Planner + 多步 DAG：导致“改一句台词”这类轻量交互多花 2～3 次额外 LLM 调用，严重劣化响应速度 | 无；分级执行是延迟与复杂任务能力的最佳平衡点 |
| `DEC-ORCH-03` | **动态工具裁剪与监督策略** | **在四重权限交集内按意图域裁剪暴露工具集；监督器对只读瞬时错误最多退避重试 2 次，写操作严禁盲重且强制幂等键，校验错误返回结构化自修复提示** | ① 全量暴露所有工具：工具 Schema 占满上下文窗口并诱发跨领域误调；② 对写工具也自动重试：可能造成重复写入或非幂等副作用 | 当 MCP 工具总数超过 100 个时，在意图域裁剪内进一步叠加向量工具 Top-K 召回 |
| `DEC-ORCH-04` | **DAG 动态编排与静态 Pipeline 收口** | **新建 `TaskOrchestratorService` 统一承接动态 `TaskPlan` 与既有 `PipelineRegistry` 静态阶段模板；限制 `maxPlanSteps <= 6`、`maxReplans <= 1`** | ① 允许自治 Agent 无限自发创建子任务和递归委派：Token 成本与执行时间不可控；② 静态 `PipelineRegistry` 与动态编排双轨并行：重复维护审批、重试与状态事件 | 长剧整季（>30 集）离线批处理应继续交由 Temporal 长时工作流而非单次对话 DAG |
| `DEC-ORCH-05` | **交付前质量自检（Critic Gate）** | **仅对 `planned_dag`（及显式审稿）启用轻量 Critic 自检（核对子目标覆盖、L3 硬约束、衔接 `CitationVerifier`），最多 1 次定向修正，超时安全放行** | 每轮对话都跑重型反思模型：成本翻倍且拖慢普通对话首字与尾字时间 | 线上观测到单域复杂工具循环幻觉率偏高时可扩展至指定高风险单域 |
| `DEC-ORCH-06` | **计划可视化与持久化契约** | **零新增 DDL：实时状态走既有 `ephemeral:*` SSE（`intent.classified` / `plan.created` / `plan.step.updated`），终态沉淀至 `run.completed` 与 `agent.context_manifests`** | 为任务计划新建 PostgreSQL 专表：增加 Schema 迁移复杂度，而单次 Run 内的计划状态本质上与运行事件与装配清单同生命周期 | 仅当未来支持跨天人工编辑并反复断点续跑同一份可复用计划文档时再评估独立建表 |

---

## 4. 详细设计

### 4.1 两级意图识别与 Skill 语义路由（覆盖 `FR-ORCH-01`、`FR-ORCH-02`）

<a id="intent-router"></a>

新建模块 `agent/src/modules/orchestration/intent-router.service.ts` 与 `agent/src/modules/orchestration/orchestration.types.ts`：

#### 4.1.1 意图领域枚举与数据结构

```ts
export type IntentDomain =
  | 'qa_chat'
  | 'knowledge_research'
  | 'canvas_design'
  | 'script_creation'
  | 'media_generation'
  | 'memory_preference'
  | 'composite_workflow';

export type ExecutionComplexity = 'direct' | 'tool_loop' | 'planned_dag';

export interface IntentClassification {
  primaryDomain: IntentDomain;
  secondaryDomains: IntentDomain[];
  complexity: ExecutionComplexity;
  confidence: number; // 0..1
  source: 'explicit' | 'rule' | 'llm';
  recommendedSkills: string[];
  needsClarification: boolean;
  clarificationQuestion?: string;
  missingSlots: string[];
  rationale: string;
}
```

#### 4.1.2 两级判定优先级

1. **显式契约优先（`source: 'explicit'`）**：若 `manifest.domain_package`、`manifest.builtin_skills` 已显式指定，或命中唯一工作室精确短语，直接绑定对应主域，不覆盖用户明确选择。
2. **第一级确定性规则路由（`source: 'rule'`，耗时 `< 5 ms`）**：
   - 扫描多域特征词集合（例如画布信号：`画布|节点|思维导图|线索板|排版|连线`；取证信号：`核查|连戏|伏笔|第X集|矛盾|引用|查一下`；记忆信号：`记住|以后都|偏好|忘掉之前`；媒体计费信号：`生成图片|生成视频|配音|出图|渲染`；剧本创作信号：`剧本|分场|分镜|台词|改写|大纲`）。
   - 若命中 **≥ 2 个不同动作域** 且存在明显先后/并列连接词（如“先…再…”“同时”“顺便”“然后”），直接判定 `primaryDomain = 'composite_workflow'`、`complexity = 'planned_dag'`。
   - 若为纯概念问答、寒暄或仅需文本改写且无项目取证/画布/媒体信号，判定 `qa_chat`、`complexity = 'direct'`。
   - 若高置信度（`confidence >= 0.80`）直接返回，跳过 LLM 调用。
3. **第二级网关轻量 LLM 分类兜底（`source: 'llm'`）**：
   - 当规则置信度 `< 0.80` 且配置了 `GatewayOrchestratorService` 时，以 `reasoningEffort: 'none'`、`temperature: 0`、`timeoutMs: 3000` 调用轻量模型输出严格 Zod 校验 JSON；
   - 若存在 `missingSlots` 且 `confidence < 0.55`（阈值见 `OPEN-ORCH-02`）且意图涉及写/生成动作，置 `needsClarification = true` 并给出单句聚焦反问；
   - 任何超时、解析错误或网关异常无感降级回第一级规则结果。
4. **Skill 语义推荐**：若用户未显式锁定 Skill，调用 `PrivateVectorIndexService.searchSkills()`（无 Milvus 自动走词法）按当前 `goal` 选出 Top-3 授权 Skill 写入 `recommendedSkills`，供渐进式 Skill 清单高亮推荐。

---

### 4.2 意图驱动的工具调用编排与监督器（覆盖 `FR-ORCH-03`、`FR-ORCH-04`）

<a id="tool-orchestrator"></a>

新建 `agent/src/modules/tool-calling/tool-orchestrator.service.ts`：

#### 4.2.1 意图域工具裁剪矩阵（在 `ToolPolicyService` 四重交集之上叠加）

| 意图域 | 默认暴露的核心工具族 | 裁剪掉的无关工具 |
| --- | --- | --- |
| `qa_chat`（`direct`） | `remember_user_preference`、`forget_user_preference`（极简集合） | 裁剪画布写工具、计费生成提案与重型批量工具 |
| `knowledge_research` | `search_and_verify_project_knowledge`、`search_project_evidence`、`read_project_evidence`、只读剧本/主体查询 | 裁剪画布写工具与计费提案 |
| `canvas_design` | `canvas_read_guide`、`canvas_inspect`、`canvas_create_scene`、`canvas_patch_nodes`、`canvas_delete_elements`、`media_list`、`search_and_verify_project_knowledge` | 裁剪计费提案与非画布域写工具 |
| `script_creation` | 剧本/分集读取、项目证据检索、草稿写回工具、记忆偏好工具 | 裁剪无关媒体与画布删改工具 |
| `media_generation` | 媒体/主体资产查询、报价与 HITL 提案工具（`operation_quote` / `operation_propose` / `operation_batch_quote`） | 保持 `operation_confirm` 严禁模型直调 |
| `memory_preference` | `remember_user_preference`、`forget_user_preference` | 裁剪重型 RAG、画布与媒体工具 |
| `composite_workflow` | 按每个 DAG 步骤的 `allowed_tools` 独立授予该步最小工具集 | 跨步骤零泄露无关工具 |

> **安全不变量**：裁剪器只做 `BaseAuthorizedTools ∩ DomainAllowedTools`，绝不添加任何未通过 `ToolPolicyService` 的工具。

#### 4.2.2 工具执行监督器（`wrapSupervisedTool`）

对每一次工具执行实施统一分级防护：

1. **错误分类**：
   - `validation_error`（Zod/参数错误或 Canvas MCP 返回 `{ errors: [...] }`）：返回结构化修复提示（列出缺失/非法字段与规范样例），引导模型下一步自修复，不计入网络故障熔断。
   - `transient_error`（网络超时、`429`/`502`/`503`）：仅当 `effect === 'read'` 时执行最多 `2` 次指数退避重试（`300ms` → `900ms`）；`effect === 'write'` **严禁自动重试**，防止非幂等重复副作用。
   - `conflict_error`（如 `revision_conflict` / `canvas_context_changed`）：交由既有 `canvas-bridge` 修订自动重基与熔断保护，超过阈值引导先 `canvas_inspect`。
   - `permission_or_billing_error`：立即透传不可恢复错误或转交 Temporal HITL 审批。
2. **观测回传**：每次工具执行记录 `{ toolName, effect, durationMs, retryCount, errorCategory }` 并同步上报 Langfuse Span 与 `tool.completed` SSE 载荷。

---

### 4.3 动态任务规划与 DAG 拓扑编排引擎（覆盖 `FR-ORCH-05`、`FR-ORCH-06`）

<a id="task-orchestrator"></a>

新建 `agent/src/modules/orchestration/task-orchestrator.service.ts` 与 `agent/src/modules/orchestration/task-planner.service.ts`：

#### 4.3.1 结构化 `TaskPlan` 契约

```ts
export type PlanStepKind =
  | 'retrieve'
  | 'reason'
  | 'tool'
  | 'delegate'
  | 'review'
  | 'approval';

export type PlanStepStatus =
  | 'pending'
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'skipped';

export interface TaskPlanStep {
  stepId: string; // e.g. "S1".."S6"
  title: string; // 面向创作者的简短中文步骤名
  kind: PlanStepKind;
  role: 'producer' | 'scriptwriter' | 'asset_director' | 'production' | 'continuity_reviewer';
  domain: IntentDomain;
  dependsOn: string[];
  allowedTools: string[];
  optional: boolean;
  goal: string;
  status: PlanStepStatus;
  outputSummary?: string;
  errorCode?: string;
  durationMs?: number;
}

export interface TaskPlanSnapshot {
  planId: string;
  version: number; // 初始为 1，触发局部重规划后为 2
  replanCount: number; // 硬顶 <= 1
  steps: TaskPlanStep[];
}
```

#### 4.3.2 规划生成、无环校验与拓扑层调度

1. **计划生成（`TaskPlannerService`）**：
   - 若命中静态 `PipelineRegistry` 模板，直接转换为标准 `TaskPlanSnapshot`；
   - 若为动态 `planned_dag`，经网关轻量模型生成 `2..6` 步 JSON 计划（超时 `5000 ms`），并辅以确定性多域拆分模板兜底（如「取证步 → 创作/画布步 → 记忆偏好步」），确保网关抖动时仍可工作。
2. **前置校验门禁**：
   - 校验步数 `2 <= steps.length <= 6`；
   - 执行 Kahn 拓扑排序检测 DAG 无环性及 `dependsOn` 引用合法性；
   - 校验每步 `role` 与 `allowedTools` 均属于当前授权工具子集；
   - 任一校验失败直接安全降级为单步 `tool_loop`。
3. **分层拓扑执行与并发栅栏**：
   - 每次选出所有 `dependsOn` 均已 `completed`/`skipped` 的就绪步骤；
   - **只读并发**：同层内 `kind ∈ {'retrieve', 'review'}` 或纯读步骤通过 `Promise.all` 并行执行；
   - **写入串行**：涉及画布写、草稿写或偏好写的步骤按序串行执行，避免同画布修订竞争；
   - **计费挂起**：`kind === 'approval'` 或触发计费提案工具时，步骤标记 `waiting_approval` 并移交既有 Temporal HITL 审批流；
   - **上下文传递**：下游步骤仅接收前置依赖步骤的精炼 `outputSummary`（经脱敏与长度上限裁剪），避免中间原始工具输出撑爆 L0 窗口。
4. **单步异常处理与局部重规划（`maxReplans = 1`）**：
   - `optional === true` 步骤失败 → 标记 `skipped`，追加缺口记录，继续后续层；
   - `optional === false` 步骤失败 → 若该步为只读且尚未重规划，允许触发 1 次 `replanRemainingSteps()`，保留全部 `completed` 步骤输出，仅重写尚未完成的剩余 DAG 步骤并自增 `version`；若已用完重规划次数，优雅终止并如实向用户汇报“已完成部分 + 阻塞原因”。

---

### 4.4 交付前轻量约束自检（Critic Gate，覆盖 `FR-ORCH-07`）

<a id="critic-gate"></a>

新建 `agent/src/modules/orchestration/critic-gate.service.ts`：

- **触发范围**：仅在 `planned_dag` 多步汇聚最终答复前（及显式高风险审稿交付前）运行，`direct` 路径跳过以保证零额外延迟。
- **核查清单**：
  1. **引用防伪核验**：复用既有 `CitationVerifierService.verifyAndClean()` 强制清除任何未打开的 `[E*]` 伪造编号；
  2. **子目标完整性核对**：逐项检查 `TaskPlan` 中各已完成步骤与用户原始复合诉求是否存在漏答，若存在未完成/跳过步骤则必须明确标注缺口，严禁声称已完成；
  3. **L3 项目约定一致性检查**：对多步拼装后的最终答复对照 Layer 4 `confirmedConstraints` 做一次轻量核对（超时 `4000 ms`，发现明确冲突时最多触发 1 次定向修正；超时或异常时安全放行当前已验答复并记 `warn`）。

---

### 4.5 流式事件协议、审计落盘与前端计划卡片（覆盖 `FR-ORCH-08`、`IR-ORCH-01`、`DR-ORCH-01`）

<a id="plan-observability"></a>

1. **SSE 实时事件契约（复用 `ephemeral:<runId>:<seq>`，Go 代理零改动透传）**：
   - `intent.classified`：`{ primary_domain, secondary_domains, complexity, confidence, source, recommended_skills }`
   - `plan.created`：`{ plan_id, version, steps: [{ step_id, title, kind, role, depends_on, status }] }`
   - `plan.step.updated`：`{ plan_id, version, step_id, status, output_summary?, error_code?, duration_ms? }`
2. **持久化与审计（零新增 DDL）**：
   - `run.completed` / `run.failed` 持久事件载荷附加 `intent` 与 `task_plan` 终态摘要，保证前端刷新页面后仍可回看完整执行计划；
   - `agent.context_manifests.manifest` JSONB 扩展记录 `intent`、`taskPlanId`、`planStepCount`、`replanCount`、`prunedToolCount`、`exposedToolCount` 与 `criticAdjusted`，并同步记录至 Langfuse Trace Span。
3. **前端对话流展示（`frontend/src/components/conversations/`）**：
   - 在 `conversation-state.ts` 与 `use-conversation.ts` 接入 `intent.classified`、`plan.created`、`plan.step.updated` 事件解析，并从 `run.completed` 恢复持久化 `task_plan`；
   - 在 `conversation-thread.tsx` 助手思考链区域渲染轻量可折叠的 **「任务编排计划」卡片**：显示意图徽标、各步骤序号与状态图标（待执行 / 进行中 / 等待审批 / 已完成 / 已跳过 / 失败）、角色标签与单步耗时；纯 `direct` 问答不展示计划卡片，保持界面简洁。

---

## 5. 异常、风险与恢复

| 异常场景 | 可观察表现 | 系统处理与恢复边界 | 残余风险与缓解 |
| --- | --- | --- | --- |
| **轻量 LLM 意图分类超时或网关不可用** | 日志记 `warn(intent_llm_fallback)`，无用户报错 | 3 秒超时后自动回退第一级确定性规则路由，正常推进执行 | 复杂隐晦口语化表述的分类准确度短暂下降；保留规则关键词持续迭代与人工显式选 Skill 兜底 |
| **动态规划生成非法 JSON、成环或越权工具** | 计划校验失败，无计划卡片弹出 | `TaskOrchestrator` 拦截非法 DAG 并安全降级为单步 `tool_loop` 执行 | 复合任务降级为单循环 ReAct 后仍由工具步数硬顶保护 |
| **意图裁剪漏掉跨领域所需工具** | 模型表达需要其他能力或识别置信度偏低 | 仅在置信度 `>= 0.75` 时激进裁剪；中置信度保留常用跨领域只读检索与画布读取工具，避免误剪导致“巧妇难为无米之炊” | 需结合上线后工具命中率日志持续校准意图→工具映射表 |
| **写工具调用中途网络断开（状态未知）** | 工具监督器不盲目重试写操作 | 依赖 Go 侧确定性 `operation_id` / `idempotency_key` 与既有 `reconcileRunView` 核对机制；向用户诚实说明待核对或可安全重试 | 外部非幂等第三方依赖在 `ToolPolicy` 中保持只读限制 |
| **DAG 多步任务第 3 步失败或 HITL 审批被拒** | 步骤条清晰标红/标为已驳回，前 2 步保持已完成 | 保留前 2 步已落地成果；允许最多 1 次局部重规划，审批被拒直接终止扣费步骤并汇总已完成结果 | 不会回滚已自动同步的非计费画布节点（创作者可在画布直接撤销或继续编辑） |
| **恶意文档经跨步骤注入误导规划或偏好写入** | `<untrusted_project_evidence>` 隔离拦截 | 下游步骤仅传递脱敏摘要且保留不可信数据边界；偏好写入带可见一键撤销条 | 持续在黄金评测集中补充 Prompt Injection 对抗样本 |

---

## 6. 技术验证

本设计对应的产品验收条件见[PRD39 §5](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac)；具体实施任务与真库联验计划待立项（`Plan 待立项（待确认）`）。

| SRS ID | 设计章节或 DEC ID | 技术保证与验证条件 | 对应 PRD 或 Plan |
| --- | --- | --- | --- |
| `FR-ORCH-01`、`FR-ORCH-02` | §4.1 · `DEC-ORCH-01`、`DEC-ORCH-02` | 单测覆盖显式 Skill 优先、多域规则直达、轻量 LLM 兜底与超时降级、低置信度缺参触发澄清、以及 `searchSkills` 推荐 | [PRD39 AC-ORCH-01、AC-ORCH-02](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) · Plan 待立项 |
| `FR-ORCH-03`、`NFR-ORCH-01` | §4.2.1 · `DEC-ORCH-03` | 单测验证各意图域动态裁剪工具集显著缩减暴露数量，且永远是 `ToolPolicyService` 四重权限交集的子集，0 越权、0 静默扣费 | [PRD39 AC-ORCH-03](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) · Plan 待立项 |
| `FR-ORCH-04` | §4.2.2 · `DEC-ORCH-03` | 故障注入单测验证：只读工具瞬时超时最多退避重试 2 次并成功恢复；写工具遇到故障 0 自动重试；参数校验错返回结构化修复指引 | [PRD39 AC-ORCH-04](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) · Plan 待立项 |
| `FR-ORCH-05`、`NFR-ORCH-03` | §4.3.1～§4.3.2 · `DEC-ORCH-04` | 单测验证 `2..6` 步 DAG 无环校验、同层只读并发与写步串行栅栏、计费步挂起 HITL、非法 DAG 自动降级 `tool_loop` 及静态 `PipelineRegistry` 兼容转换 | [PRD39 AC-ORCH-05](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) · Plan 待立项 |
| `FR-ORCH-06` | §4.3.2 · `DEC-ORCH-04` | 故障注入集成测验证：可选步失败自动 `skipped` 不中断；必需步失败触发最多 1 次局部重规划且保留已完成成果；超限后诚实报告失败边界 | [PRD39 AC-ORCH-06](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) · Plan 待立项 |
| `FR-ORCH-07` | §4.4 · `DEC-ORCH-05` | 单测验证多步汇聚输出经 Critic Gate 与 `CitationVerifier` 检查，拦截漏答与伪造 `[E*]` 引用，超时安全放行 | [PRD39 AC-ORCH-07](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) · Plan 待立项 |
| `FR-ORCH-08`、`NFR-ORCH-02`、`NFR-ORCH-04`、`DR-ORCH-01`、`IR-ORCH-01` | §4.5 · `DEC-ORCH-06` | 前后端联测验证 `intent.classified`/`plan.created`/`plan.step.updated` 实时流与 `run.completed` 刷新回放、`agent.context_manifests` JSONB 零 DDL 落盘、以及规则/LLM 路由时延基准（待验证） | [PRD39 AC-ORCH-08](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) · Plan 待立项 |

[返回设计导航](00-设计导航.md) · [需求38](../requirement/38-Agent意图识别与工具调用及任务编排需求.md) · [PRD39](../prd/39-Agent意图识别与工具调用及任务编排.md) · [设计53 · 推理链路与 RAG 协同](53-Agent推理链路与工具调用及MCP与RAG协同设计.md)
