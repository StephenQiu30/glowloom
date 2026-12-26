# Agent 意图识别与工具调用及任务编排需求

> 2026-12-11 · 需求评审稿增补。面向织光（Glowloom）创作者、短剧协作团队与 Agent 平台研发，定义创作 Agent 的统一意图识别、意图驱动工具调用治理、动态多步骤任务编排（Plan-and-Execute DAG）及可视化进度的软件需求规格（SRS）。
>
> **关联文档**：[主设计56 · Agent 意图识别与工具调用及任务编排架构设计](../design/05-Agent意图识别与工具调用及任务编排架构设计.md) · [产品交付 PRD39](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) · [需求33 · Agent 服务架构重构](01-Agent服务架构重构与技术选型需求.md) · [需求34 · AI 短剧制作多 Agent 编排](../../07-短剧工作室与导演台/requirement/03-AI短剧制作多Agent编排需求.md) · [需求37 · Agent 短期记忆与长期记忆需求](04-Agent短期记忆与长期记忆需求.md) · [设计53 · Agent 推理链路与工具调用及 MCP 与项目取证](../design/03-Agent推理链路与工具调用及MCP与RAG协同设计.md) · [实施计划 Plan48](../plan/03-Agent执行链路解耦与任务恢复实施计划.md)

## 1. 背景、利益相关方、系统边界与问题证据

### 1.1 业务背景与利益相关方

随着织光（Glowloom）陆续打通 **项目资料读取**、**独立画布 MCP（Canvas MCP）**、**L0–L3 短期与长期记忆体系** 以及 **多专家角色协作**，Agent 侧承载的能力域已覆盖自由问答、跨集连戏取证、画布场景构建、剧本分镜创作、计费媒体生成与个人偏好管理。但当创作者用自然语言提出单一或跨多域复合任务时（例如“先查第 1~3 集林晚银戒的伏笔，再在画布整理出人物线索板，顺便记住以后分镜默认用表格输出”），系统缺少统一的**前端意图识别、工具集裁剪监督与显式多步任务编排**控制中枢。

| 利益相关方 | 核心诉求 | 关注边界 |
| --- | --- | --- |
| 创作者 / 导演 / 编剧 | 说一句自然语言就能自动选对能力域与步骤，简单问题秒回、复杂多步任务有清晰进度条且某一步出错不致前功尽弃 | 过程透明可见；缺关键条件先澄清不乱猜；涉及扣费继续走人工审批 |
| 短剧协作团队 | 跨多集核查、拆镜与画布落地等长链路任务能稳定遵循 L3 项目约定与 `[E1]` 证据，不因工具误调破坏既有画布或编造结论 | 严守 Go 权限控制面与动作与权限交集 |
| Agent 与平台研发 | 降低无关工具暴露导致的 Prompt Token 膨胀与误调率；收口离线 `PipelineRegistry` 孤岛；保证意图、工具与任务计划全程可审计 | 零新增业务库 DDL；失败可降级；严格受步数、重规划与超时硬顶约束 |

### 1.2 系统边界与外部依赖

- **本系统负责**：请求入口两级意图识别与复杂度分级、动态 Skill 词法推荐、意图驱动的工具集裁剪与执行监督（重试/自修复/熔断/读写栅栏）、动态 TaskPlan 生成与 DAG 拓扑执行、单步失败局部重规划、交付前约束自检（Critic Gate），以及意图/计划状态流式推送与审计沉淀。
- **外部依赖与不越界红线**：
  - **工具权限与计费审批（承接[设计53](../design/03-Agent推理链路与工具调用及MCP与RAG协同设计.md)）**：意图识别与任务编排结果只能缩小、绝不能扩大 `Role ∩ Skill ∩ Stage ∩ MCP ∩ HITL` 权限交集；所有 `effect === 'billable'` 工具仍必须挂起 Temporal HITL 由 Go 唯一确认扣费。
  - **记忆与知识库（承接[设计55](../design/04-Agent短期记忆与长期记忆架构设计.md)与[设计50](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md)）**：编排器消费 L0–L3 记忆与授权项目证据 `[E1]`，不可绕过 Go ACL 或静默改写 L3 项目约定。
  - **PostgreSQL 零新增 DDL**：意图分类、任务计划与步骤执行轨迹沉淀至 `agent.context_manifests` JSONB 及现有 `run.completed` 持久化事件，严禁运行期 DDL。

### 1.3 现状断层与代码实证

基于 2026-12-07 主线源码（`8389cb8dc`）核查，当前运行时存在 6 处可验证的编排断层：

