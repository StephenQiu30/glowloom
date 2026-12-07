# Agent 意图识别与工具调用及任务编排需求

> 2026-12-07 · 需求评审稿。面向织光（Glowloom）创作者、短剧协作团队与 Agent 平台研发，定义创作 Agent 的统一意图识别、意图驱动工具调用治理、动态多步骤任务编排（Plan-and-Execute DAG）及可视化进度的软件需求规格（SRS）。
>
> **关联文档**：[主设计56 · Agent 意图识别与工具调用及任务编排架构设计](../design/56-Agent意图识别与工具调用及任务编排架构设计.md) · [产品交付 PRD39](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) · [需求33 · Agent 服务架构重构](33-Agent服务架构重构与技术选型需求.md) · [需求34 · AI 短剧制作多 Agent 编排](34-AI短剧制作多Agent编排需求.md) · [需求37 · Agent 短期记忆与长期记忆需求](37-Agent短期记忆与长期记忆需求.md) · [设计53 · Agent 推理链路与工具调用及 MCP 与 RAG 协同](../design/53-Agent推理链路与工具调用及MCP与RAG协同设计.md) · 实施计划：`Plan 待立项（待确认）`

## 1. 背景、利益相关方、系统边界与问题证据

### 1.1 业务背景与利益相关方

随着织光（Glowloom）陆续打通 **Agentic 知识库（RAG）**、**独立画布 MCP（Canvas MCP）**、**L0–L3 短期与长期记忆体系** 以及 **多专家角色协作**，Agent 侧承载的能力域已覆盖自由问答、跨集连戏取证、画布场景构建、剧本分镜创作、计费媒体生成与个人偏好管理。但当创作者用自然语言提出单一或跨多域复合任务时（例如“先查第 1~3 集林晚银戒的伏笔，再在画布整理出人物线索板，顺便记住以后分镜默认用表格输出”），系统缺少统一的**前端意图识别、工具集裁剪监督与显式多步任务编排**控制中枢。

| 利益相关方 | 核心诉求 | 关注边界 |
| --- | --- | --- |
| 创作者 / 导演 / 编剧 | 说一句自然语言就能自动选对能力域与步骤，简单问题秒回、复杂多步任务有清晰进度条且某一步出错不致前功尽弃 | 过程透明可见；缺关键条件先澄清不乱猜；涉及扣费继续走人工审批 |
| 短剧协作团队 | 跨多集核查、拆镜与画布落地等长链路任务能稳定遵循 L3 项目约定与 `[E1]` 证据，不因工具误调破坏既有画布或编造结论 | 严守 Go 权限控制面与四重工具权限交集 |
| Agent 与平台研发 | 降低无关工具暴露导致的 Prompt Token 膨胀与误调率；收口离线 `PipelineRegistry` 孤岛；保证意图、工具与任务计划全程可审计 | 零新增业务库 DDL；失败可降级；严格受步数、重规划与超时硬顶约束 |

### 1.2 系统边界与外部依赖

- **本系统负责**：请求入口两级意图识别与复杂度分级、动态 Skill 语义推荐、意图驱动的工具集裁剪与执行监督（重试/自修复/熔断/读写栅栏）、动态 TaskPlan 生成与 DAG 拓扑执行、单步失败局部重规划、交付前约束自检（Critic Gate），以及意图/计划状态流式推送与审计沉淀。
- **外部依赖与不越界红线**：
  - **工具权限与计费审批（承接[设计53](../design/53-Agent推理链路与工具调用及MCP与RAG协同设计.md)）**：意图识别与任务编排结果只能缩小、绝不能扩大 `Role ∩ Skill ∩ Stage ∩ MCP ∩ HITL` 权限交集；所有 `effect === 'billable'` 工具仍必须挂起 Temporal HITL 由 Go 唯一确认扣费。
  - **记忆与知识库（承接[设计55](../design/55-Agent短期记忆与长期记忆架构设计.md)与[设计50](../design/50-创作项目知识库设计.md)）**：编排器消费 L0–L3 记忆与授权项目证据 `[E1]`，不可绕过 Go ACL 或静默改写 L3 项目约定。
  - **PostgreSQL 零新增 DDL**：意图分类、任务计划与步骤执行轨迹沉淀至 `agent.context_manifests` JSONB 及现有 `run.completed` 持久化事件，严禁运行期 DDL。

