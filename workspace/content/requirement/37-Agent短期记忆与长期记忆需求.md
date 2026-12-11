# Agent 短期记忆与长期记忆需求

> 2026-12-07 · 需求评审稿。面向织光（Glowloom）创作者、短剧协作团队与 Agent 平台研发，定义创作 Agent 的短期记忆、长期记忆与项目共享权威记忆协同边界及软件需求规格（SRS）。
>
> **关联文档**：[主设计55 · Agent 短期记忆与长期记忆架构设计](../design/55-Agent短期记忆与长期记忆架构设计.md) · [产品交付 PRD38](../prd/38-Agent短期记忆与长期记忆.md#mem-ac) · [需求33 · Agent 服务架构重构](33-Agent服务架构重构与技术选型需求.md) · [需求19 · 完整创作 Agent 与项目知识库](19-完整创作Agent与Skill多Agent需求.md) · [设计53 · Agent 推理链路与工具调用及 MCP 与 RAG 协同](../design/53-Agent推理链路与工具调用及MCP与RAG协同设计.md) · 实施计划：[Plan51](../plan/51-Agent记忆模块实施计划.md)

## 1. 背景、利益相关方、系统边界与问题证据

### 1.1 业务背景与利益相关方

织光（Glowloom）的对话工作台、无限画布与短剧工作室依赖持续多轮且跨会话的创作协作：创作者往往在单个会话中连续迭代剧本、拆镜与画布布局，也会在同一个项目下跨天、跨会话继续推进不同分集或镜头；同时，个人长期创作习惯（如回答详略、偏爱的节奏与画面语言）与团队共同确认的“项目约定 / 镜头约定”并存。

| 利益相关方 | 核心诉求 | 关注边界 |
| --- | --- | --- |
| 个人创作者 / 导演 / 编剧 | 长对话不断片、新开会话仍记得本项目近期已定思路；能查看、修改和随时删除 Agent 记住的个人偏好 | 记忆透明可控、可一键遗忘；新指令能立刻覆盖旧习惯 |
| 短剧团队成员与项目负责人 | 团队确认的项目红线设定在全项目内稳定生效，不被某位成员的个人偏好或过期会话摘要推翻 | L3 项目约定归 Go 权威控制面，资料撤权后不得经记忆旁路泄露原文 |
| Agent 与后端研发 / 运维 | 在零新增 DDL 的前提下收口现有表与代码断层，保证每次运行装配了哪些记忆可审计、可排障、故障时安全降级 | 严格遵守 `glowloom_agent` 权限红线、Token 预算与异步非阻塞 |

### 1.2 系统边界与外部依赖

- **本系统负责**：单次运行工作记忆（L0）、单会话短期记忆与滚动压缩（L1）、创作者个人与项目级长期偏好（L2-A）、同项目跨会话情节记忆召回与时间衰减（L2-B）、与 L3 项目共享约定的冲突裁决、记忆失效/遗忘联动，以及每轮装配清单审计。
- **外部依赖与不越界红线**：
  - **Go 权威控制面**：继续独占 `workspace.project_memory_revision`（项目约定/镜头约定）、项目证据原文与实时 ACL（见[设计50](../design/50-创作项目知识库设计.md)）；前端记忆管理请求必须经 Go 鉴权后通过内部 gRPC 转发 Agent。
  - **PostgreSQL 唯一真源**：完全复用 `backend/db/schema/18-agent-runtime.sql`（`agent.context_summaries`、`agent.user_preferences`、`agent.context_manifests`）与 `29-project-evidence.sql`（`workspace.project_memory_revision`），禁止运行期动态 DDL。
  - **Milvus 私有加速索引**：`agent_memory_index` 仅作语义召回加速层，不作为授权或事实真源；与项目知识库集合 `agent_project_evidence` 严格隔离。

### 1.3 现状断层与代码实证

基于 2026-12-07 仓库主线源码（`fd8de9ffe`）核查，数据库已预埋记忆相关表结构，但运行链路存在 6 处可复现的真实断层：

| 问题 ID | 谁在什么场景遇到问题 | 现状、影响与证据 |
| --- | --- | --- |
| `PROB-MEM-01` | 创作者在长会话中连续迭代超过 6～10 轮或触发 Token 预算阈值时 | `ContextCompactorService.compactSessionIfNeeded()`（`agent/src/modules/context/context-compactor.service.ts`）已实现但未接入 `SessionService` 主链路；运行结束后仅做简单首尾截断拼接，既未在 `compactionRecommended === true` 时生成结构化区间摘要，也缺少多条旧摘要的合并防膨胀机制，导致长会话早期关键结论被硬裁丢弃。 |
| `PROB-MEM-02` | 系统向真实 PostgreSQL 写入会话摘要 `agent.context_summaries` 时 | `backend/db/schema/18-agent-runtime.sql` 第 114 行强制约束 `CHECK (prompt_digest ~ '^[a-f0-9]{64}$')`，但 `agent/src/modules/session/session.service.ts` 第 2380 行写入 `promptDigest: inputDigest.slice(0, 16)`（仅 16 位），在真实数据库约束下必定触发 `CHECK` 违约失败。 |
| `PROB-MEM-03` | 创作者在同一项目下新开会话继续创作时 | `ContextMemoryRepository.listActiveSummaries(sessionId)` 仅按当前 `session_id` 查询，缺少同 `(org_id, actor_id, project_id)` 跨会话情节摘要召回，创作者不得不反复重述本项目此前会话已确定的风格与创作结论。 |
| `PROB-MEM-04` | 创作者希望沉淀个人写作/分镜偏好或修正 Agent 长期习惯时 | `agent.user_preferences` 表已建立唯一约束与作用域字段，但 `ContextMemoryRepository` 仅有读方法，无写入/更新/软删除仓储方法、无 gRPC/HTTP 管理接口、无对话显式偏好提炼，也无前端“个人记忆与偏好”管理入口，表长期为空。 |
| `PROB-MEM-05` | 项目资料撤权/换版、项目约定更新、会话删除或用户撤回偏好后 | 缺少统一失效与遗忘闭环：`context_summaries.invalidated_at` 未随 `project_evidence_changed` / `project_memory_changed` 联动失效，且未同步调用 `PrivateVectorIndexService.deleteMemory()` 清理 Milvus `agent_memory_index`，存在过时或已撤权认知污染后续回答的风险。 |
| `PROB-MEM-06` | 研发或支持排查“为何 Agent 这次遵循/忽略了某条偏好或历史结论”时 | `agent.context_manifests` 表已存在但 `session.service.ts` 未在每轮装配后落盘，无法事后追溯当次运行实际注入了哪些短期摘要、长期偏好、跨会话记忆与项目约定版本。 |

## 2. 解决思路、取舍与对应设计

| 问题 ID | 解决思路及取舍 | 对应设计章节 | 确认来源或待确认事项 |
| --- | --- | --- | --- |
| `PROB-MEM-01`、`PROB-MEM-02` | 建立 **L0 工作记忆 + L1 会话短期记忆** 闭环：L0 在 ReAct 循环内保真思考签名并动态折叠超长工具结果；L1 将 `ContextCompactorService` 接入运行结束异步管线，保留最近 4 轮完整原文，对更早区间生成结构化 `summary_json`（严格 64 位 SHA-256 `input_digest`/`prompt_digest`），活跃摘要超 4 条执行 Roll-up 合并。舍弃“全量原始对话无限拼接”和“仅固定截断不总结”，兼顾长程连续性与 Token 成本。 | [设计55 §2.1、§4.1、§4.2](../design/55-Agent短期记忆与长期记忆架构设计.md#short-term-memory) | 已确认方向（`SRC-MEM-01`）；精确触发阈值（6 轮 / 78% 窗口）上线后按实测校准（待验证） |
| `PROB-MEM-03` | 建立 **L2-B 跨会话情节记忆**：按 `(org_id, actor_id, project_id)` 排除当前会话查询有效历史摘要，采用“向量/词法混合相似度 + 指数时间衰减 + 决策权重”重排取 Top-3，并设 `<= 1200 tokens` 且 `<= 8%` 可用输入窗口的独立预算帽。舍弃“跨成员共享个人会话摘要”，确保个人草稿与未定思路不泄露给其他协作者。 | [设计55 §3、§4.3.2](../design/55-Agent短期记忆与长期记忆架构设计.md#cross-session-memory) | 已确认方向（`SRC-MEM-01`）；跨会话摘要归档与物理清理天数**待确认** |
| `PROB-MEM-04` | 建立 **L2-A 创作者显式长期偏好** 用户主权体系：提供 `actor` 全局与 `project` 项目两级偏好 CRUD 接口及前端面板，并与 Go 持有的“项目约定（L3）”在入口与文案上清晰区隔；对话中仅响应明确持久信号或受控工具写入，并给出可见可一键撤销的提示。舍弃“黑盒静默猜偏好且不告知用户”，避免不可控幻觉偏好污染创作。 | [设计55 §4.3.1、§4.5](../design/55-Agent短期记忆与长期记忆架构设计.md#user-preferences) | 显式 CRUD 与明示指令写入为建议基线；是否开放“后台隐式自动总结偏好（默认关闭）”**待确认** |
| `PROB-MEM-05` | 建立 **6 级冲突仲裁金字塔 + 失效/遗忘双保险闭环**：明文约定 L3 项目约定高于 L2 个人偏好与 L1/L2 摘要；任何偏好删除、项目约定/证据变更立即更新 PG `deleted_at`/`invalidated_at` 并异步清理 Milvus；检索时强制以 PG 实时有效白名单做交集过滤，确保撤回 0 毫秒生效。 | [设计55 §3、§4.4](../design/55-Agent短期记忆与长期记忆架构设计.md#memory-invalidation) | 强约束，承接 `需求19` 与 `设计50` 权限红线 |
| `PROB-MEM-06` | 打通 `agent.context_manifests` 每轮幂等落盘，扩展记录纳入的 L1 摘要 ID、L2 跨会话记忆 ID、命中偏好 Key、L3 项目约定版本与裁剪计数。舍弃仅打临时日志，确保可跨重启复查与离线评测回归。 | [设计55 §4.6](../design/55-Agent短期记忆与长期记忆架构设计.md#manifest-audit) | 已确认方向（`SRC-MEM-01`） |

## 3. 软件需求规格（SRS）

### 3.1 功能需求

| 规格 ID | 对应问题或来源 | 触发与前置条件 | 系统行为、结果与例外 | 验证方法 |
| --- | --- | --- | --- | --- |
| `FR-MEM-01` | `PROB-MEM-01`、`FR-AGV2-04` | 单次 Run 进入 Pi ReAct 多步工具调用循环，或主 Agent 委派子专家执行 | **L0 工作记忆管理**：同轮循环内完整保留 `thinking` 块与供应商签名（跨轮组装时彻底剥离）；当循环内上下文逼近 `availableInputTokens` 时，保留最近 6 条交互并从最早 `toolResult` 起按预览长度渐进折叠，且保持 `toolCall`/`toolResult` 成对完整；子专家仅获授独立步数配额与精简历史，仅回传精炼结论。例外：单条消息无法继续折叠时安全截断并记录诊断计数，不得破坏协议结构。 | 单元测试与集成测试 |
| `FR-MEM-02` | `PROB-MEM-01`、`PROB-MEM-02` | Run 完成落库后，且本轮 `compactionRecommended === true` 或距上次已压缩 `through_seq` 新增未压缩轮次 ≥ 6 | **L1 会话短期记忆滚动压缩与合并**：保留最近 4 轮完整原始消息不压缩，将 `[lastCompactedSeq + 1, totalTurns - 4]` 区间压缩为结构化 `summary_json`（含 `schemaVersion`、`text`、`goals`、`decisions`、`openQuestions`、`canvasRefs`、`evidenceCitations`），以合法 64 位小写 SHA-256 `input_digest` 与 `prompt_digest` 幂等写入 `agent.context_summaries` 并同步写入 Milvus `agent_memory_index`。当同一会话有效摘要超过 4 条时，自动将最早 3 条执行 Roll-up 合并为单条高层区间摘要，并将旧摘要置 `invalidated_at = now()` 及清理旧向量。例外：轻量摘要模型失败或无预算时，自动降级为确定性抽取，不得阻塞对话主流程。 | 单元测试、真实 PostgreSQL 约束测试 |
| `FR-MEM-03` | `PROB-MEM-04` | 已登录且对目标项目有访问权限的创作者打开“个人记忆与偏好”面板或调用偏好管理接口 | **L2-A 创作者显式偏好管理**：支持按当前 `(org_id, actor_id)` 列出全部 `actor` 全局偏好与当前项目 `project` 偏好；支持新增、覆盖更新单条偏好（`scope`、`pref_key`、`pref_value`，受键长/值长与条数上限约束）以及软删除（`deleted_at = now()`）。前端须清晰区分“个人记忆与偏好（仅自己可见）”与“项目约定（团队共享）”。例外：越权访问他人偏好或非法参数返回明确错误，不泄露他人数据存在性。 | 接口测试、前端交互测试与权限测试 |
| `FR-MEM-04` | `PROB-MEM-04` | 创作者在对话中发出明确持久偏好指令（如“以后都按……”“记住我喜欢……”）或触发受控记忆工具 | **对话内偏好提炼与透明撤销**：Agent 通过受控工具/提炼器写入或遗忘对应 `agent.user_preferences` 记录（标注 `source_run_id`），并在本次 SSE/消息反馈中输出轻量透明提示（含偏好内容摘要与一键撤销/管理入口）。系统不得在无用户确认的情况下将个人偏好静默写入 L3 项目约定。例外：无法确定作用域（全局还是仅本项目）时默认落入当前项目级偏好或提示用户调整。 | 集成测试与前端演示 |
| `FR-MEM-05` | `PROB-MEM-03` | 创作者在同一项目下发起新一轮对话（尤其是新开会话），且存在同 `(org_id, actor_id, project_id)` 的其他历史会话有效摘要 | **L2-B 跨会话情节记忆召回与限额注入**：仅从同一 `(org_id, actor_id, project_id)` 排除当前 `session_id` 的有效摘要（`invalidated_at IS NULL`）中取近期候选，结合当前用户输入执行语义/词法混合检索，并按“相似度 × 指数时间衰减 × 决策权重”重排选取 Top-K（默认 Top-3），以独立分组注入上下文，总 Token 预算严格不超过可用输入窗口的 `8%` 且 `<= 1200 tokens`。例外：无历史摘要或预算不足时静默跳过，绝不挤占当前证据 `[E1]` 与最近完整轮次。 | 单元测试与跨会话集成测试 |
| `FR-MEM-06` | `PROB-MEM-05`、`SRC-MEM-02` | 同一轮次装配中同时存在用户当前指令、L3 项目约定、项目证据 `[E1]`、L2 偏好、L1 摘要与 L2 跨会话记忆，且内容存在潜在冲突 | **L3 权威保护与 6 级冲突裁决**：Go 传入的 L3 项目约定（`workspace.project_memory_revision`）固定注入 `ContextAssembler` Layer 4 不可裁剪区；System Prompt 与上下文结构明确声明 6 级裁决优先级：`当前用户指令 > L3 项目共享约定 > 已授权项目证据 [E1] > L2 显式偏好（project > actor） > L1 当前会话（最近轮次 > 区间摘要） > L2 跨会话情节记忆`。Agent 对 L3 保持只读，禁止静默修改或撤回团队约定。 | 单元测试与 Prompt 契约检查 |
| `FR-MEM-07` | `PROB-MEM-05` | 发生以下任一事件：用户删除/覆盖偏好、会话删除、Run 检测到 `project_evidence_changed` 或 `project_memory_changed` | **记忆失效与遗忘闭环**：立即在 PostgreSQL 标记对应记录 `deleted_at = now()` 或 `invalidated_at = now()`，并调用 `PrivateVectorIndexService.deleteMemory()` 清理 Milvus `agent_memory_index` 对应向量；即便 Milvus 删除短暂失败，检索阶段强制使用 PG 实时查询出的有效白名单过滤向量命中，确保已删/已失效记忆 0 毫秒不可见。 | 单元测试与故障注入测试 |
| `FR-MEM-08` | `PROB-MEM-06` | 每轮 `ContextAssemblerService.assemble()` 完成上下文组装并准备调用模型 | **装配清单持久化审计**：将本轮 `ContextManifest`（含 `run_id`、`session_id`、`model_key`、`reasoning_effort`、`token_budget`、`includedSummaryIds`、`includedCrossSessionMemoryIds`、`includedPreferenceKeys`、`projectMemoryVersion`、`includedEvidenceCitations`、`droppedHistoryCount`、`droppedEvidenceCount`、`compactionRecommended`）幂等落盘至 `agent.context_manifests`。例外：落盘失败记结构化告警日志，不中断当次推理答复。 | 真实 PostgreSQL 集成测试与检查 |

### 3.2 非功能需求

| 规格 ID | 质量属性与适用条件 | 指标、阈值或可判定约束 | 验证方法 |
| --- | --- | --- | --- |
| `NFR-MEM-01` | 安全与隐私隔离（全部个人偏好、会话摘要与跨会话召回路径） | ① 跨 `org_id`、跨 `actor_id`、跨 `project_id` 记忆泄露数必须为 `0`；② L1/L2 记忆正文禁止复制受 Go ACL 保护的大段项目剧本/资料原文（仅保留诉求、结论与 `[E1]` 引用标识）；③ 持久化与流式提示前剔除密钥、令牌与内部凭据；④ Milvus 命中必须回表 PG 复核有效态。 | 权限隔离单测、代码审查与集成测试 |
| `NFR-MEM-02` | 性能与响应时延（常规会话装配及异步记忆沉淀） | 热路径上下文记忆读取与混合排序附加时延目标 P95 `<= 120 ms`（单会话 ≤ 200 条消息、同项目跨会话候选 ≤ 24 条，**待验证**，需在隔离 PostgreSQL + Milvus 环境压测校准）；L1 滚动压缩、向量 upsert/delete 与 `context_manifests` 落盘均在主推理流之外异步执行，不增加 SSE 首字时延。 | 基准测试与链路 Trace 观测 |
| `NFR-MEM-03` | 可靠性与降级能力（Milvus、轻量摘要模型或 Redis 瞬时故障时） | ① Milvus 不可用或未配置时，记忆召回自动降级为本地中文二元组词法排序，错误率为 `0`；② 轻量摘要模型不可用或无预算时，自动降级为确定性结构化摘要抽取；③ 任意异步记忆写入或清理失败均记录结构化日志并允许幂等重试，不导致用户对话 Run 失败。 | 故障注入单测与集成测试 |
| `NFR-MEM-04` | 架构兼容性与数据契约（数据库 schema 与服务边界） | ① 零新增业务库 DDL，严格满足 `backend/db/schema/18-agent-runtime.sql` 全部 `CHECK`、外键与部分唯一索引约束；② `glowloom_agent` 角色仍对 `workspace.*` 与账务表零写权限；③ 保持与现有 `ContextAssembler` 8 层契约和 `design/53` 推理链路向后兼容。 | Schema 约束测试与架构边界测试 |

### 3.3 外部接口、数据与约束

- **`DR-MEM-01`（数据权威与存储分工）**：
  - `agent.service_public_messages`、`agent.context_summaries`、`agent.user_preferences`、`agent.context_manifests` 由 Agent 服务读写，作为 L1/L2 及审计唯一真源；
  - `workspace.project_memory_revision` 由 Go 控制面独占写入，作为 L3 项目共享权威记忆唯一真源；
  - Milvus `agent_memory_index` 仅存 L1/L2 脱敏短文本向量与元数据（`org_id`、`actor_id`、`project_id`、`session_id`、`kind`），不存项目原文，不构成读取授权。
- **`DR-MEM-02`（数据保留与淘汰约束）**：
  - `agent.user_preferences` 长期保留直至用户主动软删除或账号注销清理；
  - `agent.context_summaries` 经 Roll-up 合并或项目变更置 `invalidated_at` 后立即退出召回；跨会话召回以 30 天为指数衰减特征周期（超过 90 天自然低权沉降）；已失效摘要与 `context_manifests` 的物理归档/清理保留天数**待确认**（建议 180 天，待运维评审）。
- **`IR-MEM-01`（服务通信与权限接口约束）**：
  - 前端仅经 Go HTTP API（`/api/projects/:pid/agent/memory/preferences*`）管理个人与项目级偏好，由 Go 完成登录态、组织与项目访问权限校验；
  - Go 与 Agent 间通过 `runtime.proto` 新增的强类型 gRPC 方法通信，透传 `actor_id`、`org_id`、`project_id` 与 `traceparent`；
  - 详细字段、错误码与协议定义由[设计55 §4.5](../design/55-Agent短期记忆与长期记忆架构设计.md#api-contracts)维护。

### 3.4 生命周期需求

1. **上线迁移与兼容**：因零新增表结构变更（`NFR-MEM-04`），历史空表与既有会话可直接平滑接入；修复 `prompt_digest` 64 位约束前若测试库存在历史脏数据，按 `invalidated_at` 或重建策略隔离处理，无需停服迁移。
2. **运维监控与故障恢复**：需采集 L1 压缩触发次数/降级率、Milvus 召回降级率、偏好 CRUD 次数、失效清理失败率及 `context_manifests` 写入成功率；Milvus 向量与 PG 发生瞬时不一致时，PG 白名单二次过滤确保线上正确性，并支持按 `(org_id, actor_id)` 幂等重建记忆向量索引。
3. **数据删除与账号退出**：创作者删除单条偏好、删除会话、被移出项目或注销账号时，必须按主体/项目维度触发软删除或失效并同步撤销可见性，满足[用户系统账号生命周期](../requirement/02-用户系统需求.md)隐私要求。

## 4. 需求来源、验证、追溯与变更

### 4.1 需求来源与待确认清单

| 来源 / 决策点 | 内容与基线 | 状态 |
| --- | --- | --- |
| `SRC-MEM-01` | 2026-12-07 用户明确指出当前系统缺少短期记忆与长期记忆设计，要求先按项目知识库规范输出完整需求、架构设计与 PRD 文档，再评估进入实施 | 已确认（本轮范围仅文档沉淀，不含代码改动与 Git 提交） |
| `SRC-MEM-02` | 继承[需求33](33-Agent服务架构重构与技术选型需求.md) `FR-AGV2-04`（上下文预算与长期记忆边界）及[需求19](19-完整创作Agent与Skill多Agent需求.md)项目取证与项目约定权威规则 | 已确认 |
| `OPEN-MEM-01` | 对话中除“明确指令（如记住/以后都）”外，是否开放“后台隐式自动总结个人偏好（默认关闭、用户可开关）” | **待确认**（建议首期仅显式管理 + 明确指令提炼，隐式总结二期评估） |
| `OPEN-MEM-02` | `agent.context_summaries`（已失效记录）与 `agent.context_manifests` 的物理清理/归档保留期（建议 180 天） | **待确认** |
| `OPEN-MEM-03` | 需求37 / 设计55 / PRD38 评审通过后，是否新立专项 `Plan47` 承接分阶段代码实施与真库联验 | **待确认** |

### 4.2 规格到设计、PRD 与实施的追溯矩阵

| 规格 ID | 来源与基线 | 设计章节 / DEC ID | PRD 交付项或验收项 | Plan 任务、验证与证据 |
| --- | --- | --- | --- | --- |
| `FR-MEM-01` | `PROB-MEM-01`、`SRC-MEM-02` | [设计55 §4.1](../design/55-Agent短期记忆与长期记忆架构设计.md#l0-working-memory) · `DEC-MEM-01` | [PRD38 AC-MEM-01](../prd/38-Agent短期记忆与长期记忆.md#mem-ac) | [Plan51](../plan/51-Agent记忆模块实施计划.md) |
| `FR-MEM-02` | `PROB-MEM-01`、`PROB-MEM-02`、`SRC-MEM-01` | [设计55 §4.2](../design/55-Agent短期记忆与长期记忆架构设计.md#l1-session-memory) · `DEC-MEM-02`、`DEC-MEM-04` | [PRD38 AC-MEM-01](../prd/38-Agent短期记忆与长期记忆.md#mem-ac) | [Plan51](../plan/51-Agent记忆模块实施计划.md) |
| `FR-MEM-03` | `PROB-MEM-04`、`SRC-MEM-01` | [设计55 §4.3.1、§4.5](../design/55-Agent短期记忆与长期记忆架构设计.md#user-preferences) · `DEC-MEM-06` | [PRD38 AC-MEM-03](../prd/38-Agent短期记忆与长期记忆.md#mem-ac) | [Plan51](../plan/51-Agent记忆模块实施计划.md) |
| `FR-MEM-04` | `PROB-MEM-04`、`SRC-MEM-01` | [设计55 §4.3.1](../design/55-Agent短期记忆与长期记忆架构设计.md#user-preferences) · `DEC-MEM-06` | [PRD38 AC-MEM-04](../prd/38-Agent短期记忆与长期记忆.md#mem-ac) | [Plan51](../plan/51-Agent记忆模块实施计划.md) |
| `FR-MEM-05` | `PROB-MEM-03`、`SRC-MEM-01` | [设计55 §4.3.2](../design/55-Agent短期记忆与长期记忆架构设计.md#cross-session-memory) · `DEC-MEM-05` | [PRD38 AC-MEM-02](../prd/38-Agent短期记忆与长期记忆.md#mem-ac) | [Plan51](../plan/51-Agent记忆模块实施计划.md) |
| `FR-MEM-06` | `PROB-MEM-05`、`SRC-MEM-02` | [设计55 §3、§4.3.3](../design/55-Agent短期记忆与长期记忆架构设计.md#conflict-precedence) · `DEC-MEM-03` | [PRD38 AC-MEM-05](../prd/38-Agent短期记忆与长期记忆.md#mem-ac) | [Plan51](../plan/51-Agent记忆模块实施计划.md) |
| `FR-MEM-07` | `PROB-MEM-05`、`SRC-MEM-02` | [设计55 §4.4](../design/55-Agent短期记忆与长期记忆架构设计.md#memory-invalidation) · `DEC-MEM-05` | [PRD38 AC-MEM-05、AC-MEM-06](../prd/38-Agent短期记忆与长期记忆.md#mem-ac) | [Plan51](../plan/51-Agent记忆模块实施计划.md) |
| `FR-MEM-08` | `PROB-MEM-06`、`SRC-MEM-01` | [设计55 §4.6](../design/55-Agent短期记忆与长期记忆架构设计.md#manifest-audit) · `DEC-MEM-06` | [PRD38 AC-MEM-07](../prd/38-Agent短期记忆与长期记忆.md#mem-ac) | [Plan51](../plan/51-Agent记忆模块实施计划.md) |
| `NFR-MEM-01`～`04`、`DR-MEM-01`～`02`、`IR-MEM-01` | `SRC-MEM-01`、`SRC-MEM-02` | [设计55 §1、§4、§5、§6](../design/55-Agent短期记忆与长期记忆架构设计.md#6-技术验证) · `DEC-MEM-01`～`06` | [PRD38 AC-MEM-01～08](../prd/38-Agent短期记忆与长期记忆.md#mem-ac) | [Plan51](../plan/51-Agent记忆模块实施计划.md) |

需求工程与质量属性分别参考 [ISO/IEC/IEEE 29148](https://www.iso.org/standard/72089.html) 和 [ISO/IEC 25010](https://www.iso.org/standard/78176.html)。

[返回需求导航](00-需求导航.md) · [主设计55](../design/55-Agent短期记忆与长期记忆架构设计.md) · [产品验收 PRD38](../prd/38-Agent短期记忆与长期记忆.md)