| 问题 ID | 谁在什么场景遇到问题 | 现状、影响与证据 |
| --- | --- | --- |
| `PROB-ORCH-01` | 创作者用自然语言发起未手动勾选 Skill 的常规或复合创作请求时 | `SessionService.selectDynamicSkillContract()`（`agent/src/modules/session/session.service.ts` L231–310）仅支持显式 `domain_package`/`builtin_skills` 锁定或短剧工作室固定短语精确子串匹配（`matchStudioPhrase`），缺少统一意图分类、复杂度分级（直答 vs 工具循环 vs 多步计划）与低置信度澄清机制。 |
| `PROB-ORCH-02` | 创作者在通用对话中让 Agent 处理某一特定领域任务（如只查剧本或只画画布）时 | `PiProducer`（`agent/src/modules/pi/pi-producer.service.ts` L358–383）将发现到的全部业务 MCP、Canvas MCP、项目查询 与记忆工具全量扁平注入模型上下文，缺少按意图域动态裁剪工具集，造成工具 Schema Token 浪费与跨领域误调风险。 |
| `PROB-ORCH-03` | 工具调用出现瞬时网络超时、参数格式轻度错误或画布修订冲突时 | 当前循环仅靠 `beforeToolCall`/`afterToolCall` 计数拦截与基础截断，缺少统一的**工具执行监督层**（区分只读瞬时错误自动退避重试、写操作严禁盲重且透传幂等键、参数校验错误结构化引导自修复、以及单步耗时/错误分类采集）。 |
| `PROB-ORCH-04` | 创作者提出跨多域复合任务（如“先查 3 集设定 → 总结修改点 → 画布建场景 → 提报价”）时 | `PipelineRegistry`（`agent/src/modules/orchestration/pipelines/pipeline-engine.service.ts`）仅是静态 JSON 阶段引擎，且 `agent/resources/` 下无任何 pipeline 配置，也未接入 `SessionService` 主链路；系统无法动态拆解出结构化 DAG 任务计划，也无法按依赖并发只读步骤、串行写步骤并在单步失败时局部重规划。 |
| `PROB-ORCH-05` | 复杂多步任务在最后汇总答复或交付画布前 | 虽已具备自由文本 `[E*]` 引用防伪核验，但缺少面向多步任务的**交付前轻量约束自检（Critic Gate）**，容易在多步拼接后漏掉用户子目标或违背 L3 项目约定。 |
| `PROB-ORCH-06` | 创作者等待复杂长链路 Agent 执行期间及研发事后排障时 | 前端对话流仅能看到零散的 `tool.started`/`tool.completed` 碎片，看不到「识别出的意图、拆解出的任务计划清单与每步执行状态」；事后也无法从 `context_manifests` 追溯当时为何走该路由及哪一步发生了降级或重规划。 |
| PROB-ORCH-07 | 团队新增或调整某个业务能力域时 | 业务域语义分散在 Agent 核心与 Go Agent 边界：IntentDomain、规则路由、工具映射与 SessionService 同时识别具体领域；Go backend/internal/app/agent 又集中导入画布、剧本、媒体、目录、身份等实现并聚合快照。新增能力容易同时改编排核心、工具注册和 Go 聚合代码，形成高语义耦合与高变更扇出。证据见 [SessionService](../../../../agent/src/modules/session/session.service.ts)、[IntentDomain / IntentRouter](../../../../agent/src/modules/orchestration/orchestration.types.ts) 与 [Go Agent wiring](../../../../backend/internal/app/agent/wiring.go)、[tool bindings](../../../../backend/internal/app/agent/tools.go)。 |
| PROB-ORCH-08 | Agent 进程或 Worker 在复合任务中途退出时 | TaskOrchestratorService 的步骤输出与调度状态保存在当前进程的 Map 和对象中；stageDagWorkflow 虽已定义但尚未接入本次执行调用路径。现有终态审计不能单独证明中间步骤可恢复；重启后的重试可能丢失已完成步骤上下文，或在写入结果未知时重复副作用。证据见 [TaskOrchestratorService](../../../../agent/src/modules/orchestration/task-orchestrator.service.ts)、[SessionService DAG 调用](../../../../agent/src/modules/session/session.service.ts) 与 [stage-dag workflow](https://github.com/StephenQiu30/glowloom/blob/c231dcd38aa1744f23ada472d397edd4d9be342e/agent/src/modules/orchestration/temporal/workflows/stage-dag.workflow.ts)。 |
| PROB-ORCH-09 | 新入口或子 Agent 要复用感知、决策、记忆与执行时 | 现有 IntentRouter、ContextMemoryRepository、ToolPolicy 等已有局部能力。SessionService 仍负责串接分类、记忆装配和 DAG，Pi Producer 同时装配工具和专家委派。现有专家委派可承接领域判断，通用工具选择与调用尚未形成独立角色和统一交接合同。见 [SessionService](../../../../agent/src/modules/session/session.service.ts)、[Pi Producer](../../../../agent/src/modules/pi/pi-producer.service.ts) 和 [记忆存储](../../../../agent/src/modules/context/context-memory.repository.ts)。 |

上述问题按原巡检日期保留。[12 月 19 日复核](../../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#glowloom-execution-review)发现，普通、显式 Skill 和图流程仍需共用本轮禁令。原始目标、编译给模型的材料与业务授权范围承担不同职责。

## 2. 解决思路、取舍与对应设计

| 问题 ID | 解决思路及取舍 | 对应设计章节 | 确认来源或待确认事项 |
| --- | --- | --- | --- |
| `PROB-ORCH-01` | 引入 **两级意图识别与复杂度路由器（`IntentRouterService`）**：第一级零延迟确定性规则（显式选 Skill > 短语精确匹配 > 高置信领域信号），第二级经网关调用轻量 LLM（`reasoningEffort: 'none'`，超时自动回退规则），同时复用 `rankSkills` 做词法推荐。舍弃“所有请求必调大模型分类”，保证简单问答低延迟且高可用。 | [设计56 §2.1、§4.1](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#intent-router) | 已确认方向（`SRC-ORCH-01`）；低置信度澄清阈值（建议 `0.55`）归 `OPEN-ORCH-02` **待确认** |
| `PROB-ORCH-02`、`PROB-ORCH-03` | 引入 **工具调用编排与监督层（`ToolOrchestratorService`）**：在动作与权限交集之上，按识别出的意图域裁剪核心工具集（保留按需扩展能力），并对每次工具执行套用统一监督器（只读瞬时故障最多退避重试 2 次；写工具严禁盲重且要求幂等键；校验错误返回结构化修复提示；记录每步分类与耗时）。舍弃“全量暴露所有工具 + 失败直接中止”，兼顾精度与韧性。 | [设计56 §3、§4.2](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#tool-orchestrator) | 已确认方向（`SRC-ORCH-01`） |
| `PROB-ORCH-04`、`PROB-ORCH-05` | 引入 **三档分层执行与 Plan-and-Execute DAG 编排器（`TaskOrchestratorService`）**：`direct` 零规划直答、`tool_loop` 单域 ReAct、`planned_dag` 动态生成 2～6 步结构化 DAG 计划并按拓扑层调度（无依赖只读并发、写步串行、计费步挂起 Temporal HITL），单步失败支持局部重试/可选步降级/最多 1 次动态重规划，汇总前执行轻量 Critic 自检。舍弃“无界递归自治多 Agent”，严格守住成本与可控性。 | [设计56 §2.2、§4.3、§4.4](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#task-orchestrator) | 多步非计费计划默认自动执行还是先弹出“确认计划”归 `OPEN-ORCH-01` **待确认**（建议默认自动执行，计费步继续强制 HITL） |
| `PROB-ORCH-06` | 通过既有 SSE 通道发射 `intent.classified`、`plan.created`、`plan.step.updated` 实时事件，并在 `run.completed` 与 `agent.context_manifests` 持久化完整意图与计划轨迹；前端对话流渲染可折叠的「任务编排计划卡片」。舍弃新建数据库表，实现零 DDL 审计与实时可视。 | [设计56 §4.5](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#plan-observability) | 已确认方向（`SRC-ORCH-01`） |

### 2.1 2026-12-11 执行链路审计补充

| 问题 ID | 解决思路及取舍 | 对应设计章节 | 确认来源或待确认事项 |
| --- | --- | --- | --- |
| PROB-ORCH-07 | 将能力域的描述、权限效果、版本化输入输出和执行入口收敛为 domain-owned capability contract。Agent 核心只依赖稳定的能力目录与执行端口；Go 仍由领域 owner 校验授权、业务规则、事务、幂等和账务。保留 Go 模块化单体与 Agent/Go RPC 边界，不以拆微服务代替边界治理。 | [设计56 §4.6](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#service-order-and-capability-boundary) | SRC-ORCH-03；能力目录注册方式与兼容周期在实施前核实 |
| PROB-ORCH-08 | 仅将 planned DAG 放入可持久恢复的 Temporal Workflow；每步通过 Activity 执行，持久保存计划版本、步骤状态、轻量结果引用与审批等待点。按稳定 operation/idempotency key 调用领域命令；直答和短 ReAct 保留轻量路径。无需新增业务表，避免把整份大结果塞入 Workflow History。 | [设计56 §4.8](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#durable-dag-execution) | SRC-ORCH-03；Workflow 队列、History 保留与结果引用大小待实施前验证 |
| PROB-ORCH-09 | 将感知、决策、记忆、执行设为四个独立设计和实现的运行模块。各 AI 入口共用主 Agent 协调、按需委派和受权执行链。具有工具选择或参数修复判断的子任务交给专用工具调用 Agent。业务服务以能力合同接入，负责确定性命令与业务结果。 | [设计56 §4.9](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#agent-module-design) | SRC-ORCH-04。分阶段迁移，先覆盖现有入口和一条完整委派链 |

## 3. 软件需求规格（SRS）

### 3.1 功能需求

| 规格 ID | 对应问题或来源 | 触发与前置条件 | 系统行为、结果与例外 | 验证方法 |
| --- | --- | --- | --- | --- |
| `FR-ORCH-01` | `PROB-ORCH-01`、`SRC-ORCH-01` | 任意创作对话 Run 进入执行前 | **两级意图识别与复杂度分级**：识别主/次意图域（`qa_chat`、`knowledge_research`、`canvas_design`、`script_creation`、`media_generation`、`memory_preference`、`composite_workflow`）、执行复杂度（`direct` / `tool_loop` / `planned_dag`）、置信度 `confidence ∈ [0, 1]` 与 `missingSlots`。若用户已显式选择 Skill 或命中唯一精确业务契约，优先尊重显式契约；若置信度低于澄清阈值且存在缺失必填槽位（如未指明修改哪一集且无上下文线索），返回聚焦澄清问题而非盲目执行写操作。例外：轻量分类模型不可用或超时时自动降级确定性规则路由，不阻塞运行。 | 单元测试与路由集成测试 |
| `FR-ORCH-02` | `PROB-ORCH-01` | 未显式勾选 Skill 且未命中唯一工作室短语的常规对话 | **动态 Skill 词法推荐与绑定**：结合意图域与 `rankSkills()` 从当前项目已授权 Skill 目录中筛选 Top-K 候选并注入渐进式技能清单或高置信推荐提示，不强行锁死用户显式选中的其他 Skill。例外：无匹配时使用通用 Producer 模式。 | 单元测试与集成测试 |
| `FR-ORCH-03` | `PROB-ORCH-02` | 意图分类完成、准备进入 ReAct 或 DAG 单步执行前 | **意图驱动的动态工具集裁剪**：在本轮限制、实时授权、角色、方法、步骤、工具发现和审批条件的交集内，按当前意图域或步骤 `allowed_tools` 裁剪暴露给模型的工具子集（`direct` 模式不暴露重型写工具；单域模式仅暴露对应领域核心工具 + 通用只读检索/记忆工具；复合模式按每个 DAG 步骤独立授予最小工具集）。例外：当模型在运行中明确请求跨领域扩展时，允许按授权边界扩展至对应域工具（不突破权限交集）。 | 单元测试与策略矩阵测试 |
| `FR-ORCH-04` | `PROB-ORCH-03` | Agent 发起任意 MCP 或内置工具调用时 | **工具调用执行监督与分类恢复**：统一包装工具调用：① 校验输入 Schema，参数错误返回带具体字段修复指引的结构化结果供模型自修复；② 仅对 `effect === 'read'` 工具在遇到瞬时网络超时/限流时执行最多 2 次指数退避重试；③ `effect === 'write'` 工具严禁盲目重试，强制携带确定性幂等键并遵循冲突熔断；④ `effect === 'billable'` 工具强制拦截转交 Temporal HITL 审批；⑤ 记录每步工具耗时、重试次数与错误分类。 | 单元测试与故障注入测试 |
| `FR-ORCH-05` | `PROB-ORCH-04`、`SRC-ORCH-02` | 意图路由判定复杂度为 `planned_dag`（跨 ≥ 2 个能力域或包含显式多阶段依赖），或显式指定已注册 Pipeline | **动态任务规划与 DAG 拓扑执行**：生成包含 `2..6` 个步骤的结构化 `TaskPlan`（每步含 `step_id`、`title`、`kind: retrieve\|tool\|delegate\|review\|approval`、`role`、`depends_on`、`allowed_tools`、`optional`、`status`），经无环校验与权限预检后按拓扑层调度：同一层无依赖只读步骤并发执行，涉及画布/草稿写入步骤按序串行，计费步骤挂起等待 Go 权威审批，并将前置步骤精炼输出注入下游步骤上下文。例外：规划输出非法或成环时自动降级为单步 `tool_loop` 执行。 | 单元测试与多步编排集成测试 |
| `FR-ORCH-06` | `PROB-ORCH-04` | `TaskPlan` 执行过程中某一步骤失败、超时或依赖不可用 | **单步异常恢复与有界动态重规划**：按步骤属性分级处置：① 可选步骤失败时标记 `skipped` 并显式记录缺口，不中断主链路；② 必需步骤失败时先按策略局部重试（仅幂等/只读步）或触发最多 **1 次动态重规划（`maxReplans = 1`）**，保留已完成步骤成果，仅重排剩余未完成步骤；③ 仍无法恢复或审批被拒时，明确汇总已完成成果与未完成原因，严禁声称未成功的操作已完成。 | 故障注入集成测试 |
| `FR-ORCH-07` | `PROB-ORCH-05` | `planned_dag` 多步任务完成全部执行步骤、准备生成最终答复前 | **交付前轻量约束自检（Critic Gate）**：对照用户原始多子目标、L3 项目共享约定与已打开 `[E1]` 证据执行轻量一致性核查（并联动 `CitationVerifierService` 剥离伪造引用）；发现漏项或硬约束冲突时最多触发 1 次定向修正，超时或异常时安全放行已验证结果并记录告警。 | 单元测试与集成测试 |
| `FR-ORCH-08` | `PROB-ORCH-06` | 意图分类完成、任务计划创建、任一步骤状态切换及 Run 结束时 | **流式进度推送、持久化审计与前端展示**：通过既有 SSE 通道发射 `intent.classified`、`plan.created`、`plan.step.updated` 临时事件，并在 `run.completed` / `run.failed` 持久化最终 `intent` 与 `task_plan` 摘要，同时写入 `agent.context_manifests.manifest` JSONB 与 Langfuse Trace Span；前端对话流在复杂任务运行中与刷新后均展示可折叠的「任务编排计划卡片」。 | 前后端联测与组件单测 |
| FR-ORCH-09 | PROB-ORCH-07、SRC-ORCH-03 | 注册、新增或升级一个工具能力域时 | **领域能力目录与稳定执行端口**：能力 owner 声明稳定 capability ID、版本、适用任务/角色、授权数据范围、effect、typed input/output schema 与执行端口。Agent 通用核心通过目录发现并执行能力，不在 IntentRouter、SessionService 或调度算法中硬编码业务域名称与工具分支。Go Agent 组合根只负责注册 owner 提供的窄接口；领域规则、权限、事务、幂等和账务仍由 owner 执行。未注册、版本不兼容或权限失效的能力必须拒绝执行并给出结构化错误。 | 能力注册边界测试、第二能力域接入验收 |
| FR-ORCH-10 | PROB-ORCH-08、SRC-ORCH-03 | planned_dag Run 执行中发生进程/Worker 重启、审批挂起或工具响应未知时 | **步骤级持久恢复**：通过 Temporal Workflow 驱动 DAG；每一步在调用外部副作用前记录稳定的 run/plan/version/step operation identity，Activity 结果保存状态和轻量输出引用。重启后从最后一个已确认步骤恢复，已成功写入的步骤只读取原回执、不重复写入或扣费；未知写入结果先按 operation identity 向 owner 对账。恢复失败时保留部分成果并准确标记未完成步骤。 | Worker 重启与未知结果故障注入、重复写/重复计费为零 |
| FR-ORCH-11 | PROB-ORCH-09、SRC-ORCH-04 | 任一创作入口提交需求，或执行结果需要下一步决策 | 感知产生当前输入与授权证据引用。记忆独立负责范围化读写和来源校验。决策根据目标、感知、记忆和可用能力输出澄清、答复或有界行动。执行负责按合同调用、审批等待、回执与失败分类。四个模块通过结构化合同组合，各自可独立验证，写入和完成状态须以执行返回的回执为准。 | 模块合同与依赖检查，同一目标经多个入口运行并核对目标范围、依据和实际结果 |
| FR-ORCH-12 | PROB-ORCH-09、SRC-ORCH-04 | 主 Agent 判定某一步需要独立的工具选择、参数修复或领域判断 | 主 Agent 按步骤委派工具调用 Agent 或领域专家。委派包含子目标、允许能力、可见证据范围、共享预算和取消信号。子 Agent 返回结果、证据或回执及缺口，主 Agent 汇总。每次外部调用进入统一执行模块并按当前权限复核。直接命令可使用同一执行模块快速完成。 | 工具委派、显式 Skill、受限权限、取消、计费等待及失败回传验收 |
| FR-ORCH-13 | SRC-ORCH-05 | 每次 Agent Run 从准入到结束 | 主 Agent 驱动感知、记忆、决策、执行与结果复核，按直答、工具循环或 DAG 推进。澄清、暂停、部分结果、完成与停止有可核对的状态，取消、撤权与预算上限作用于全部子任务。 | 运行状态与模式分流、停止传播、等待恢复验收 |
| FR-ORCH-14 | SRC-ORCH-05 | 工具循环收到模型行动提案或工具结果 | 仅完整且已授权的行动可执行。工具结果按调用 ID 回注为观察并触发下一步决策。支持预算内修复、已完成回执复用和无进展停止。未知写入沿原操作对账。 | 有界 ReAct、异常参数、截断调用、重复失败与写对账验收 |
| FR-ORCH-15 | SRC-ORCH-06 | 从任一创作入口启动 Agent Run，或执行领域 Skill、显式工作流与复合计划 | 每个用户 Run 只有一个通用主 Agent，持有用户目标、Run 状态、共享预算和最终交付。所有需要模型判断的专业角色都以绑定父 Run 和步骤的子 Agent 执行，使用分配后的上下文、能力与预算，返回结构化状态和回执。入口、Skill 及恢复阶段只改变授权上下文和子任务装配。 | 三个主入口、显式 Skill、画布工作流、短剧阶段和复合计划统一角色与回执验收 |
| FR-ORCH-16 | SRC-ORCH-07 | 主 Agent 把获准步骤委派给独立部署的子 Agent | 系统能按能力与版本派发任务，将远端任务、状态和产物关联回原 Run，支持回查、取消和权限变化后停止后续操作。网络响应未知时核对原委派，已受理的业务操作不得产生重复副作用。 | 双服务 A2A 兼容、断线恢复、权限与重复提交验收 |
| FR-ORCH-17 | SRC-ORCH-08 | 明确暂停、限制动作、只写指定文字或仅估价 | 原始要求约束所有入口、自动与显式方法、受托步骤和恢复。只允许本轮指定的对象、字段和效果。不能从参考、历史命令、分类结果或旧交付要求推断写权限 | 对比可见工具、实际尝试、回执与对象差量 |
| FR-ORCH-18 | SRC-ORCH-08 | 执行中收到纠正、取消、重复命令或迟到结果 | 单一执行者按原目标与执行修订处理控制请求。停止后不再新增动作，已受理业务仍可核对。改稿不隐式续用旧审批 | 两端竞争、旧租约、工作流接管、同目标局部修改 |
| FR-ORCH-19 | SRC-ORCH-09 | 在短剧对话中用自然语言要求生图或引用一段已写好的文字 | 助手自行选择内置能力。确认前画布已有可核对的文字、连线、图片草稿和同一份报价。确认后更新原节点。拒绝不下单，画布已改时旧报价不可用 | 无技能选择的双端操作、重连与原单计数 |

### 3.2 非功能需求

| 规格 ID | 质量属性与适用条件 | 指标、阈值或可判定约束 | 验证方法 |
| --- | --- | --- | --- |
| `NFR-ORCH-01` | 权限与安全零越界（全部意图路由、工具裁剪与任务编排路径） | ① 越权工具调用数为 `0`，静默扣费数为 `0`；② 编排器不得放大任意角色或 Skill 的工具权限；③ 外部工具返回与项目文档原文在跨步骤传递时保持不可信数据边界隔离，防止经规划步骤触发 Prompt Injection。 | 权限边界单测与安全审查 |
| `NFR-ORCH-02` | 时延与首字响应预算（不同复杂度路径） | ① `direct` 路径规则意图识别耗时 P95 `<= 20 ms`，零规划开销；② 触发网关轻量 LLM 意图兜底时 P95 `<= 800 ms`（单次超时硬顶 `3000 ms`）；③ `planned_dag` 计划生成 P95 `<= 2500 ms`（单次超时硬顶 `5000 ms`）（以上阈值均为目标基线，**待验证**，需上线压测校准）。 | 基准测试与 Trace 统计 |
| `NFR-ORCH-03` | 韧性、降级与成本硬顶（网关抖动、规划异常或死循环风险） | ① 轻量分类或规划模型不可用时 保留确定性路由和安全答复，无法判明授权目标时停止写入；② 严格强制 `maxPlanSteps <= 6`、`maxReplans <= 1`、每步独立超时及整轮 `maxTotalTurns` / `maxToolSteps` 硬顶，杜绝无限循环与 Token 失控。 | 故障注入测试与边界单测 |
| `NFR-ORCH-04` | 零运行时 DDL 与架构兼容 | ① 零新增 PostgreSQL 表或列，全部意图与计划审计复用 `agent.context_manifests` JSONB 与 `run.completed` 事件；② 保持既有单域 Skill、短剧工作室、画布 MCP 与 Temporal 审批契约 100% 向后兼容；③ 遵守 NestJS 5 层模块边界与 Temporal 沙箱纯净性门禁。 | 架构边界单测与回归测试 |
| NFR-ORCH-05 | 能力扩展与模块化（新增或升级业务能力域） | ① 业务模块之间不直接相互依赖；跨域组合由应用组合根调用领域 owner 的窄接口；② Agent 通用执行核心不依赖具体 Go 领域实现或某个领域工具包；③ 新增领域能力不得要求修改通用 SessionService、DAG 调度算法或公共工具分发 switch；④ gRPC/MCP 执行合同有明确版本和结构化错误；⑤ 权限、计费与业务数据 owner 不迁移到 Agent。 | Go 模块依赖检查、Agent 内层依赖检查、第二领域接入变更范围评审 |

### 3.3 外部接口、数据与约束

- **`DR-ORCH-01`（编排状态与审计数据模型）**：
  - `IntentClassification`（主/次意图域、复杂度、置信度、推荐 Skill、缺失槽位、路由来源 `rule | llm | explicit`）与 `TaskPlanSnapshot`（计划 ID、版本/重规划次数、步骤列表与终态摘要）为 Agent 运行时结构化契约；
  - `agent.context_manifests` 记录装配和策略审计，运行事件供页面回读，私有步骤记录保存恢复依据。真实业务效果按所属服务回执核对，展示摘要不作为执行输入。
- **`IR-ORCH-01`（SSE 事件与跨服务边界）**：
  - 复用既有 Go SSE 代理通道（`backend/internal/agent/adapter/http/public.go`），新增三类临时事件帧 `intent.classified`、`plan.created`、`plan.step.updated`（`id = ephemeral:<runId>:<seq>`），遵循既有 `500ms` 节流权限复核且不覆盖持久化 `Last-Event-ID` 断点；
  - 所有业务与画布副作用仍唯一经 Go MCP / Canvas MCP 与 Temporal HITL 执行，编排层不直连 Go 业务库；详细协议结构由[设计56 §4.5](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#plan-observability)维护。

### 3.4 生命周期需求

1. **灰度与回退**　新运行可按环境或能力控制路由范围。降级后仍检查本轮限制与授权。在途任务按冻结版本处理。缺少安全执行路径时只保留查询与澄清。
2. **版本兼容与静态模板演进**：保留 `PipelineRegistry` 对显式声明式 JSON 模板的校验与加载能力，使固定 SOP（如六阶段短剧流水线）与动态 `TaskPlan` 共用同一套 `TaskOrchestratorService` 拓扑执行内核，消除双轨维护。
3. **运维可观测**：采集意图分布、分类降级率、工具裁剪前后数量对比、工具重试/自修复成功率、DAG 触发率、重规划率与 Critic 修正率，接入既有日志与 Langfuse Trace。

### 3.5 版本化能力合同与步骤恢复

- **DR-ORCH-02（能力与运行合同版本）**：Go Agent Capability Descriptor 与执行请求必须包含 capability ID、合同版本、稳定 run/operation identity、effect 与结构化输入输出。runtime.proto 的 StartRun manifest/input 过渡期保留 v1 兼容读取，新增版本化结构字段后按调用方迁移，禁止一次性破坏兼容。领域能力的授权与副作用事实由 Go 对应 owner 校验；Agent 传入的 role、domain 或 Skill 仅用于收窄候选，不作为授权凭据。
- **FR-ORCH-10 的生命周期约束**：已启动的 planned DAG 在 Worker 重启、审批等待和工具响应未知时，按 Temporal Workflow 历史恢复；历史只保留状态、精炼结果或稳定结果引用，原始长文本和业务事实仍归领域服务。工作流过期、撤权或版本失效时停止未执行步骤并返回已完成成果与缺口，不自动重放未知副作用。

## 4. 需求来源、验证、追溯与变更

### 4.1 需求来源与待确认清单

| 来源 / 决策点 | 内容与基线 | 状态 |
| --- | --- | --- |
| `SRC-ORCH-01` | 2026-12-07 用户明确指出当前服务缺少意图识别、工具调用治理与完整智能体任务编排，并要求先按项目知识库规范沉淀完整文档链 | 已确认（本轮范围仅文档沉淀，不含业务代码改动与 Git 提交） |
| `SRC-ORCH-02` | 承接[需求33](01-Agent服务架构重构与技术选型需求.md)运行时契约、[需求34](../../07-短剧工作室与导演台/requirement/03-AI短剧制作多Agent编排需求.md)短剧多 Agent 职责、[需求37](04-Agent短期记忆与长期记忆需求.md) L0–L3 记忆与冲突裁决规则 | 已确认 |
| `SRC-ORCH-03` | 2026-12-11 Agent 执行链路静态审计：Agent Session 聚合意图、上下文、工具与 DAG 执行；Go Agent 组合层集中绑定多个业务实现；DAG 步骤输出使用进程内存；Temporal DAG workflow 有定义但未接入该调用路径。审计结论只描述当前仓库源码，不代表生产部署状态。 | 已观察；目标方案见本需求与设计56增补 |
| SRC-ORCH-04 | 2026-12-11 用户提出将感知、决策、记忆、执行分开设计和实现，相关服务纳入同一 Agent 体系，并设立专门调用 Tool 的 Agent。 | 四模块和专用工具调用 Agent 已提出。首批角色、端口和迁移次序见设计与计划评审稿。 |
| SRC-ORCH-05 | 用户要求每个模块独立 PRD，并给出具体落实方案和 Agent Loop、ReAct 设计。 | 已确认文档与实施拆解范围。 |
| SRC-ORCH-06 | 用户明确要求主 Agent 必须是通用智能体，专业角色均属于子智能体。 | 已确认。适用于首页 Agent 模式、画布 Agent、短剧工作室的 Agent Run。 |
| SRC-ORCH-07 | 用户要求补齐多 Agent 服务之间的 A2A 设计。 | 已确认需要服务间合同，首期范围为受控只读远端子任务。 |
| SRC-ORCH-08 | 2026-12-19 [整体对照与服务分工](01-Agent服务架构重构与技术选型需求.md#src-agv2-16)。BeefTV 的同轮受理、冲突保护与后台接续提供比较依据 | 先验停止后修改。运行中改令的交互待评审 |
| SRC-ORCH-09 | 2026-12-26 创作者要求短剧助手自行调用画布 MCP，通过 A2A 协作并实时展示从文字到确认生图的过程。 | 已确认交互目标。首轮以单张文生图验收。 |
| `OPEN-ORCH-01` | 当 `planned_dag` 包含非计费多步写操作（如批量建画布节点）时，是默认自动按计划推进并实时展示步骤条，还是先暂停等待用户点击“确认计划” | **待确认**（建议延续“画布非计费全自动同步、计费动作强制 HITL 审批”原则，默认自动执行并支持中途停止） |
| `OPEN-ORCH-02` | 低置信度触发反问澄清的默认置信度阈值（建议 `0.55`）与触发条件是否允许按场景微调 | **待确认** |
| `OPEN-ORCH-03` | 是否由专项 `Plan48` 承接代码落地与联验 | **已按用户指示建立 Plan48 草案；实施范围、优先级和容量仍待评审，实施状态以 BACKLOG 为准** |


### 4.2 规格到设计、PRD 与实施的追溯矩阵

| 规格 ID | 来源与基线 | 设计章节 / DEC ID | PRD 交付项或验收项 | Plan 任务、验证与证据 |
| --- | --- | --- | --- | --- |
| `FR-ORCH-01` | `PROB-ORCH-01`、`SRC-ORCH-01` | [设计56 §4.1](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#intent-router) · `DEC-ORCH-01`、`DEC-ORCH-02` | [PRD39 AC-ORCH-01、AC-ORCH-02](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-02、04、08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| `FR-ORCH-02` | `PROB-ORCH-01`、`SRC-ORCH-01` | [设计56 §4.1.3](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#intent-router) · `DEC-ORCH-01` | [PRD39 AC-ORCH-01](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-04、08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| `FR-ORCH-03` | `PROB-ORCH-02`、`SRC-ORCH-01` | [设计56 §4.2.1](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#tool-orchestrator) · `DEC-ORCH-03` | [PRD39 AC-ORCH-03](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-03～05、08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| `FR-ORCH-04` | `PROB-ORCH-03`、`SRC-ORCH-01` | [设计56 §4.2.2](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#tool-orchestrator) · `DEC-ORCH-03` | [PRD39 AC-ORCH-04](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-03、06、08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| `FR-ORCH-05` | `PROB-ORCH-04`、`SRC-ORCH-02` | [设计56 §4.3](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#task-orchestrator) · `DEC-ORCH-04` | [PRD39 AC-ORCH-05](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-06、08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| `FR-ORCH-06` | `PROB-ORCH-04`、`SRC-ORCH-01` | [设计56 §4.3.3](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#task-orchestrator) · `DEC-ORCH-04` | [PRD39 AC-ORCH-06](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-06、08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| `FR-ORCH-07` | `PROB-ORCH-05`、`SRC-ORCH-02` | [设计56 §4.4](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#critic-gate) · `DEC-ORCH-05` | [PRD39 AC-ORCH-07](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-04、08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| `FR-ORCH-08` | `PROB-ORCH-06`、`SRC-ORCH-01` | [设计56 §4.5](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#plan-observability) · `DEC-ORCH-06` | [PRD39 AC-ORCH-08](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-07～08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| FR-ORCH-09、NFR-ORCH-05、DR-ORCH-02 | PROB-ORCH-07、SRC-ORCH-03 | [设计56 §4.6](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#service-order-and-capability-boundary) · DEC-ORCH-07 | [PRD39 AC-ORCH-09](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-02～05](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| FR-ORCH-10 | PROB-ORCH-08、SRC-ORCH-03 | [设计56 §4.8](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#durable-dag-execution) · DEC-ORCH-08 | [PRD39 AC-ORCH-10](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-06～08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| FR-ORCH-11 | PROB-ORCH-09、SRC-ORCH-04 | [设计56 §4.9](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#agent-module-design) · DEC-ORCH-09 | [PRD39 AC-ORCH-11](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-04、09、08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| FR-ORCH-12 | PROB-ORCH-09、SRC-ORCH-04 | [设计56 §4.10](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#agent-delegation-design) · DEC-ORCH-10 | [PRD39 AC-ORCH-12](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-03、10、08](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) |
| FR-ORCH-13 | SRC-ORCH-05 | [设计56 §4.11](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#agent-loop) · DEC-ORCH-11 | [PRD43 AC-DEC-01、AC-DEC-02](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-43) | [Plan50 T-DEC-01、T-DEC-02](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#plan-50) |
| FR-ORCH-14 | SRC-ORCH-05 | [设计53 ReAct](../design/03-Agent推理链路与工具调用及MCP与RAG协同设计.md#react-step-loop) | [PRD43 AC-DEC-02](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-43) · [PRD44 AC-EXEC-01、AC-EXEC-02](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-44) | [Plan50 T-DEC-02](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#plan-50) · [Plan52 T-EXEC-01、T-EXEC-02](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#plan-52) |
| FR-ORCH-15 | SRC-ORCH-06 | [设计56 §4.12](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#general-agent-root) · DEC-ORCH-12 | [PRD39 AC-ORCH-13](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48 T-ORCH-11](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-tasks) · Plan50 T-DEC-04 · Plan52 T-EXEC-04 |
| FR-ORCH-16 | SRC-ORCH-07 | [设计56 §4.13](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#agent-to-agent) · DEC-ORCH-13 | [PRD44 AC-EXEC-05](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-44) | [Plan52 T-EXEC-05](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#plan-52) |
| FR-ORCH-17、18 | SRC-ORCH-08 | [DEC-ORCH-14](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#action-boundary) | [AC-ORCH-14、15](../prd/04-Agent意图识别与工具调用及任务编排.md#action-acceptance) | [T-ORCH-12、13](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-cutover) |
| FR-ORCH-19 | SRC-ORCH-09 | [设计56 §4.14](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#canvas-image-agent) · DEC-ORCH-15 | [PRD44 AC-EXEC-06](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-44) | [Plan52 T-EXEC-06](../plan/03-Agent执行链路解耦与任务恢复实施计划.md#plan-52) |
| FR-ORCH-01～18、NFR-ORCH-01～05、DR-ORCH-01～02、IR-ORCH-01 | SRC-ORCH-01～08 | [设计56 §1、§4、§5、§6](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#6-技术验证) · DEC-ORCH-01～14 | [PRD39 AC-ORCH-01～15](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac) | [Plan48](../plan/03-Agent执行链路解耦与任务恢复实施计划.md)；既有 Runtime 与项目检索退役见 [Plan43](../plan/01-Agent服务Pi架构重构执行计划.md) |

模块交付来源与集成验收映射见 [PRD39 的模块导航](../prd/04-Agent意图识别与工具调用及任务编排.md#module-prds)。

需求工程与质量属性分别参考 [ISO/IEC/IEEE 29148](https://www.iso.org/standard/72089.html) 和 [ISO/IEC 25010](https://www.iso.org/standard/78176.html)。

[返回需求导航](../../index.mdx) · [主设计56](../design/05-Agent意图识别与工具调用及任务编排架构设计.md) · [产品验收 PRD39](../prd/04-Agent意图识别与工具调用及任务编排.md)