### 1.3 现状断层与代码实证

基于 2026-12-07 主线源码（`8389cb8dc`）核查，当前运行时存在 6 处可验证的编排断层：

| 问题 ID | 谁在什么场景遇到问题 | 现状、影响与证据 |
| --- | --- | --- |
| `PROB-ORCH-01` | 创作者用自然语言发起未手动勾选 Skill 的常规或复合创作请求时 | `SessionService.selectDynamicSkillContract()`（`agent/src/modules/session/session.service.ts` L231–310）仅支持显式 `domain_package`/`builtin_skills` 锁定或短剧工作室固定短语精确子串匹配（`matchStudioPhrase`），缺少统一意图分类、复杂度分级（直答 vs 工具循环 vs 多步计划）与低置信度澄清机制。 |
| `PROB-ORCH-02` | 创作者在通用对话中让 Agent 处理某一特定领域任务（如只查剧本或只画画布）时 | `PiProducer`（`agent/src/modules/pi/pi-producer.service.ts` L358–383）将发现到的全部业务 MCP、Canvas MCP、高阶 RAG 与记忆工具全量扁平注入模型上下文，缺少按意图域动态裁剪工具集，造成工具 Schema Token 浪费与跨领域误调风险。 |
| `PROB-ORCH-03` | 工具调用出现瞬时网络超时、参数格式轻度错误或画布修订冲突时 | 当前循环仅靠 `beforeToolCall`/`afterToolCall` 计数拦截与基础截断，缺少统一的**工具执行监督层**（区分只读瞬时错误自动退避重试、写操作严禁盲重且透传幂等键、参数校验错误结构化引导自修复、以及单步耗时/错误分类采集）。 |
| `PROB-ORCH-04` | 创作者提出跨多域复合任务（如“先查 3 集设定 → 总结修改点 → 画布建场景 → 提报价”）时 | `PipelineRegistry`（`agent/src/modules/orchestration/pipelines/pipeline-engine.service.ts`）仅是静态 JSON 阶段引擎，且 `agent/resources/` 下无任何 pipeline 配置，也未接入 `SessionService` 主链路；系统无法动态拆解出结构化 DAG 任务计划，也无法按依赖并发只读步骤、串行写步骤并在单步失败时局部重规划。 |
| `PROB-ORCH-05` | 复杂多步任务在最后汇总答复或交付画布前 | 虽已具备自由文本 `[E*]` 引用防伪核验，但缺少面向多步任务的**交付前轻量约束自检（Critic Gate）**，容易在多步拼接后漏掉用户子目标或违背 L3 项目约定。 |
| `PROB-ORCH-06` | 创作者等待复杂长链路 Agent 执行期间及研发事后排障时 | 前端对话流仅能看到零散的 `tool.started`/`tool.completed` 碎片，看不到「识别出的意图、拆解出的任务计划清单与每步执行状态」；事后也无法从 `context_manifests` 追溯当时为何走该路由及哪一步发生了降级或重规划。 |

## 2. 解决思路、取舍与对应设计

