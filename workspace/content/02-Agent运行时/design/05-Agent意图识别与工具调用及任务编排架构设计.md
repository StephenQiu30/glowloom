---
owner: agent
status: draft
---

# Agent 意图识别与工具调用及任务编排架构设计

> **状态**：**2026-12-23 已由 [设计48 · Pi-Native 架构收口](01-Pi架构与技术选型设计.md#pi-native-core) 替代外置编排方案**（原 2026-12-11 设计的外置 `IntentRouterService`、正则工具硬裁剪、`TaskPlannerService`、`TaskOrchestratorService` 本地 DAG 与 `CriticGateService` 已决定物理移除，改由 Pi 原生有状态 `Agent` + 统一 `delegate` 工具 + Temporal 纯长任务边界承接；本页仅保留权限只收不放、资源预算硬顶与 A2A 远程审稿合同供对照，详见[调研32](../../../archive/legacy-docs/research/32-Pi官方源码与开源生态深度对照调研.md)与[Plan43 §Pi-Native 重构路线](../plan/01-Agent服务Pi架构重构执行计划.md#pi-native-rebuild)）。
> **关联文档**：[需求38 · Agent 意图识别与工具调用及任务编排需求](../requirement/05-Agent意图识别与工具调用及任务编排需求.md) · [PRD39 · Agent 意图识别与工具调用及任务编排](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [设计57 · Agent 模式视频媒体生产闭环与 Skill 运行时治理](06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md) · [设计48 · Agent 服务 Pi 架构与技术选型](01-Pi架构与技术选型设计.md) · [设计49 · 短剧领域 Agent 与六阶段工作流](../../07-短剧工作室与导演台/design/03-AI短剧制作三层Agent与六阶段Workflow设计.md) · [设计53 · Agent 推理链路与工具调用及 MCP 与项目取证](03-Agent推理链路与工具调用及MCP与RAG协同设计.md) · [设计55 · Agent 短期记忆与长期记忆架构设计](04-Agent短期记忆与长期记忆架构设计.md)

本设计承接需求38的意图、工具、DAG 与恢复规格，以及新增的四模块与主子 Agent 协作规格。感知、决策、记忆、执行是运行职责。意图路由、工具监督、任务编排和交付核验是这些模块内的能力。§4.9–§4.10 定义目标接口与调用方向，现有代码和迁移验收见 Plan48。

---

跨服务委派和工具调用沿用[项目 Agent 协作与协议规范](../../../PROJECT.md#agent-protocol-standards)，本设计维护项目角色、执行顺序与运行状态。

## 1. 设计目标、约束与对应规格

### 1.1 设计目标

1. **精准意图识别与复杂度分级**：在进入推理前明确区分纯问答、单域工具调用与跨多域复合任务，支持显式 Skill 优先、工作室短语精确匹配、确定性规则直达与轻量 LLM 语义兜底；对低置信度缺参写请求先澄清再执行，对简单问答零规划开销直出。
2. **工具调用“少而准、稳且可控”**：在既有动作与权限交集基础上按意图域动态裁剪暴露给模型的工具集合，避免工具 Schema 膨胀与误调；通过统一监督层实现只读瞬时失败退避重试、写操作幂等禁止盲重、校验错误结构化自修复与耗时观测。
3. **动态 DAG 与静态 Pipeline 统一编排内核**：将动态拆解的 `TaskPlan`（2～6 步有向无环图）与既有 `PipelineRegistry` 静态 SOP 收敛到同一套拓扑调度引擎，实现无依赖只读步并发、写步串行、计费步挂起 Temporal HITL，并在单步失败时保留已完成成果执行局部重试、可选降级或最多 1 次动态重规划。
4. **交付前质量把关与全链路实时可视**：多步任务收口前对照 L3 项目约定、已打开 `[E1]` 证据与用户子目标执行轻量自检，并通过既有 SSE 通道与 `agent.context_manifests` 实现零 DDL 的前端实时计划步骤条与事后排障审计。

### 1.2 对应需求规格与职责分工

| 规格来源 | 覆盖条目 | 本设计承接职责 | 协同专题设计 |
| --- | --- | --- | --- |
| [需求38](../requirement/05-Agent意图识别与工具调用及任务编排需求.md) | `FR-ORCH-01`～`16`、`NFR-ORCH-01`～`05`、`DR-ORCH-01`～`02`、`IR-ORCH-01` | 感知、决策、记忆与执行合同，主子 Agent 委派，意图与 Skill 路由，工具监督、DAG 恢复及可见状态 | 本设计为主设计 |
| [需求33](../requirement/01-Agent服务架构重构与技术选型需求.md) | `FR-AGV2-04`、`FR-AGV2-05`、`FR-AGV2-07` | 遵守既有 Pi ReAct、官方 MCP、分层许可检查与 Temporal HITL 审批契约 | [设计53](03-Agent推理链路与工具调用及MCP与RAG协同设计.md) · [设计54](02-AI运行时网关与Prisma数据层设计.md) |
| [需求34](../../07-短剧工作室与导演台/requirement/03-AI短剧制作多Agent编排需求.md) | 短剧三层角色与六阶段 SOP | 静态短剧阶段模板接入统一 `TaskOrchestratorService` 调度内核 | [设计49](../../07-短剧工作室与导演台/design/03-AI短剧制作三层Agent与六阶段Workflow设计.md) |
| [需求37](../requirement/04-Agent短期记忆与长期记忆需求.md) | L0–L3 记忆与 6 级冲突裁决 | 消费 L3 项目约定与个人偏好作为规划和 Critic 自检约束，将编排摘要写入 `context_manifests` | [设计55](04-Agent短期记忆与长期记忆架构设计.md) |

独立模块的交付范围与实施入口见下表。PRD39 承接跨模块旅程。

| 模块 | 主 PRD | 模块实施计划 |
| --- | --- | --- |
| 感知 | [PRD42](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-42) | [Plan49](../plan/04-Agent感知模块实施计划.md) |
| 决策 | [PRD43](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-43) | [Plan50](../plan/05-Agent决策模块与运行循环实施计划.md) |
| 记忆 | [PRD38](../prd/03-Agent短期记忆与长期记忆.md) | [Plan51](../plan/06-Agent记忆模块实施计划.md) |
| 执行 | [PRD44](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-44) | [Plan52](../plan/07-Agent执行模块与工具委派实施计划.md) |

### 1.3 不可违背的架构约束与未知项

1. **权限只收不放**　`NFR-ORCH-01` 约束分类、工具、宿主自动交付、委派和恢复。计费动作由创作者明确确认，Go Backend 验证且唯一记账。
2. **零新增业务库 DDL（`NFR-ORCH-04`）**：意图路由结果、任务计划与步骤执行轨迹复用 `agent.context_manifests.manifest` JSONB 与现有 `run.completed` / `run.failed` 持久事件，不新建数据库表。
3. **严格资源与成本硬顶（`NFR-ORCH-03`）**：`maxPlanSteps <= 6`、`maxReplans <= 1`、单步超时独立控制，全部步骤共享单次 Run 的 `maxTotalTurns` 与 `maxToolSteps` 总预算，杜绝无限循环。
4. **NestJS 5 层与 Temporal 沙箱边界**：运行模块在 `agent/src/modules/` 内按 §4.9 分工，优先收敛已有职责，遵循 kebab-case 角色后缀（`*.service.ts`、`*.types.ts`、`*.adapter.ts`），Temporal Workflow 文件严禁引入 NestJS/Prisma/HTTP 依赖。
5. **待确认与待验证事项**：
   - `OPEN-ORCH-01`（待确认）：多步非计费写入计划是默认自动推进并实时展示步骤条（建议），还是执行前暂停等待用户确认计划。
   - `OPEN-ORCH-02`（待确认）：低置信度反问澄清阈值（建议 `0.55`）。
   - `NFR-ORCH-02`（待验证）：规则路由 P95 `<= 20 ms`、LLM 意图兜底 P95 `<= 800 ms`、计划生成 P95 `<= 2500 ms` 需上线实测校准。

---

## 2. 关键场景与流程

### 2.1 四个运行模块的协作

```mermaid
flowchart LR
  Start["产品入口 · Go 准入"] --> Main["主 Agent · 持有 Run 和目标"]
  Main --> Perception["感知 · 当前输入与证据"]
  Main --> Memory["记忆 · 按范围读写"]
  Perception --> Decision["决策 · 澄清 / 直答 / 选择行动"]
  Memory --> Decision
  Decision -->|"澄清或直答"| Result["汇总 · 回执 / 证据 / 缺口"]
  Decision -->|"步骤或委派"| Execution["执行 · 校验 / 调度 / 审批 / 回执"]
  Execution -->|"有界子任务"| Agent["工具调用 Agent / 领域专家"]
  Agent -->|"提出获准调用"| Execution
  Execution -->|"MCP / gRPC"| Domain["业务服务 · 权限 / 命令 / 回执"]
  Domain --> Execution
  Execution -->|"步骤结果回流"| Main
  Main --> Result
```

### 2.2 跨域任务的端到端交接

创作者要求核查第 1～3 集的银戒伏笔、把线索写入画布，并保存分镜表格偏好。

1. Go 准入后，主 Agent 用感知模块核对分集和画布引用，用记忆模块读取有权访问的项目约定和个人偏好。决策模块产出「取证 → 写画布」和独立的偏好更新步骤。缺少必需目标时先澄清。
2. 主 Agent 通过执行模块委派连戏专家核查设定。专家通过统一执行接口读取经过 Go 复核的来源并返回引用和冲突点。需要根据结果选择画布命令和修复入参时，再委派工具调用 Agent。执行模块向 Canvas MCP 发起受控调用，并领取领域写入回执。
3. 偏好更新按记忆合同校验作用域与来源，经执行模块启用同一类写入保护。仅无依赖只读步可并发，写动作按现有约束串行执行。主 Agent 汇总时核对引用、节点回执和偏好写入结果，向前端报告同一 Run 的已完成、待核实或未完成项。

---

## 3. 备选方案与取舍

以下关键架构决定以稳定 `DEC-ORCH-*` 编号登记，统一约束 `agent/`、`backend/` 与 `frontend/` 实施：

| 决策 ID | 主题 | 采纳方案 | 淘汰方案与放弃理由 | 复评条件 |
| --- | --- | --- | --- | --- |
| `DEC-ORCH-01` | **意图识别实现策略** | **两级路由：显式选择/精确短语 > 零延迟确定性规则（高置信直达） > 网关轻量 LLM 结构化分类（`reasoningEffort: 'none'`，3 秒超时自动降级规则）** | ① 纯规则正则路由：无法应对自然语言同义表达与复杂复合意图；② 所有请求强制调用大模型分类：给简单问答增加不必要的延迟和计费成本 | 网关推出亚 100ms 专用端侧/轻量分类模型时可放宽 LLM 触发比例 |
| `DEC-ORCH-02` | **三档复杂度执行分级** | **按复杂度分流为 `direct`（零规划直答）、`tool_loop`（单域 ReAct）、`planned_dag`（2～6 步结构化 DAG 编排）** | 对全部请求一律先跑 Planner + 多步 DAG：导致“改一句台词”这类轻量交互多花 2～3 次额外 LLM 调用，严重劣化响应速度 | 无；分级执行是延迟与复杂任务能力的最佳平衡点 |
| `DEC-ORCH-03` | **动态工具裁剪与监督策略** | **在动作与权限交集内按意图域裁剪暴露工具集；监督器对只读瞬时错误最多退避重试 2 次，写操作严禁盲重且强制幂等键，校验错误返回结构化自修复提示** | ① 全量暴露所有工具：工具 Schema 占满上下文窗口并诱发跨领域误调；② 对写工具也自动重试：可能造成重复写入或非幂等副作用 | 当 MCP 工具总数超过 100 个时，在意图域裁剪内进一步叠加本地工具候选排序 |
| `DEC-ORCH-04` | **DAG 动态编排与静态 Pipeline 收口** | **新建 `TaskOrchestratorService` 统一承接动态 `TaskPlan` 与既有 `PipelineRegistry` 静态阶段模板；限制 `maxPlanSteps <= 6`、`maxReplans <= 1`** | ① 允许自治 Agent 无限自发创建子任务和递归委派：Token 成本与执行时间不可控；② 静态 `PipelineRegistry` 与动态编排双轨并行：重复维护审批、重试与状态事件 | 长剧整季（>30 集）离线批处理应继续交由 Temporal 长时工作流而非单次对话 DAG |
| `DEC-ORCH-05` | **交付前质量自检（Critic Gate）** | **仅对 `planned_dag`（及显式审稿）启用轻量 Critic 自检（核对子目标覆盖、L3 硬约束、衔接 `CitationVerifier`），最多 1 次定向修正，超时安全放行** | 每轮对话都跑重型反思模型：成本翻倍且拖慢普通对话首字与尾字时间 | 线上观测到单域复杂工具循环幻觉率偏高时可扩展至指定高风险单域 |
| `DEC-ORCH-06` | **计划可视化与持久化契约** | **零新增 DDL：实时状态走既有 `ephemeral:*` SSE（`intent.classified` / `plan.created` / `plan.step.updated`），终态沉淀至 `run.completed` 与 `agent.context_manifests`** | 为任务计划新建 PostgreSQL 专表：增加 Schema 迁移复杂度，而单次 Run 内的计划状态本质上与运行事件与装配清单同生命周期 | 仅当未来支持跨天人工编辑并反复断点续跑同一份可复用计划文档时再评估独立建表 |

---

## 4. 详细设计

### 4.1 两级意图识别与 Skill 推荐（覆盖 `FR-ORCH-01`、`FR-ORCH-02`）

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

1. **显式方法选择**　先依据当前用户指令排除禁用动作。显式指定领域包或内置方法时，优先采用相应方法。匹配唯一工作室短语仅用于选择候选。
2. **第一级确定性规则路由（`source: 'rule'`，耗时 `< 5 ms`）**：
   - 扫描多域特征词集合（例如画布信号：`画布|节点|思维导图|线索板|排版|连线`；取证信号：`核查|连戏|伏笔|第X集|矛盾|引用|查一下`；记忆信号：`记住|以后都|偏好|忘掉之前`；媒体计费信号：`生成图片|生成视频|配音|出图|渲染`；剧本创作信号：`剧本|分场|分镜|台词|改写|大纲`）。
   - 若命中 **≥ 2 个不同动作域** 且存在明显先后/并列连接词（如“先…再…”“同时”“顺便”“然后”），直接判定 `primaryDomain = 'composite_workflow'`、`complexity = 'planned_dag'`。
   - 若为纯概念问答、寒暄或仅需文本改写且无项目取证/画布/媒体信号，判定 `qa_chat`、`complexity = 'direct'`。
   - 若高置信度（`confidence >= 0.80`）直接返回，跳过 LLM 调用。
3. **第二级网关轻量 LLM 分类兜底（`source: 'llm'`）**：
   - 当规则置信度 `< 0.80` 且配置了 `GatewayOrchestratorService` 时，以 `reasoningEffort: 'none'`、`temperature: 0`、`timeoutMs: 3000` 调用轻量模型输出严格 Zod 校验 JSON；
   - 若存在 `missingSlots` 且 `confidence < 0.55`（阈值见 `OPEN-ORCH-02`）且意图涉及写/生成动作，置 `needsClarification = true` 并给出单句聚焦反问；
   - 超时、解析失败或网关异常时使用确定性规则。目标、动作或授权不能确定时只读或澄清。
4. **Skill 推荐**：未显式锁定且需要推荐时，rankSkills 对当前可用目录的名称、标题、说明和触发词做本地匹配。只返回得分为正的前 3 项。

---

### 4.2 意图驱动的工具调用编排与监督器（覆盖 `FR-ORCH-03`、`FR-ORCH-04`）

<a id="action-boundary"></a>

#### 先定动作上限，再做相关性筛选

**DEC-ORCH-14（评审稿）**　承接 FR-ORCH-17、18。[相同输入的对照](../../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#glowloom-execution-review)表明仅在普通对话裁剪工具会漏掉显式方法和工作流。每次运行先区分用户原话、被引用内容、目标和禁令，再由领域选择实现。此处描述内部判断依据，沿用已有请求和快照，不新增对外请求字段。

| 检查时点 | 负责方与必要输入 | 拒绝或收窄时 |
| --- | --- | --- |
| 受理 | Backend 固定操作者、作用域、目标和授权版本。Agent 保留原始用户指令，区分参考、修改对象、预期产物、排除项、停止点 | 用户说只解释时，引用内容中的生成指令无效。目标不清仅询问阻塞项。权限不足与语义不清分别反馈 |
| 计划和工具装配 | 主 Agent 选择直答、单循环、固定流程或有限 DAG。对每步核对[能力交集](03-Agent推理链路与工具调用及MCP与RAG协同设计.md#skill-execution-contract)，分别产出允许动作和模型可见工具 | 显式 Skill 只优先选择方法。计划比单角色可见更多相关工具时，二者仍受同一动作上限。专业角色只能继承更小范围 |
| 执行前 | 受信宿主针对每个完整调用、自动保存、子任务、重规划和恢复重查执行修订、停止状态、目标、工具效果、预算与决定 | 明确禁止的调用不得触达执行器。旧产物要求与新禁令冲突时停止相应义务，不能为了满足交付检查而写入。没有获准的替代路径就报告缺项 |
| 业务提交 | Backend 或 Canvas 根据当前权限、对象修订、请求摘要和原决定再次检查 | 同键异参拒绝，同键同参读回。冲突保留候选。不可确认与已拒绝分开处理 |

**指令竞争。** 沿用同会话单活跃运行。第一步提供停止、回查、修改后再提交。若后续支持运行中改令，控制请求必须指向原 Run 和预期执行修订。受理后先停发受影响步骤，再在安全步骤边界处理。已提交步骤保留原回执，未提交旧清单按业务决定失效。过期指令不能替代较新决定。不能用第二个活跃 Run 抢写目标。

<a id="tool-orchestrator"></a>

现有路由与工具装配按下表核对可用范围。工具名以实际服务声明为准。

#### 4.2.1 意图域工具裁剪矩阵

| 意图域 | 动作允许时的候选能力 | 进一步限制 |
| --- | --- | --- |
| `qa_chat`（`direct`） | 回答所需的最少资料 | 纯问答不改偏好、画布或媒体。另有明确记忆请求才进入偏好步骤 |
| `knowledge_research` | `search_and_verify_project_knowledge`、`search_project_evidence`、`read_project_evidence`、只读剧本/主体查询 | 裁剪画布写工具与计费提案 |
| `canvas_design` | `canvas_read_guide`、`canvas_inspect`、`canvas_create_scene`、`canvas_patch_nodes`、`canvas_delete_elements`、`media_list`、`search_and_verify_project_knowledge` | 裁剪计费提案与非画布域写工具 |
| `script_creation` | 剧本/分集读取、项目证据检索、草稿写回工具、记忆偏好工具 | 裁剪无关媒体与画布删改工具 |
| `media_generation` | 媒体/主体资产查询、报价与 HITL 提案工具（`operation_quote` / `operation_propose` / `operation_batch_quote`） | 保持 `operation_confirm` 严禁模型直调 |
| `memory_preference` | `remember_user_preference`、`forget_user_preference` | 裁剪项目查询、画布与媒体工具 |
| `composite_workflow` | 按每个 DAG 步骤的 `allowed_tools` 独立授予该步最小工具集 | 跨步骤零泄露无关工具 |

> 分类结果仅提供候选。意图不明确、工具发现失败或模型降级时，仍要执行本轮禁令、实时授权与审批限制。

#### 4.2.2 工具执行监督器（`wrapSupervisedTool`）

对每一次工具执行实施统一分级防护：

1. **错误分类**：
   - `validation_error`（Zod/参数错误或 Canvas MCP 返回 `{ errors: [...] }`）：返回结构化修复提示（列出缺失/非法字段与规范样例），引导模型下一步自修复，不计入网络故障熔断。
   - `transient_error`（网络超时、`429`/`502`/`503`）：仅对获准重放的只读工具执行有界退避。默认最多重发两次，间隔 300 ms、900 ms。写入、收费、审批确认及读写属性未知的工具均不得自动重发。
   - `conflict_error`（如 `revision_conflict` / `canvas_context_changed`）：交由既有 `canvas-bridge` 修订自动重基与熔断保护，超过阈值引导先 `canvas_inspect`。
   - `permission_or_billing_error`：立即透传不可恢复错误或转交 Temporal HITL 审批。
2. **观测回传**：每次工具执行记录 `{ toolName, effect, durationMs, retryCount, errorCategory }` 并同步上报 Langfuse Span 与 `tool.completed` SSE 载荷。

---

**工具回放合同**。沿用 [MCP 与 Pi 基线](../../../PROJECT.md#agent-protocol-standards) 和 Go 的 v1 能力描述。工具获准调用后，[工具策略](../../../../agent/src/modules/tool-calling/tool-policy.service.ts)再检查 `effect` 与 `replay`。内部旧版只读工具未声明回放属性时沿用原策略。外部 MCP 的 `readOnlyHint` 只参与只读准入，默认串行、单次调用。仅受信注册文件中对应项目的 `servers[].tools[].replay` 为 `safe` 或 `idempotent` 时才可开启安全读重试。显式 `unsafe` 优先。修改配置会改变绑定摘要，已受理的任务须复核绑定。旧版本严格校验注册文件，回退时先移除新增的可选字段。

[运行装配](../../../../agent/src/modules/mcp/run-tools.service.ts)按 Run 包装一次 MCP 调用。Pi、专家委派和会话计划共用可重放读的判据。工具重发前复核取消、实时授权和持久预算，失败后停止派发。领域降级及证据处理只接收最终结果，观测故障不触发重发。Temporal 的计划调度仍只放行冻结的步骤。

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

### 4.6 服务调用顺序与领域能力边界

<a id="service-order-and-capability-boundary"></a>

Go Agent 应用层指 Backend 的准入与业务组合代码。TypeScript Agent 独立组织会话与执行。Backend 在本服务内绑定领域接口，跨 Canvas 使用 gRPC。Agent 画布动作使用专门授权的 Canvas MCP。详见[各服务的职责](01-Pi架构与技术选型设计.md#agent-service-owners)。

| 顺序 | 服务/模块 | 唯一职责 | 目标依赖与合同 |
| --- | --- | --- | --- |
| 1. 请求准入 | 前端 → Go Agent HTTP 边界 | 建立 Run、确认当前用户/项目/角色/授权并提供事件订阅入口 | 请求身份和资源范围以 Go 为准；前端不直接调用 Agent 私有运行时或业务数据库 |
| 2. Runtime 控制 | Go Agent → AgentRuntime gRPC StartRun | 创建 Agent Run，将已经过边界校验的运行身份、输入和资源快照交给 Agent | 用有版本的结构化 DTO 代替无版本 map/JSON 作为长期合同；保留现有 v1 兼容读取 |
| 3. Agent 执行内核 | 主 Agent → 感知、记忆与决策模块 | 整理当前输入和记忆，选择澄清、直答或有界行动 | 通用内核只依赖意图/能力描述和端口，不依赖具体 Go 领域、工具名分支或业务数据模型 |
| 4. 工作流执行 | direct、tool_loop 或 planned_dag | 短任务在宿主执行。长计划持久等待，确定性选择就绪步骤 | Workflow 仅调度。Activity 与持租约的执行者交接，外部 I/O 不进入 Workflow |
| 5. 能力调用 | 执行模块 → Business MCP / Canvas MCP，按需由工具调用 Agent 提出调用 | 按最小授权能力执行只读、写入或计费操作 | 工具合同含 capability ID、合同版本、effect、输入/输出 schema 和 operation identity；MCP 是能力调用协议，不是权限真源 |
| 6. 业务事实与副作用 | Backend 项目、模型、媒体等领域或独立 Canvas | 目标域校验权限、修订、请求摘要与幂等，事务内保存原回执 | 组合代码不跨域直读私表。只有 Backend 处理账务。Canvas 在文档事务内确认变更 |
| 7. 结果回传 | Agent Run Event → Go SSE Proxy → 前端 | 推送意图、计划、步骤状态、审批等待与终态 | 临时进度事件可丢后重建；终态、持久步骤状态和 owner 回执可按 run_id 回读 |

gRPC 管理 Run、授权上下文与模型/计费控制；MCP 暴露模型可调用的业务能力；SSE 传递用户可见进度。三者有明确职责，不合并成一个万能 JSON 接口。账务仍由 Go 的已批准业务合同完成，Agent 仅持有执行状态与回执引用。

**当前耦合判断**：

| 耦合点 | 当前等级 | 原因 | 目标 |
| --- | --- | --- | --- |
| Agent Session 与业务域 | 高 | 大型 SessionService 同时协调意图、上下文、项目查询、Skill、工具、审批和 DAG；领域枚举与路由规则分散硬编码 | 按 §4.9 建立四个运行模块，Session 保留 Run 生命周期，产品能力按合同注册 |
| Go Agent 应用边界与业务域 | 中高的集中扇出 | wiring/tools 集中构造多个业务服务、读取多个领域数据并用 tool-name switch 分发；这是集中集成点，不是业务域间网状依赖 | 组合根只依赖领域 owner 的窄端口；逐域迁移，禁止 Agent 边界直接 SQL 和拥有者规则复制 |
| gRPC/MCP 内部合同 | 中 | 部分运行输入/快照依赖 bytes JSON 或 map，字段与语义需要跨语言共同推断 | 结构化、带版本的请求/响应/错误和能力描述，提供兼容迁移 |
| planned_dag 与进程内状态 | 高 | 当前 TaskOrchestrator 在进程内持有 plan 与 stepOutputs；Worker 重启后无法以此对象恢复 | Temporal History 持久驱动长 DAG，每个副作用用领域幂等回执保护 |
| Go 鉴权、预算与扣费 | 低到中 | 有明确 Go owner 与 gRPC/MCP 边界，但 Agent workflow 需要避免误把 tool descriptor 当授权或计费事实 | 保持 Go 唯一裁决，只允许 Agent 缩小工具候选并携带回执引用 |

### 4.7 Domain-owned 能力注册与版本化执行合同

**DEC-ORCH-07：能力由领域声明，Agent 负责组合。** 每个领域 owner 声明能力描述与端口实现；描述至少包含 capability_id、contract_version、可用角色/场景、数据范围、effect（read/write/billable）、输入和输出 schema、超时与重试类别。Skill 负责提供方法和提示，不拥有权限或事务。Agent Catalog 在 Run 开始时形成有版本的能力快照，Run 内冻结版本；变更不影响在途 Run。

调用方向如下：

1. Agent 从已授权 Capability Catalog 筛选本次允许的能力，意图/计划只可进一步收窄，不可扩大授权。
2. Tool Runner 校验版本、schema、effect 与预算，再通过 MCP/gRPC adapter 调用 Go capability endpoint。
3. Go Agent 组合根根据 capability_id 路由到领域 owner 暴露的 query/command port；领域 owner 再做实时授权、目标 revision、业务校验与本域事务。
4. 写入端收到稳定 operation_key；重复请求返回原 operation receipt。计费仍走原 Go 计价/冻结/审批/结算合同，不能因 Agent 重放生成第二笔账务。
5. 返回类型使用结构化结果或错误码；跨步骤大型内容存于其 owner 的原生存储，Agent/Workflow 传输摘要和稳定引用。

**业务 MCP 的兼容边界**。沿用项目 MCP 2025-11-25、Streamable HTTP、TypeScript SDK 1.32.2 与 Go SDK v1.8.0。Go 在工具列表的 `_meta["glowloom.dev/capability"]` 声明能力名、合同版本、效果和重放策略。角色与输入仍使用原 roles 和 inputSchema。Agent 固定已发现的 v1 声明并随请求回传，Go 在执行前逐字段比对。声明缺失沿旧路径，出现未知字段、版本漂移或效果不符则拒绝。声明不授予权限。

对 planned_dag 的业务写工具，Agent 按计划 ID、版本、步骤 ID、工具名和该工具在步骤内的调用序号计算 SHA-256，通过 `_meta["glowloom.dev/operation-key"]` 传递。Go 优先兼容原业务 operationId，否则以 Run、能力和版本限定调用标识。参数摘要独立检查。该序号只适合恢复相同调用顺序，不能据此重新规划或重跑未知写入。完整恢复仍需持久化已派发的操作标识、参数摘要与 owner 回执引用。

**Go 模块内的依赖规则**：Agent application/composition root 可以依赖 Canvas、Script、Media 等领域公开的应用接口来装配 provider，但不得直接构造 Postgres Store、拼原始 SQL、调用领域私有适配器或复制权限判断。各业务领域不得反向依赖 Agent。注册可以静态完成，避免为了“插件化”引入无必要的动态加载框架。

**Agent 模块内的依赖规则**：IntentRouter 输出任务类别和所需能力标签，不维护每个业务工具的硬编码表；Tool Catalog 过滤声明式 descriptors；TaskOrchestrator 只操作通用步骤类型和 TaskStepRunner；SessionService 作为薄的用例入口，不再承载完整执行策略。Go 边界以 capability ID/contract version 路由，不维护平行的业务含义。

### 4.8 planned_dag 的持久执行与恢复（DEC-ORCH-08）

<a id="durable-dag-execution"></a>

1. **路径分层**　即时答复和短循环可在宿主结束。无论起点是单步、显式方法还是复合计划，遇到跨进程审批或需要持久接续时，按原运行将等待交给对应工作流。仅查看已受理原单无需再建长流程。
2. **持久化边界**：Workflow 输入冻结 run_id、plan_id/version、调用者与 scope 身份、能力版本快照、总预算及有限步数。Temporal History 记录步骤转换、Activity 结果、重规划版本和 HITL 信号。输出只保存裁剪后的摘要或结果引用，不保存大段原文、密钥或敏感快照；现有 Run event/context manifest 继续作为界面与审计读模型，不承担 Activity 副作用的唯一去重职责。
3. **操作身份**　首次派发前持久记录原逻辑操作与主体、目标、输入摘要、调用和合同版本的对应关系。同一步内多个写入分别标识。重规划换了步骤号、版本或执行者时，未改变的业务动作仍沿用原身份。缺少幂等和查证能力的写入不得自动重发。
4. **重启恢复**：Worker 退出后由 Temporal 重放确定性 Workflow 历史；已成功 Activity 读取原结果，下一个未完成步骤继续执行。模型生成、MCP、数据库读写和所有非确定性行为只能在 Activity 中完成，不能写入 Workflow 主逻辑。
5. **审批挂起**：计费 Activity 返回等待确认状态后 Workflow 等待由 Go 验证的审批信号；拒绝、撤权、报价过期或 Run 取消后，停止尚未执行步骤并生成部分完成摘要。审批恢复时重用冻结报价与原 operation identity。
6. **版本兼容**：Workflow 和 Capability Contract 均冻结版本；历史执行继续使用其历史兼容实现，新增版本只影响新 Run。Temporal 保留期、Activity 重试策略、payload 尺寸和 Workflow 数量在 Plan48 的隔离验证阶段确认。

**只读计划接入边界**。运行时的 `startReadPlan` 采用 `stage-dag/{runId}/{planId}/{version}` 标识工作流。相同身份必须匹配已冻结的项目、节点顺序、依赖、Skill 标识和能力声明摘要。运行中重投连接原执行，完成后读取原结果。每次最多六个节点，只接受明确标记为安全或幂等的 v1 读取。Worker 注册的读取函数按 Run 回源校验授权与资源版本，向下游传结果引用。History 不接收原文和业务异常详情。该入口用于只读联验。启用 Temporal 的常规计划通过独立的 `sessionPlanWorkflow` 调度。

<a id="session-release-contract"></a>

> 以下为原调度方案的历史记录。当前静态计划由[会话计划服务](../../../../agent/src/modules/session/session-plan.service.ts)冻结步骤和能力摘要，[检查点仓储](../../../../agent/src/modules/session/plan-checkpoint.repository.ts)按租约与版本保存输出。[会话恢复服务](../../../../agent/src/modules/session/session-recovery.service.ts)接管过期租约，复用已完成步骤的结果。验收见[真实数据库测试](../../../../agent/tests/canvas-skill-runtime.test.ts)。

**会话执行边界。** 启用 Temporal 时，`sessionPlanWorkflow` 唯一决定可放行步骤。Activity 核验冻结摘要、放行并等待结果，持有效租约的 Session 执行 Pi 与实际工具。Session 不再独立选择另一批就绪步骤。只读可并行，同目标写入串行。无 Temporal 的本地调度只能在准入时选定。禁止故障时切换调度者重放在途写入。每次最多六个技术步骤，与制作阶段数及镜头数分别计量。

**持久步骤领取。** 沿用 [Temporal TypeScript SDK](https://github.com/temporalio/sdk-typescript) 的 Workflow、Activity 与 Worker，仓库锁定 1.28.0。项目在既有计划检查点上增加以下约束，工作流名称、输入摘要、Activity 参数、事件及业务幂等键保持原合同。

1. [工作流](https://github.com/StephenQiu30/glowloom/blob/c231dcd38aa1744f23ada472d397edd4d9be342e/agent/src/modules/orchestration/temporal/workflows/stage-dag.workflow.ts)按冻结依赖放行，Activity 校验项目、运行、计划、版本、步骤及能力摘要，只将已放行的槽位从 `pending` 改为 `ready`。旧版本不能放行新计划的步骤。
2. [会话](../../../../agent/src/modules/session/session-plan.service.ts)只读取当次租约下当前版本的 `ready` 标识。[执行器](../../../../agent/src/modules/orchestration/task-orchestrator.service.ts)验证身份、依赖和只读并行条件，不能自行补齐同层的其他步骤。领取在 [检查点事务](../../../../agent/src/modules/session/plan-checkpoint.repository.ts)中核对数据库时间、租约和原状态后完成。结果与操作回执仍归原步骤。
3. 步骤重复、未知、依赖不满足或读写混发时拒绝整次放行。工作流终止、换主或重规划后，旧领取失败。只读步骤失败可按原规则有限重规划，未知写入先向业务所有者查原操作。回退先暂停新长计划，由兼容 Worker 处理原历史，禁止切到本地重新执行。

**工具及方法兼容。** [本轮动作限制](../../../../agent/src/modules/tool-calling/media-turn.policy.ts)先按创作者原话收紧，再与授权工具、冻结方法和执行角色求交。审批和计费确认由宿主交给 Go。方法显式空清单保持为空。历史快照只有在原包可校验时才能恢复省略声明的语义。Go 目录保留已发布后停用的同名占位，Agent 拒绝被撤销或摘要不符的包，禁止回退到低优先级同名方法。恢复前重新核验当前授权。[MCP 及媒体合同](06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#media-result-reference)。

```mermaid
sequenceDiagram
  participant S as Session
  participant P as PostgreSQL
  participant T as Temporal
  participant A as Activity
  participant G as Go 业务服务
  S->>P: 冻结计划并记录 plan.created
  S->>T: 按 Run 和计划版本启动或连接
  T->>A: 选择依赖已满足的步骤
  A->>P: 校验冻结摘要并放行步骤
  S->>P: 持租约认领步骤并登记写操作
  S->>G: 携带原操作键执行
  alt 响应丢失
    S->>G: 按原调用与输入摘要查询回执
  end
  S->>P: 保存回执、步骤结果与进度事件
  A->>P: 读取执行结果与回执引用
  A-->>T: 返回已核实结果、等待或待核状态
```

私有表 `agent.plan_steps` 保留定义、顺序、能力摘要、完整步骤输出和操作标识。上线前核对现有库、角色权限与 [Agent schema](../../../../backend/db/schema/18-agent-runtime.sql)。发现结构缺口先评审，运行时不补表。恢复须核对会话版本、取消指令、能力和租约。已完成步骤从私有记录回读，展示摘要不能作为执行输入。审批移交与等待事件同事务提交，后续由原审批工作流处理。普通执行中断后只查询原回执，单个工具完成不足以证明整个步骤完成。未知结果停止自动执行。

**原操作核对与部分交付**。[会话恢复](../../../../agent/src/modules/session/session-recovery.service.ts)先尝试从可恢复的步骤边界继续。无法续跑时，在事务外每批并发查询最多四条原回执，单条缺失仍保存同批其他已确认结果。[检查点仓储](../../../../agent/src/modules/session/plan-checkpoint.repository.ts)在过期租约和运行状态保护下核对操作键、调用身份、输入摘要、工具名和合同版本。检查点只追加已核实的回执引用。普通 Pi 写入缺少完整步骤输出时，即使查到回执也不能直接重放或将整步判为成功。

失败或取消且已有成果或待核实写入时，原终态事务同时保存助手消息、计划进度与 `partial_delivery`。该可选字段含已确认写入数 `confirmed_writes`、待核实数 `unconfirmed_writes` 和已完成步骤 ID 列表 `completed_steps`。恢复时只复用已公开的步骤摘要。原始输出、输入摘要和回执标识留在私有检查点。存在写入记录的失败或取消任务禁止通过 `retry_of_run_id` 整轮重发。普通只读失败仍允许重试。该扩展沿用现有终态、消息与事件协议，旧客户端可继续读取助手消息。

**会话与委派约束**。会话在执行前按步骤、专家角色、Skill 和已发现能力求交集。检索、审阅和推理仅允许读取。项目取证须在当前步骤打开原文或取得经核验的检索结果，并匹配当前 Run 登记的引用。专家完成事件在结果核验后发出。活跃 Worker 续租、预留模型或工具额度、记录执行进度、移交审批和提交终态时，数据库同时检查持有者、运行状态和租约有效期。已移交的等待事件改以原审批工作流和等待状态校验。

**输入失效的回执**　已读范围用 `input_observation` 记录种类与数量，失败用 `input_issue` 说明输入种类和问题，不回传原文、临时地址或底层异常。`missing`、`changed`、`invalid` 引导重新选择，`denied` 要求先核对访问权限，仅 `timeout` 和 `unavailable` 提供重试。审阅期间撤权，写回前仍须由业务入口再次拒绝。对已被拒绝的原样读取停止重复调用，修正输入后重新校验。只读查询原任务进度按原回执进行。

### 4.9 感知、决策、记忆、执行模块

<a id="agent-module-design"></a>

**DEC-ORCH-09** 由主 Agent 组合四个独立模块。Session 层接收请求、加载 Run、调用主 Agent 并发送事件。各模块暴露按职责定义的接口，Agent 角色共用执行政策与持久状态合同。首期保存在现有 Agent 服务内，按下表复用已有实现。

| 模块 | 接收并产出 | 拥有的规则与状态 | 当前实现迁移 |
| --- | --- | --- | --- |
| 感知 | 接收已准入输入、选区、附件引用和获准的当前证据，返回带来源、版本、缺项的观察结果 | 输入规范化、目标引用解析、证据来源和不可信数据标记。需要补充证据时返回证据缺项或发出受权只读请求 | 收口 Session 的上下文输入装配与 项目证据整理，沿用设计53的授权回源 |
| 决策 | 接收目标、观察结果、记忆快照、能力目录和剩余预算，返回澄清、直答、调用、委派、计划或停止 | 路由、模式选择、规划、结果反馈后的有界重规划。输出行动建议与约束，执行结果由执行模块确认 | 复用 IntentRouter、TaskPlan 生成和 Pi 推理能力，将调度和外部副作用移出决策 |
| 记忆 | 接收主体、项目、会话和目标范围，返回带范围及版本的快照。接收明确的写入请求，返回变更结果 | L0–L3 记忆来源、冲突裁决、压缩、保留和更新规则按设计55。写入按 §4.10 检查，失败回传原状态 | 收口 Session 中的记忆装配，复用 ContextMemoryRepository、Compactor 和现有读写合同 |
| 执行 | 接收已校验行动、允许能力、预算、取消信号和 operation identity，返回状态、结果、证据或回执 | 工具校验、受限委派、DAG 调度、审批、幂等对账、错误与恢复。Go owner 提供业务写入和账务回执 | 复用 ToolPolicy、Pi 工具装配、MCP、HITL 和 TaskOrchestrator 调度部分。按 §4.8 接入长 DAG |

模块通过结构化结果和装配入口协作。Run 固定目标、计划/合同版本与能力候选，执行时复核当前权限。决策只消费观察、记忆和回执，执行只消费显式行动，反馈回到主 Agent 决定是否继续。感知与记忆的查询使用各自受控读接口，统一沿用 Go 数据权限，领域写操作和由模型发起的工具调用经过执行模块。各模块独立校验输入、错误与输出，采用同一 Run 关联标识。子任务只收到被分配的证据引用和工作上下文。

**统一收尾。** 逐场分镜、画布流程、普通答复及审批移交均返回可见成果、缺项、停止原因、用量与回执引用。先按执行修订条件写入公开结果及事件，再由记忆模块判定是否允许保存偏好或摘要。审批等待只记录等待，已提交只记录原任务。摘要生成和评测失败可补办，不能触发业务重做。[切换与验收](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-cutover)。

### 4.10 主 Agent、工具调用 Agent 与领域能力

<a id="agent-delegation-design"></a>

**DEC-ORCH-10** 主 Agent 持有用户目标、计划、共享预算与最终交付。领域专家负责需要领域判断的子任务。工具调用 Agent 负责在受限能力集合内选择工具、组织或修复参数、解释结构化故障。三类角色复用 Pi 宿主，角色通过现有装配入口注册。

| 场景 | 路径 |
| --- | --- |
| 工具与入参已明确 | 主 Agent 或专家提交结构化命令，执行模块直接调用目标能力 |
| 需要从多个工具选择、组合读取或处理参数校验失败 | 主 Agent 委派工具调用 Agent。子 Agent 在本步骤的许可、次数和截止时间内提出调用，执行模块校验后经 MCP 或 gRPC 执行 |
| 需要独立领域判断 | 按现有 Pi 委派合同调用领域专家。Skill 提供方法和输出约束，工具调用遵循同一执行接口 |
| 确定性业务操作 | 画布、剧本、媒体、目录、身份、账务等服务以 owner 能力注册或受权控制接口接入，执行实时 ACL、事务、幂等与账务规则 |

委派请求至少包含 Run/步骤标识、子目标、可用能力及版本、允许读取的来源、共享预算、截止时间与取消信号。子 Agent 返回完成状态、结果引用、证据或 owner 回执，以及剩余缺口。首批由主 Agent 单层委派，子 Agent 只能在本任务内提出工具调用，子步骤预算从同一 Run 扣减。工具候选取 Run、角色、Skill、步骤与实时权限的交集。审批由 Go 决定，取消停止后续动作，已受理的副作用按原回执核对。失败时主 Agent 根据结构化结果澄清、回传缺口或按已有约束重规划。

### 4.11 Agent Loop 的状态、反馈与终止

<a id="agent-loop"></a>

**DEC-ORCH-11** 由主 Agent 驱动一轮 Run 的外层循环，Session 保留准入、事件发布和生命周期入口。Agent Loop 通过四模块合同推进。Pi 继续持有模型与工具结果之间的 ReAct 内循环，见[设计53 的步进合同](03-Agent推理链路与工具调用及MCP与RAG协同设计.md#react-step-loop)。DAG 调度属于执行模块，每个计划步可直接调用或在明确的步预算内使用 Pi ReAct。

```mermaid
flowchart TD
  A["Go 准入并建立 Run"] --> B["感知输入并读取获准记忆"]
  B --> C["决策：澄清 / 直答 / 行动 / 委派 / DAG"]
  C -->|"澄清 / 直答"| G["汇总并记录终态"]
  C -->|"行动 / 委派 / 已校验计划"| D["执行：校验权限、预算与输入"]
  D -->|"需要确认"| E["暂停 · 原 Run 等待审批"]
  E -->|"批准且权限有效"| D
  D -->|"有回执 / 失败 / 部分结果"| F["归一化为新观察并核对剩余目标"]
  F -->|"可继续且有预算"| C
  F -->|"目标完成或达到停止条件"| G
  E -->|"拒绝 / 超时 / 撤权"| G
  D -->|"写结果未知"| H["按原操作标识查询回执"]
  H --> F
```

| 状态或分支 | 进入与输出 | 责任 |
| --- | --- | --- |
| 准备与决策 | 会话入口绑定 Run、用户目标、能力版本和共享预算。感知给出目标与证据，记忆提供带作用域的快照，决策输出可校验的下一步或终止原因 | 主 Agent 保持当前目标和剩余目标。缺少关键输入时返回澄清，本次 Run 结束，补充输入进入后续 Run |
| direct | 流式回答或澄清，结束前核对必要的来源与交付状态 | 不触发业务写、副作用委派或 DAG。Simple path 的已有只读上下文读取按感知和记忆合同完成 |
| tool_loop | Pi 驱动决策、调用提案、执行结果回注。允许在同一 Run 的步数与截止时间内继续 | 仅指定的步可启动子 Agent。外层不重复发动 Pi 已执行的工具。工具结果与调用 ID 成对传入 |
| planned_dag | 校验依赖、能力和预算后由执行模块调度。每步执行回执供后续步或外层汇总使用 | Temporal 保存计划版本、审批等待和步骤状态。完成步骤和原操作回执跨重启复用。按 §4.8 对账后推进剩余步骤 |
| 等待与退出 | 审批、待核实、部分完成和终态分别发布业务事实。取消、撤权、预算耗尽、无进展或不可恢复失败停止后续调用 | 取消沿 Run 传播到 Pi、工具和子 Agent。已受理副作用用原回执核对。能恢复的等待状态复用原 Run，终态根据成果和缺口写入现有 Run 事件 |

**运行状态与事件**

| 触发条件 | 状态推进 | 必需记录或用户反馈 |
| --- | --- | --- |
| 输入已准入 | 准备 → 决策 | 关联 Run、入口、输入引用和可用能力版本。只在状态发生变化时推送用户可见事件。 |
| 行动经校验 | 决策 → 执行 → 观察 | 模型或子 Agent 行动用调用 ID 匹配结果，写操作额外关联 operation identity。执行结果进入观察后，由主 Agent 或当前 Pi 步判断可否继续。 |
| 需要审批或写结果未知 | 执行 → 等待 | 对审批记录审批对象，对未知写入保留原操作标识。已受权的审批事件或确认回执唤醒原步骤，拒绝及过期直接生成对应步结果。 |
| 完成、部分失败或停止 | 观察或等待 → 汇总 → 终态 | 从已核验成果和缺口汇总。标记预算耗尽、取消、无进展或失败原因。通过既有 Run 持久事件和步骤读模型提供刷新回读。 |

**推进与恢复规则**

- 一次模型步最多消耗一笔该步预算。模型轮次、工具尝试和委派配额由 Run 汇总，超时和取消传给内层。达到限制后提交现有可交付结果及未完成原因。
- 外部结果只作为观察。可继续的典型信号是新增有效证据、修正了必填参数，或完成了一个计划步。重复同一失败调用且输入与授权未变时停止该分支。写结果未知先对账，禁止借重规划重新创建操作。
- 持久等待记录 Run、计划/步骤版本、操作标识和回执引用。恢复前读取实时授权与剩余预算。短 Pi 循环以可核对的已完成结果结束或提示重试，长 DAG 的逐步恢复由 Temporal 承担。
- 事件和用户输出记录状态、可公开的证据、工具结果摘要与原因码。供应商同轮协议需要的推理块由 Pi 保持，后续 Run 使用可授权的结果与记忆快照。

### 4.12 通用主 Agent 与子智能体的不变量

<a id="general-agent-root"></a>

**DEC-ORCH-12** 每个用户 Run 由同一通用主 Agent 实现负责。多个用户和 Run 各自隔离，上下文、授权与计划随 Run 装配。首页、画布和短剧工作室只传入口信息、选区、范围与显式 Skill。导演、编剧、连戏审稿、媒体制作和工具调用等具备模型判断的专业角色统一为子 Agent。确定性节点仍使用执行模块直接调用领域能力。

| 对象 | 行为和交接 |
| --- | --- |
| 通用主 Agent | 唯一持有用户目标、计划版本、共享预算、用户可见状态和交付汇总。基于能力目录选择直答、工具调用或子 Agent。维持明确的行为基线，领域产出要求作为步骤合同装配。 |
| 子 Agent | 由派发入口解析已注册的角色和能力版本。接收父 Run、步骤与委派 ID、子目标、授权证据、能力集合、剩余配额和中止信号。按同一 Pi ReAct 合同执行，返回完成、失败、等待或待核实状态及证据、产物和回执引用。 |
| Skill 与静态流程 | Skill 描述方法、工具与产物要求。显式选择固定任务合同。静态画布节点和短剧阶段进入主 Agent 管理的步骤，模型判断步骤调用子 Agent，确定性步骤通过能力执行。 |
| 入口与恢复 | 入口传受权上下文，领域服务维护业务权威数据。恢复保持原 Run 身份和角色配置版本，重新核验当前权限、剩余预算和已有回执。子任务取消后停止新调用，已受理副作用按原操作核对。 |

验收须通过实际调度角色与主子关联核对。仅在提示词写入角色名无法证明对应专家执行。新增专家或领域能力以注册合同及领域适配为交付，不要求修改通用主 Agent、会话编排或 DAG 的领域分支。[源码差距与实施顺序](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#agent-implementation-gaps)。

**主角色与分支恢复的目标架构**

```mermaid
flowchart TD
    Entry["首页 · 画布 · 工作室"] --> Go["Go 准入、范围与预算"]
    Go --> Root["主 Agent · 原会话与目标"]
    Context["感知 · 授权证据 · 记忆"] --> Root
    Catalog["冻结的 Skill、专家与工具版本"] --> Root
    Root --> Choice{"决策"}
    Choice -->|直答| Join["核验回执、产物与缺项"]
    Choice -->|专业判断| Expert["Pi 专家 · 受限上下文和预算"]
    Choice -->|长任务| DAG["Temporal · 版本化计划"]
    DAG --> Expert
    DAG -->|确定性步骤| Tools["执行模块 · 能力交集"]
    Expert --> Tools
    Expert -.->|跨服务目标| Remote["A2A · 原远端任务"]
    Remote --> Join
    Tools --> Owner["Go 领域服务 · 原操作和正式结果"]
    Owner --> Join
    Join --> View["Run 事件与读模型"]
    View --> Entry
```

实线表示目标依赖，远端服务单独验收。当前接线范围见[实施基线](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#agent-implementation-gaps)。

```mermaid
sequenceDiagram
    participant R as 主 Agent
    participant D as 调度器
    participant H as 人工决定仓储
    participant O as 业务服务
    R->>D: 原计划与步骤身份
    D->>H: 读取已提交的决定
    alt 同键换参
        H-->>D: 冲突，保留首次决定
    else 已确认
        H-->>D: 按持久内容还原指令
        D->>O: 按原操作查证
        alt 所需结果齐备
            O-->>D: 原回执与产物引用
            D-->>R: 仅推进未执行步骤
        else 缺失或在途
            D-->>R: 保留等待或失败原因，禁止依赖写入
        end
    end
```

**实现边界** 会话负责准入与投影，Pi 角色选择不依赖重试标记。调度器只消费经核实的前序输出，展示摘要不作为写授权。已执行步骤缺原结果时停止依赖派发。人工决定按中断 ID、决定 ID 和动作校验，JSON 对象字段顺序不影响比较，数组保持顺序。首次提交与竞争失败后的重读采用相同规则。只在首次提交后通知等待方。

### 4.13 服务间 A2A 任务委派

<a id="agent-to-agent"></a>

**DEC-ORCH-13** 通用主 Agent 通过统一委派接口拥有父 Run。角色注册决定使用本进程 Pi 或远端 A2A。跨服务仍只有原 Run 的一个用户入口和一个最终交付者。A2A 负责远端子任务生命周期，MCP 负责工具调用，Go/AgentRuntime gRPC 负责受理、授权及运行控制，Go SSE 负责向用户投影原 Run 状态。Temporal 负责调度及持久等待。主 Agent 在自己的上下文做最终决策。

**普通对话的调度**。创作者直接描述目标，`@` 引用项目对象，`/` 可指定技能。主 Agent 自动选择已授权的工具，通过同一个 `delegate` 调用本地或远程专家。界面呈现专业任务、进度和结果来源。审批和取消仍由父 Run 处理。

**目录与授权**。服务从 `GLOWLOOM_AGENT_REVIEW_REGISTRY_FILE` 加载单个注册项或数组。没有 `dispatch` 的项保留给静态流程的 `remoteReview`。带 `dispatch` 的项按项目筛选，重名或缺少凭证的能力不进入普通对话。仅接入受信的内部只读服务。角色决定界面上的专业分工，端点、凭证、权限与合同摘要均由服务端固定。注册项示例见 `agent/resources/registries/agents.example.json`。

| 协议环节 | 协议与项目约束 | 验证位置 |
| --- | --- | --- |
| 发现和认证 | 核对 Agent Card、接口、Bearer、Skill 和版本。普通委派扩展为 `https://glowloom.dev/extensions/readonly-task/v1`，`params.digest` 与目录一致 | `agent/tests/review-agent.test.ts` |
| 投递与回查 | SendMessage 以稳定委派 ID 为消息 ID。JSON 数据含任务、父 Run、项目身份、期限、只读约束和引用。GetTask 回查唯一产物，`data.delegationId` 必须匹配，`data.output` 只作建议 | `TestNaturalGoalDispatchesRemoteExpert` |
| 证据与停止 | 仅开启 `dispatch.projectEvidence` 的服务可接收任务中明确引用的最多六个版本化证据定位，Go 在发送前和采纳前复读。取消后核对原 Task。普通委派和静态审稿都支持原任务暂停续答。授权恢复由服务端重新核对，交互确认不授予额外权限 | `agent/tests/review-agent.test.ts`、`TestRemoteReviewResumesOriginalTaskAfterProcessLoss` |

普通委派的检查点写入 `agent.remote_tasks`。旧库启用前需要先应用 `backend/db/schema/18-agent-runtime.sql` 中该表及权限的增量。检查点保留稳定身份、引用、摘要与远端状态，不保存凭证或全文。已绑定 Task 的重放只回查。未绑定时要求远端按同一消息 ID 和输入幂等受理。

**原任务续接**。远端请求输入时，只接受原创作者提交的答复。需要授权或回执不确定时，只允许重新检查或取消。父 Run 释放执行租约，等待到服务端期限与交互期限中较早的一项。重新领取时复核项目、会话版本、原授权目录和证据版本。回复沿用 Task、Context 和委派 ID，以决策 ID 去重。授权再次失效时保留待发送答复指针。中断前已绑定的单个只读任务可在进程重启后继续查询，有写入检查点时优先走原写入核对流程。取消和过期时向原服务发出取消请求并回查。

**上下文边界**。Pi 以 Run 隔离执行分区。新一轮只从授权历史恢复对话，旧工具帧和旧角色指令不自动入模。暂停后的汇总使用独立的恢复标识派生网关请求键，只复核远端建议，不再次委派或执行写入。

首期采用 [官方 A2A v1.0.0](https://a2a-protocol.org/v1.0.0/specification/) 的 HTTP+JSON 绑定，客户端显式发送 A2A-Version: 1.0。运行实例从平台配置的服务目录选用已批准的 Agent Card 与能力版本。首个独立服务承接只读连戏审稿子任务，验证能力注册、SendMessage、GetTask 和 CancelTask。首期用轮询，后续依据 Agent Card 声明接入 SubscribeToTask。服务间数据走现有受控 HTTP 出站。能力目录校对固定主机及服务身份、输入输出模式与允许的技能，目录版本保持在途任务可恢复。

```mermaid
sequenceDiagram
  participant Root as 通用主 Agent
  participant Exec as 委派执行与持久状态
  participant Remote as 远端只读子 Agent
  participant Go as Go 证据与权限
  Root->>Exec: 父 Run 内创建子任务
  Exec->>Exec: 固定版本与稳定委派 ID
  Exec->>Remote: SendMessage · 受限任务
  Remote-->>Exec: Task ID 和 Context ID
  Remote->>Go: 通过受权能力读取证据
  Exec->>Remote: GetTask / CancelTask
  Remote-->>Exec: 状态和 Artifact 引用
  Exec->>Go: 复核可用结果与证据权限
  Exec-->>Root: 归一化观察结果
```

| 对象 | 织光合同 |
| --- | --- |
| Agent Card 与能力 | 服务目录固定服务身份、受控端点、协议绑定、能力或 Skill ID 及版本。A2A Card 描述能力与协议，授权在调用时单独校验。能力不可用或版本不兼容时返回结构化错误。 |
| 入站委派 | 保存父 Run、步骤、委派 ID、能力/协议版本、绝对截止时间和共享子额度。发送结构化子目标与受权证据引用。服务身份与任务授权绑定当前项目、调用方和能力范围，接收方复核租户、当前授权、资源版本与预算。 |
| 关联与幂等 | 发送前持久化委派意图和稳定 messageId，回包后绑定远端 taskId、contextId、状态及结果引用。接收服务对调用方、父 Run 与委派 ID 做原子去重，并核对任务摘要。相同委派返回原 Task，内容变化返回冲突。官方规范允许 SendMessage 具备幂等语义，首期织光兼容服务将此作为接入强制合同。 |
| 结果与事实 | Task 状态、Artifact ID 和受授权的结果引用映射为本地执行观察。读取内容前复核 Go 数据权限，产物按数据处理。子 Agent 的完成报告不代表业务动作已生效。涉及副作用时，由 Go owner 的原操作回执确定。 |
| 恢复与取消 | 断线或 Worker 重启后根据已保存的 taskId 以 GetTask 对账。发送结果未知时，仅对已经证明符合去重合同的服务重发同一委派，其他情况记待核实。取消调用 CancelTask 后回查最终状态。已受理的业务操作独立按原回执核查，保持终态记录。 |
| 暂停与反馈 | 远端需要输入时，主 Agent 统一对用户澄清，收到输入后在原 Task 范围内续送。远端要求授权时进入待授权状态，由受权服务处理。计费批准依旧走 Go HITL，A2A 的 Task 状态和消息都不能替代批准。 |

| 远端 Task 状态 | 主 Run 的步骤状态 |
| --- | --- |
| submitted / working | 等待或执行中，尚未收到可核验结果 |
| input_required / auth_required | 等待用户补充或等待授权，后续消息保持同一远端任务 |
| completed | 先校验 Artifact、来源与适用回执，再将结果交给主 Agent |
| failed / rejected / canceled | 提交原任务的失败、拒绝或取消原因，保留前序有效结果 |
| 连接中断、未知或不一致 | 步骤待核实，按原任务回查，阻止自动派发替代任务 |

首期实现仅在内部隔离网络接入受控只读服务。远端写入、付费能力和外部注册单独评估幂等、回执、计价和接入权限。线上开放前，以同一个隔离项目验证重复提交、响应丢失、重启、撤权、取消和跨服务结果关联。

### 4.14 对话生图与画布

<a id="canvas-image-agent"></a>

**DEC-ORCH-15**　作者可以直接描述一张图，也可以先让助手把文字写到画布，下一轮接着说“用刚才的原文生图”。主 Agent 选择项目内可用的模型和参数，运行时绑定画布、来源节点和审批动作。纯讨论、估价、停止、禁止写画布、批量、视频和显式工作流保留各自的执行范围。

在短剧工作室，明确要求写一份人物小传、定妆稿等单份成稿时，主助手可以直接调用单文本工具。让作者挑选方向时，模型根据本轮内容生成交互卡。选项只填入输入框，作者发送后才进入下一轮。只要求竖版或横版时从目录筛选同方向的尺寸，指定比例时必须精确匹配。

若已发布的聊天模型没有开放原生工具，主助手仍可处理上述单份成稿和单图报价。网关请求不携带工具。[工作室交付逻辑](../../../../agent/src/modules/agent/studio-canvas-delivery.helper.ts)先核实画布或查询项目目录，只从模型的完整回答中读取约定的创作字段。作者明确要求单份定妆稿等成稿时，可直接接收正文，使用作者指定的稿件类型作为标题。单图报价只接收经校验的结构化参数。原文复用、目标定位、写入和审批沿用本节的校验与回执。模型不得填写工具名、目标或确认指令。截断、额外字段、缺少权限或未核实的回执都会阻止后续操作。

作者只要求新建一个文本节点时，主 Agent 只填写标题和正文。服务先读取当前修订，提交后回读正文，再显示写入回执。接续上一轮时按会话分支的 `parent_run_id` 取直属前一轮已完成的单节点回执，重新授权读取相同修订和提交序号的正文。要求保留原文时，宿主直接绑定完整正文，模型只选择模型和参数。明确改写时另建文字，保留源稿。手动引用优先。遇到多个目标、来源变化或访问失效时停止沿用，提示核对。历史回执可定位，不因新一轮正常推进而提醒重复引用。

| 环节 | 标准合同 | 织光的约束与验证 |
| --- | --- | --- |
| 查验与写入 | [MCP 工具](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)通过 Streamable HTTP 调用 | 本轮主助手用独立 Canvas Grant 执行 `inspect` 与 `create_scene`。先记稳定操作，再回读[画布回执](../../03-Canvas画布服务/design/01-独立Canvas服务架构设计.md#image-draft-edge)。模型拿不到收费确认工具。 |
| 委派目标核对 | [A2A 1.0 HTTP+JSON](https://a2a-protocol.org/v1.0.0/specification/) 的 Agent Card、SendMessage、GetTask、CancelTask 与 Artifact | 从受信 Canvas 服务地址发现 `resolve-image-target`。`https://glowloom.dev/extensions/canvas-image-target/v1` 只接受原调用和回执标识。原回执派生终态任务，响应丢失回查原 Task，取消不能撤销已提交画布。[客户端测试](../../../../agent/tests/canvas-image-agent.test.ts)及[服务测试](../../../../backend/tests/agent/adapter/http/canvas_agent_http_test.go)覆盖异常分支。 |
| 核价与确认 | 项目业务 MCP、Go 审批命令和运行事件 | 对照已授权回执的画布、上下游、修订及提交序号。只向原节点报价，拒绝替换来源。Canvas 不持有下单能力。审批期间改稿须重报，拒绝保留草稿，批准后按原单回填。 |

画布通过 Yjs 接收已提交的文档变化。对话从原 Run 事件和快照恢复定位入口。两者到达顺序可互换。assistant-ui 会话与画布在同一工作区共享确认卡，打开节点报价时只保留一个可操作的确认面板。收到批准的终态回执后，前端先向业务服务核对节点与订单的绑定，再显示任务。历史加载不自动跳转。

批准后，接收命令的 Go 实例和接收审批的 Agent 实例各有 5 秒的优先领取期。领取仍需数据库锁。进程退出后，其他实例按原有的租约和退避机制接手。请求超时后，页面只查询原请求，不能再发一次批准。

若审批明确返回 `operation_not_admitted`，作者紧接着重新发送同一条按原稿生图的需求时，助手可在同一会话分支核对上次未派单的图片草稿。上次的审批、失败和写入回执必须相互对应。助手用本轮授权重新读取原稿和连线，核对修订、提交序号、空图片节点以及唯一输入。只有全部匹配，才可在原位置重新报价。作者必须重新确认。结果未知、已有成图、图文变更或重复点击原请求均不适用。

工作室桌面端自动展示文本和相连的图片，用户主动定位时才选中节点并打开编辑器。仅当助手展开、当前轮完成且焦点未移到其他控件时，才让对话输入框重新获得焦点。未受理的草稿只在本页内存中保留。先查原请求，确认未受理才允许重试。


## 5. 异常、风险与恢复

| 异常场景 | 可观察表现 | 系统处理与恢复边界 | 残余风险与缓解 |
| --- | --- | --- | --- |
| 分类超时 | 记录分类失败和降级路径 | 只执行明确获准的动作，缺少目标先澄清 | 复测冲突、引用和否定句 |
| 计划非法、成环或存在越权工具 | 原计划被拒绝 | 仅在可证明授权和目标不变的情况下继续安全子集。越权步骤不得降级成普通工具执行 | 对比降级前后的动作范围和实际结果 |
| 计划缺少必要的跨域能力 | 显示受影响步骤与缺项 | 只在原授权内重新发现，保留只读或已完成结果。必要能力仍缺失时暂停相应动作 | 记录候选、被排除原因和版本 |
| **写工具调用中途网络断开（状态未知）** | 工具监督器不盲目重试写操作 | 依赖 Go 侧确定性 `operation_id` / `idempotency_key` 与既有 `reconcileRunView` 核对机制；向用户诚实说明待核对或可安全重试 | 外部非幂等第三方依赖在 `ToolPolicy` 中保持只读限制 |
| **DAG 多步任务第 3 步失败或 HITL 审批被拒** | 步骤条清晰标红/标为已驳回，前 2 步保持已完成 | 保留前 2 步已落地成果；允许最多 1 次局部重规划，审批被拒直接终止扣费步骤并汇总已完成结果 | 不会回滚已自动同步的非计费画布节点（创作者可在画布直接撤销或继续编辑） |
| **恶意文档经跨步骤注入误导规划或偏好写入** | `<untrusted_project_evidence>` 隔离拦截 | 下游步骤仅传递脱敏摘要且保留不可信数据边界；偏好写入带可见一键撤销条 | 持续在黄金评测集中补充 Prompt Injection 对抗样本 |

---

## 6. 技术验证

本设计对应的产品验收条件见[PRD39 §5](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac)；具体实施任务与真库联验见 [Plan48](../plan/03-Agent执行链路解耦与任务恢复实施计划.md)，实际实施状态以 BACKLOG 为准。

| SRS ID | 设计章节或 DEC ID | 技术保证与验证条件 | 对应 PRD 或 Plan |
| --- | --- | --- | --- |
| FR-ORCH-17、18 | [DEC-ORCH-14](#action-boundary) | 显式暂停、建议、局部写入、两端改令及工作流接管均验证实际尝试与业务效果 | [AC-ORCH-14、15](../prd/04-Agent意图识别与工具调用及任务编排.md#action-acceptance) · [T-ORCH-12、13](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-cutover) |
| `FR-ORCH-01`、`FR-ORCH-02` | §4.1 · `DEC-ORCH-01`、`DEC-ORCH-02` | 单测覆盖显式 Skill 优先、多域规则直达、轻量 LLM 兜底与超时降级、低置信度缺参触发澄清、以及 `searchSkills` 推荐 | [PRD39 AC-ORCH-01、AC-ORCH-02](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48](../plan/03-Agent执行链路解耦与任务恢复实施计划.md) |
| `FR-ORCH-03`、`NFR-ORCH-01` | §4.2.1 · `DEC-ORCH-03` | 单测验证各意图域动态裁剪工具集显著缩减暴露数量，且永远是 `ToolPolicyService` 动作与权限交集的子集，0 越权、0 静默扣费 | [PRD39 AC-ORCH-03](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48](../plan/03-Agent执行链路解耦与任务恢复实施计划.md) |
| `FR-ORCH-04` | §4.2.2 · `DEC-ORCH-03` | 故障注入单测验证：只读工具瞬时超时最多退避重试 2 次并成功恢复；写工具遇到故障 0 自动重试；参数校验错返回结构化修复指引 | [PRD39 AC-ORCH-04](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48](../plan/03-Agent执行链路解耦与任务恢复实施计划.md) |
| `FR-ORCH-05`、`NFR-ORCH-03` | §4.3.1～§4.3.2 · `DEC-ORCH-04` | 单测验证 `2..6` 步 DAG 无环校验、同层只读并发与写步串行栅栏、计费步挂起 HITL、非法 DAG 自动降级 `tool_loop` 及静态 `PipelineRegistry` 兼容转换 | [PRD39 AC-ORCH-05](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48](../plan/03-Agent执行链路解耦与任务恢复实施计划.md) |
| `FR-ORCH-06` | §4.3.2 · `DEC-ORCH-04` | 故障注入集成测验证：可选步失败自动 `skipped` 不中断；必需步失败触发最多 1 次局部重规划且保留已完成成果；超限后诚实报告失败边界 | [PRD39 AC-ORCH-06](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48](../plan/03-Agent执行链路解耦与任务恢复实施计划.md) |
| `FR-ORCH-07` | §4.4 · `DEC-ORCH-05` | 单测验证多步汇聚输出经 Critic Gate 与 `CitationVerifier` 检查，拦截漏答与伪造 `[E*]` 引用，超时安全放行 | [PRD39 AC-ORCH-07](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48](../plan/03-Agent执行链路解耦与任务恢复实施计划.md) |
| `FR-ORCH-08`、`NFR-ORCH-02`、`NFR-ORCH-04`、`DR-ORCH-01`、`IR-ORCH-01` | §4.5 · `DEC-ORCH-06` | 前后端联测验证 `intent.classified`/`plan.created`/`plan.step.updated` 实时流与 `run.completed` 刷新回放、`agent.context_manifests` JSONB 零 DDL 落盘、以及规则/LLM 路由时延基准（待验证） | [PRD39 AC-ORCH-08](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48](../plan/03-Agent执行链路解耦与任务恢复实施计划.md) |

### 6.1 执行链路边界与恢复验证补充

| SRS ID | 设计章节或 DEC ID | 技术保证与验证条件 | 对应 PRD 或 Plan |
| --- | --- | --- | --- |
| FR-ORCH-09、NFR-ORCH-05、DR-ORCH-02 | §4.6–§4.7 · DEC-ORCH-07 | 依赖检查证明 Agent 内核不反向依赖领域实现；Go 组合根仅依赖领域公开接口；新增测试领域只通过 descriptor/provider 接入，权限与错误仍由 owner 决定 | [PRD39 AC-ORCH-09](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48 T-ORCH-02～05](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| FR-ORCH-10 | §4.8 · DEC-ORCH-08 | 隔离 Temporal 故障注入覆盖 Activity 完成前后 Worker 重启、审批暂停/恢复、未知写入回执与历史重放；每次重试使用同一 operation_key 且副作用、扣费均至多一次 | [PRD39 AC-ORCH-10](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48 T-ORCH-06～08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| FR-ORCH-11 | §4.9 · DEC-ORCH-09 | 分别验证标准输入、决策变体、记忆隔离和执行回执，再经不同入口对照同一目标的证据与业务结果 | [PRD39 AC-ORCH-11](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48 QA-ORCH-09](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-verification) |
| FR-ORCH-12 | §4.10 · DEC-ORCH-10 | 在同一 Run 核对工具委派、能力交集、共享预算、取消传播、计费等待和具备回执的结果回传 | [PRD39 AC-ORCH-12](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48 QA-ORCH-10](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-verification) |
| FR-ORCH-13 | §4.11 · DEC-ORCH-11 | 核对三档模式、状态推进、取消传播、审批等待与终态收口 | [PRD43 AC-DEC-01、AC-DEC-02](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-43) · [Plan50 QA-DEC-01、02](../plan/05-Agent决策模块与运行循环实施计划.md) |
| FR-ORCH-14 | [设计53 ReAct](03-Agent推理链路与工具调用及MCP与RAG协同设计.md#react-step-loop) | 工具提案、授权执行、同一调用 ID 的结果回注、参数修复、有界重试与无进展停止 | [PRD43 AC-DEC-02](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-43) · [PRD44 AC-EXEC-01、AC-EXEC-02](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-44) |
| FR-ORCH-15 | §4.12 · DEC-ORCH-12 | 分别通过三个 Agent 入口、静态工作流与动态计划核对同一通用主角色，按实际委派角色、父 Run、步骤和业务回执验证 | [PRD39 AC-ORCH-13](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [Plan48 T-ORCH-11](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| FR-ORCH-16 | §4.13 · DEC-ORCH-13 | 双进程验证能力注册、同一任务重放、回查、取消、撤权和产物回传 | [PRD44 AC-EXEC-05](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-44) · [Plan52 QA-EXEC-05](../plan/07-Agent执行模块与工具委派实施计划.md#module-tasks) |
| FR-ORCH-19 | [4.14 · DEC-ORCH-15](#canvas-image-agent) | 校验画布来源、重放、人工决策、失效和原节点交付 | [PRD44 AC-EXEC-06](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-44) · [Plan52 QA-EXEC-06](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#plan-52) |

[返回设计导航](../../index.mdx) · [需求38](../requirement/05-Agent意图识别与工具调用及任务编排需求.md) · [PRD39](../prd/04-Agent意图识别与工具调用及任务编排.md) · [设计53 · 推理链路与项目取证](03-Agent推理链路与工具调用及MCP与RAG协同设计.md)