| 问题 ID | 解决思路及取舍 | 对应设计章节 | 确认来源或待确认事项 |
| --- | --- | --- | --- |
| `PROB-ORCH-01` | 引入 **两级意图识别与复杂度路由器（`IntentRouterService`）**：第一级零延迟确定性规则（显式选 Skill > 短语精确匹配 > 高置信领域信号），第二级经网关调用轻量 LLM（`reasoningEffort: 'none'`，超时自动回退规则），同时复用 `PrivateVectorIndexService.searchSkills` 做语义推荐。舍弃“所有请求必调大模型分类”，保证简单问答低延迟且高可用。 | [设计56 §2.1、§4.1](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#intent-router) | 已确认方向（`SRC-ORCH-01`）；低置信度澄清阈值（建议 `0.55`）归 `OPEN-ORCH-02` **待确认** |
| `PROB-ORCH-02`、`PROB-ORCH-03` | 引入 **工具调用编排与监督层（`ToolOrchestratorService`）**：在四重安全交集之上，按识别出的意图域裁剪核心工具集（保留按需扩展能力），并对每次工具执行套用统一监督器（只读瞬时故障最多退避重试 2 次；写工具严禁盲重且要求幂等键；校验错误返回结构化修复提示；记录每步分类与耗时）。舍弃“全量暴露所有工具 + 失败直接中止”，兼顾精度与韧性。 | [设计56 §3、§4.2](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#tool-orchestrator) | 已确认方向（`SRC-ORCH-01`） |
| `PROB-ORCH-04`、`PROB-ORCH-05` | 引入 **三档分层执行与 Plan-and-Execute DAG 编排器（`TaskOrchestratorService`）**：`direct` 零规划直答、`tool_loop` 单域 ReAct、`planned_dag` 动态生成 2～6 步结构化 DAG 计划并按拓扑层调度（无依赖只读并发、写步串行、计费步挂起 Temporal HITL），单步失败支持局部重试/可选步降级/最多 1 次动态重规划，汇总前执行轻量 Critic 自检。舍弃“无界递归自治多 Agent”，严格守住成本与可控性。 | [设计56 §2.2、§4.3、§4.4](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#task-orchestrator) | 多步非计费计划默认自动执行还是先弹出“确认计划”归 `OPEN-ORCH-01` **待确认**（建议默认自动执行，计费步继续强制 HITL） |
| `PROB-ORCH-06` | 通过既有 SSE 通道发射 `intent.classified`、`plan.created`、`plan.step.updated` 实时事件，并在 `run.completed` 与 `agent.context_manifests` 持久化完整意图与计划轨迹；前端对话流渲染可折叠的「任务编排计划卡片」。舍弃新建数据库表，实现零 DDL 审计与实时可视。 | [设计56 §4.5](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#plan-observability) | 已确认方向（`SRC-ORCH-01`） |

## 3. 软件需求规格（SRS）

### 3.1 功能需求

| 规格 ID | 对应问题或来源 | 触发与前置条件 | 系统行为、结果与例外 | 验证方法 |
| --- | --- | --- | --- | --- |
| `FR-ORCH-01` | `PROB-ORCH-01`、`SRC-ORCH-01` | 任意创作对话 Run 进入执行前 | **两级意图识别与复杂度分级**：识别主/次意图域（`qa_chat`、`knowledge_research`、`canvas_design`、`script_creation`、`media_generation`、`memory_preference`、`composite_workflow`）、执行复杂度（`direct` / `tool_loop` / `planned_dag`）、置信度 `confidence ∈ [0, 1]` 与 `missingSlots`。若用户已显式选择 Skill 或命中唯一精确业务契约，优先尊重显式契约；若置信度低于澄清阈值且存在缺失必填槽位（如未指明修改哪一集且无上下文线索），返回聚焦澄清问题而非盲目执行写操作。例外：轻量分类模型不可用或超时时自动降级确定性规则路由，不阻塞运行。 | 单元测试与路由集成测试 |
| `FR-ORCH-02` | `PROB-ORCH-01` | 未显式勾选 Skill 且未命中唯一工作室短语的常规对话 | **动态 Skill 语义推荐与绑定**：结合意图域与 `PrivateVectorIndexService.searchSkills()` 从当前项目已授权 Skill 目录中筛选 Top-K 候选并注入渐进式技能清单或高置信推荐提示，不强行锁死用户显式选中的其他 Skill。例外：无匹配或向量索引不可用时降级词法匹配或通用 Producer 模式。 | 单元测试与集成测试 |
| `FR-ORCH-03` | `PROB-ORCH-02` | 意图分类完成、准备进入 ReAct 或 DAG 单步执行前 | **意图驱动的动态工具集裁剪**：在既有四重权限交集（`Role ∩ Skill ∩ Stage ∩ MCP ∩ HITL`）内，按当前意图域或步骤 `allowed_tools` 裁剪暴露给模型的工具子集（`direct` 模式不暴露重型写工具；单域模式仅暴露对应领域核心工具 + 通用只读检索/记忆工具；复合模式按每个 DAG 步骤独立授予最小工具集）。例外：当模型在运行中明确请求跨领域扩展时，允许按授权边界扩展至对应域工具（不突破权限交集）。 | 单元测试与策略矩阵测试 |
| `FR-ORCH-04` | `PROB-ORCH-03` | Agent 发起任意 MCP 或内置工具调用时 | **工具调用执行监督与分类恢复**：统一包装工具调用：① 校验输入 Schema，参数错误返回带具体字段修复指引的结构化结果供模型自修复；② 仅对 `effect === 'read'` 工具在遇到瞬时网络超时/限流时执行最多 2 次指数退避重试；③ `effect === 'write'` 工具严禁盲目重试，强制携带确定性幂等键并遵循冲突熔断；④ `effect === 'billable'` 工具强制拦截转交 Temporal HITL 审批；⑤ 记录每步工具耗时、重试次数与错误分类。 | 单元测试与故障注入测试 |
| `FR-ORCH-05` | `PROB-ORCH-04`、`SRC-ORCH-02` | 意图路由判定复杂度为 `planned_dag`（跨 ≥ 2 个能力域或包含显式多阶段依赖），或显式指定已注册 Pipeline | **动态任务规划与 DAG 拓扑执行**：生成包含 `2..6` 个步骤的结构化 `TaskPlan`（每步含 `step_id`、`title`、`kind: retrieve|reason|tool|delegate|review|approval`、`role`、`depends_on`、`allowed_tools`、`optional`、`status`），经无环校验与权限预检后按拓扑层调度：同一层无依赖只读步骤并发执行，涉及画布/草稿写入步骤按序串行，计费步骤挂起等待 Go 权威审批，并将前置步骤精炼输出注入下游步骤上下文。例外：规划输出非法或成环时自动降级为单步 `tool_loop` 执行。 | 单元测试与多步编排集成测试 |
| `FR-ORCH-06` | `PROB-ORCH-04` | `TaskPlan` 执行过程中某一步骤失败、超时或依赖不可用 | **单步异常恢复与有界动态重规划**：按步骤属性分级处置：① 可选步骤失败时标记 `skipped` 并显式记录缺口，不中断主链路；② 必需步骤失败时先按策略局部重试（仅幂等/只读步）或触发最多 **1 次动态重规划（`maxReplans = 1`）**，保留已完成步骤成果，仅重排剩余未完成步骤；③ 仍无法恢复或审批被拒时，明确汇总已完成成果与未完成原因，严禁声称未成功的操作已完成。 | 故障注入集成测试 |
| `FR-ORCH-07` | `PROB-ORCH-05` | `planned_dag` 多步任务完成全部执行步骤、准备生成最终答复前 | **交付前轻量约束自检（Critic Gate）**：对照用户原始多子目标、L3 项目共享约定与已打开 `[E1]` 证据执行轻量一致性核查（并联动 `CitationVerifierService` 剥离伪造引用）；发现漏项或硬约束冲突时最多触发 1 次定向修正，超时或异常时安全放行已验证结果并记录告警。 | 单元测试与集成测试 |
| `FR-ORCH-08` | `PROB-ORCH-06` | 意图分类完成、任务计划创建、任一步骤状态切换及 Run 结束时 | **流式进度推送、持久化审计与前端展示**：通过既有 SSE 通道发射 `intent.classified`、`plan.created`、`plan.step.updated` 临时事件，并在 `run.completed` / `run.failed` 持久化最终 `intent` 与 `task_plan` 摘要，同时写入 `agent.context_manifests.manifest` JSONB 与 Langfuse Trace Span；前端对话流在复杂任务运行中与刷新后均展示可折叠的「任务编排计划卡片」。 | 前后端联测与组件单测 |

### 3.2 非功能需求

| 规格 ID | 质量属性与适用条件 | 指标、阈值或可判定约束 | 验证方法 |
| --- | --- | --- | --- |
| `NFR-ORCH-01` | 权限与安全零越界（全部意图路由、工具裁剪与任务编排路径） | ① 越权工具调用数为 `0`，静默扣费数为 `0`；② 编排器不得放大任意角色或 Skill 的工具权限；③ 外部工具返回与项目文档原文在跨步骤传递时保持不可信数据边界隔离，防止经规划步骤触发 Prompt Injection。 | 权限边界单测与安全审查 |
| `NFR-ORCH-02` | 时延与首字响应预算（不同复杂度路径） | ① `direct` 路径规则意图识别耗时 P95 `<= 20 ms`，零规划开销；② 触发网关轻量 LLM 意图兜底时 P95 `<= 800 ms`（单次超时硬顶 `3000 ms`）；③ `planned_dag` 计划生成 P95 `<= 2500 ms`（单次超时硬顶 `5000 ms`）（以上阈值均为目标基线，**待验证**，需上线压测校准）。 | 基准测试与 Trace 统计 |
| `NFR-ORCH-03` | 韧性、降级与成本硬顶（网关抖动、规划异常或死循环风险） | ① 轻量分类或规划模型不可用时 100% 平滑降级确定性规则路由 / `tool_loop`，零请求中断；② 严格强制 `maxPlanSteps <= 6`、`maxReplans <= 1`、每步独立超时及整轮 `maxTotalTurns` / `maxToolSteps` 硬顶，杜绝无限循环与 Token 失控。 | 故障注入测试与边界单测 |
| `NFR-ORCH-04` | 零运行时 DDL 与架构兼容 | ① 零新增 PostgreSQL 表或列，全部意图与计划审计复用 `agent.context_manifests` JSONB 与 `run.completed` 事件；② 保持既有单域 Skill、短剧工作室、画布 MCP 与 Temporal 审批契约 100% 向后兼容；③ 遵守 NestJS 5 层模块边界与 Temporal 沙箱纯净性门禁。 | 架构边界单测与回归测试 |

### 3.3 外部接口、数据与约束

- **`DR-ORCH-01`（编排状态与审计数据模型）**：
  - `IntentClassification`（主/次意图域、复杂度、置信度、推荐 Skill、缺失槽位、路由来源 `rule | llm | explicit`）与 `TaskPlanSnapshot`（计划 ID、版本/重规划次数、步骤列表与终态摘要）为 Agent 运行时结构化契约；
  - 持久化落盘归属 `agent.context_manifests.manifest`（单次运行审计真源）及 `run.completed` / `run.failed` 持久事件载荷（前端刷新回放真源），不额外建表。
- **`IR-ORCH-01`（SSE 事件与跨服务边界）**：
  - 复用既有 Go SSE 代理通道（`backend/internal/agent/adapter/http/public.go`），新增三类临时事件帧 `intent.classified`、`plan.created`、`plan.step.updated`（`id = ephemeral:<runId>:<seq>`），遵循既有 `500ms` 节流权限复核且不覆盖持久化 `Last-Event-ID` 断点；
  - 所有业务与画布副作用仍唯一经 Go MCP / Canvas MCP 与 Temporal HITL 执行，编排层不直连 Go 业务库；详细协议结构由[设计56 §4.5](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#plan-observability)维护。

### 3.4 生命周期需求

1. **灰度与回退**：通过环境变量开关（如 `GLOWLOOM_AGENT_ORCHESTRATOR_MODE=auto|rule_only|off`）支持按环境灰度开启 LLM 意图分类与动态 DAG 编排；关闭时瞬间回退既有确定性路由与单循环 ReAct，无数据迁移回滚成本。
2. **版本兼容与静态模板演进**：保留 `PipelineRegistry` 对显式声明式 JSON 模板的校验与加载能力，使固定 SOP（如六阶段短剧流水线）与动态 `TaskPlan` 共用同一套 `TaskOrchestratorService` 拓扑执行内核，消除双轨维护。
3. **运维可观测**：采集意图分布、分类降级率、工具裁剪前后数量对比、工具重试/自修复成功率、DAG 触发率、重规划率与 Critic 修正率，接入既有日志与 Langfuse Trace。

## 4. 需求来源、验证、追溯与变更

### 4.1 需求来源与待确认清单

| 来源 / 决策点 | 内容与基线 | 状态 |
| --- | --- | --- |
| `SRC-ORCH-01` | 2026-12-07 用户明确指出当前服务缺少意图识别、工具调用治理与完整智能体任务编排，并要求先按项目知识库规范沉淀完整文档链 | 已确认（本轮范围仅文档沉淀，不含业务代码改动与 Git 提交） |
| `SRC-ORCH-02` | 承接[需求33](33-Agent服务架构重构与技术选型需求.md)运行时契约、[需求34](34-AI短剧制作多Agent编排需求.md)短剧多 Agent 职责、[需求37](37-Agent短期记忆与长期记忆需求.md) L0–L3 记忆与冲突裁决规则 | 已确认 |
| `OPEN-ORCH-01` | 当 `planned_dag` 包含非计费多步写操作（如批量建画布节点）时，是默认自动按计划推进并实时展示步骤条，还是先暂停等待用户点击“确认计划” | **待确认**（建议延续“画布非计费全自动同步、计费动作强制 HITL 审批”原则，默认自动执行并支持中途停止） |
| `OPEN-ORCH-02` | 低置信度触发反问澄清的默认置信度阈值（建议 `0.55`）与触发条件是否允许按场景微调 | **待确认** |
| `OPEN-ORCH-03` | 需求38 / 设计56 / PRD39 评审通过后，是否新立专项 `Plan48` 承接代码落地与联验 | **待确认** |

### 4.2 规格到设计、PRD 与实施的追溯矩阵

| 规格 ID | 来源与基线 | 设计章节 / DEC ID | PRD 交付项或验收项 | Plan 任务、验证与证据 |
| --- | --- | --- | --- | --- |
| `FR-ORCH-01` | `PROB-ORCH-01`、`SRC-ORCH-01` | [设计56 §4.1](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#intent-router) · `DEC-ORCH-01`、`DEC-ORCH-02` | [PRD39 AC-ORCH-01、AC-ORCH-02](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) | Plan 待立项（待确认） |
| `FR-ORCH-02` | `PROB-ORCH-01`、`SRC-ORCH-01` | [设计56 §4.1.3](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#intent-router) · `DEC-ORCH-01` | [PRD39 AC-ORCH-01](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) | Plan 待立项（待确认） |
| `FR-ORCH-03` | `PROB-ORCH-02`、`SRC-ORCH-01` | [设计56 §4.2.1](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#tool-orchestrator) · `DEC-ORCH-03` | [PRD39 AC-ORCH-03](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) | Plan 待立项（待确认） |
| `FR-ORCH-04` | `PROB-ORCH-03`、`SRC-ORCH-01` | [设计56 §4.2.2](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#tool-orchestrator) · `DEC-ORCH-03` | [PRD39 AC-ORCH-04](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) | Plan 待立项（待确认） |
| `FR-ORCH-05` | `PROB-ORCH-04`、`SRC-ORCH-02` | [设计56 §4.3](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#task-orchestrator) · `DEC-ORCH-04` | [PRD39 AC-ORCH-05](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) | Plan 待立项（待确认） |
| `FR-ORCH-06` | `PROB-ORCH-04`、`SRC-ORCH-01` | [设计56 §4.3.3](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#task-orchestrator) · `DEC-ORCH-04` | [PRD39 AC-ORCH-06](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) | Plan 待立项（待确认） |
| `FR-ORCH-07` | `PROB-ORCH-05`、`SRC-ORCH-02` | [设计56 §4.4](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#critic-gate) · `DEC-ORCH-05` | [PRD39 AC-ORCH-07](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) | Plan 待立项（待确认） |
| `FR-ORCH-08` | `PROB-ORCH-06`、`SRC-ORCH-01` | [设计56 §4.5](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#plan-observability) · `DEC-ORCH-06` | [PRD39 AC-ORCH-08](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) | Plan 待立项（待确认） |
| `NFR-ORCH-01`～`04`、`DR-ORCH-01`、`IR-ORCH-01` | `SRC-ORCH-01`、`SRC-ORCH-02` | [设计56 §1、§4、§5、§6](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#6-技术验证) · `DEC-ORCH-01`～`06` | [PRD39 AC-ORCH-01～08](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac) | Plan 待立项（待确认） |

需求工程与质量属性分别参考 [ISO/IEC/IEEE 29148](https://www.iso.org/standard/72089.html) 和 [ISO/IEC 25010](https://www.iso.org/standard/78176.html)。

[返回需求导航](00-需求导航.md) · [主设计56](../design/56-Agent意图识别与工具调用及任务编排架构设计.md) · [产品验收 PRD39](../prd/39-Agent意图识别与工具调用及任务编排.md)
