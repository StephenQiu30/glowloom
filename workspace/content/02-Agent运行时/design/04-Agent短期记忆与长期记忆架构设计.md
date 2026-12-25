---
owner: agent
status: draft
---

# Agent 短期记忆与长期记忆架构设计

> **状态**：2026-12-07 · 架构设计评审稿（待评审通过后立项实施）。
> **关联文档**：[需求37 · Agent 短期记忆与长期记忆需求](../requirement/04-Agent短期记忆与长期记忆需求.md) · [PRD38 · Agent 短期记忆与长期记忆](../prd/03-Agent短期记忆与长期记忆.md#mem-ac) · [设计48 · Agent 服务 Pi 架构与技术选型](01-Pi架构与技术选型设计.md) · [设计50 · 创作项目知识库设计](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md) · [设计53 · Agent 推理链路与工具调用及 MCP 与项目取证](03-Agent推理链路与工具调用及MCP与RAG协同设计.md) · [设计54 · Agent 服务 AI 运行时网关与 Prisma 数据层](02-AI运行时网关与Prisma数据层设计.md)

本设计承接[需求37](../requirement/04-Agent短期记忆与长期记忆需求.md)的全部软件需求规格（`FR-MEM-01`～`08`、`NFR-MEM-01`～`04`、`DR-MEM-01`～`02`、`IR-MEM-01`），作为[设计53 §4.2](03-Agent推理链路与工具调用及MCP与RAG协同设计.md#42-context-工程与-8-层装配管线)的专项深化，系统定义织光（Glowloom）创作 Agent 的 **L0–L3 四层记忆架构**、**6 级冲突仲裁规则**、**零 DDL 数据库复用方案**、**失效与遗忘闭环**及**每轮可审计装配清单**。

---

## 1. 设计目标、约束与对应规格

### 1.1 设计目标

1. **长对话不失忆且不爆窗**：在单次 ReAct 循环内（L0）保真思考签名并动态折叠超长工具结果；在跨轮会话内（L1）以滚动结构化摘要与 Roll-up 合并替代无序硬截断，并修复当前 `prompt_digest` 16 位截断触发 PostgreSQL `CHECK` 违约的缺陷。
2. **同项目跨会话无缝衔接**：基于同一 `(org_id, actor_id, project_id)` 召回历史会话关键创作结论（L2-B），通过词法相似度、时间衰减与决策权重重排，在严格预算帽内平稳注入，解决新开会话失忆问题。
3. **创作者长期偏好透明可控**：围绕 `agent.user_preferences` 建立 `actor` 全局与 `project` 项目两级偏好（L2-A），打通显式管理 API/UI 与对话明示指令受控写入，支持随时查看、修改与一键遗忘。
4. **权威优先与 0 延迟撤权遗忘**：严守 Go 持有的 L3 项目共享约定（`workspace.project_memory_revision`）权威不可覆盖、不可被 Agent 静默改写；偏好删除或项目证据/约定变更即时失效，且由 PG 实时白名单兜底确保 0 毫秒不可见。
5. **全链路可审计**：每轮运行将记忆装配明细落盘至 `agent.context_manifests`，支持线上排障与质量回归评估。

### 1.2 对应需求规格与专项职责分工

| 规格来源 | 覆盖条目 | 本设计承接职责 | 协同专题设计 |
| --- | --- | --- | --- |
| [需求37](../requirement/04-Agent短期记忆与长期记忆需求.md) | `FR-MEM-01`～`08`、`NFR-MEM-01`～`04`、`DR-MEM-01`～`02`、`IR-MEM-01` | L0–L3 四层记忆体系、滚动压缩与 Roll-up、偏好 CRUD 与明示提炼、跨会话混合衰减召回、6 级冲突裁决、失效遗忘联动与 `context_manifests` 审计 | 本设计为主设计 |
| [需求33](../requirement/01-Agent服务架构重构与技术选型需求.md) | `FR-AGV2-04` | 与 `ContextAssemblerService` 8 层装配管线及 `TokenBudgetService` 预算模型无缝衔接 | [设计53](03-Agent推理链路与工具调用及MCP与RAG协同设计.md)（CoT/ReAct、Tool Calling、项目取证） · [设计54](02-AI运行时网关与Prisma数据层设计.md)（Prisma 7 与 AI 网关） |
| [需求19](../requirement/02-完整创作Agent与Skill多Agent需求.md) | 项目约定与来源撤权规则 | L3 项目约定消费、项目证据/约定变更事件触发的 L1/L2 失效联动与零原文复制红线 | [设计50](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md)（Go 控制面项目取证与 ACL） |

### 1.3 不可违背的架构约束与未知项

1. **零运行时 DDL 约束（`NFR-MEM-04`）**：全部持久化必须复用 `backend/db/schema/18-agent-runtime.sql` 与 `29-project-evidence.sql` 既有表与索引，严禁运行期建表或改表。
2. **禁止囤积项目原文（`NFR-MEM-01`）**：L1/L2 摘要与偏好仅记录用户诉求、创作决策、风格偏好、画布引用与 `[E1]` 证据编号，严禁将受 Go ACL 保护的大段剧本/资料原文抄录进 `context_summaries`、`user_preferences`。
3. 记忆管理经 Go 鉴权和内部 gRPC，Agent 无权写入 workspace。只对当前授权且有效的个人记录在内存中排序。
4. **待确认与待验证事项**：
   - `OPEN-MEM-01`（待确认）：是否二期引入“后台隐式自动总结个人偏好（默认关闭、支持开关）”，本设计首期只提供显式管理 + 明示信号受控写入。
   - `OPEN-MEM-02`（待确认）：已失效 `context_summaries` 与历史 `context_manifests` 的物理清理保留天数（建议 180 天）。
   - `NFR-MEM-02`（待验证）：热路径记忆读取与排序 P95 `<= 120 ms` 的阈值需在隔离 PostgreSQL 环境压测校准。

---

## 2. 关键场景与流程

### 2.1 L0–L3 四层记忆全景与数据流

```mermaid
flowchart TB
  subgraph L0["L0 工作记忆 (单次 Run 内存态)"]
    PiLoop["Pi runAgentLoop Transcript\n思考签名保留 + 工具结果折叠 + 子专家隔离"]
  end

  subgraph L1["L1 会话短期记忆 (单 session_id)"]
    Recent["最近 N 轮完整对话\nagent.service_public_messages\n(跨轮剥离 reasoning)"]
    RollSum["滚动区间结构化摘要\nagent.context_summaries\n(from_seq..through_seq + Roll-up)"]
  end

  subgraph L2["L2 创作者长期记忆 (个人与跨会话)"]
    Pref["L2-A 显式偏好\nagent.user_preferences\n(actor 全局 + project 级)"]
    Episodic["L2-B 跨会话情节记忆\n同项目历史会话摘要\n(词法匹配 + 时间衰减 + PG 白名单复核)"]
  end

  subgraph L3["L3 项目共享权威记忆 (Go 控制面)"]
    ProjMem["Go 项目约定 / 镜头约定\nworkspace.project_memory_revision\n(团队共享 · 不可变版本 · Agent 只读)"]
  end

  L3 -->|"Layer 4 不可裁剪约束"| Assembler["ContextAssemblerService\n(预算规划 + 6级冲突裁决)"]
  L2 -->|"Layer 6 偏好 + L2-B 限额槽位"| Assembler
  L1 -->|"Layer 7 摘要 + Layer 8 最近轮次"| Assembler
  Assembler -->|"SystemPrompt + Messages + Manifest"| L0
  L0 -->|"每轮幂等落盘"| Manifest["agent.context_manifests"]
  L0 -->|"Run 结束异步收尾"| Consolidator["MemoryConsolidator\n(滚动压缩 / Roll-up / 明示偏好)"]
  Consolidator --> RollSum
  Consolidator --> Pref
  Consolidator --> Episodic
```

### 2.2 场景一：单轮组装、推理执行与异步沉淀流程

1. **受理与快照**：Go 控制面校验项目权限，读取当前 `project_memory` 与 `project_memory_version`（L3）及 `project_evidence_changed` / `project_memory_changed` 变更标记，随 `StartRun` gRPC 传入 Agent。
2. **变更前置失效**：若本次运行检测到项目证据或项目约定发生变更，Agent 立即将当前会话受影响的旧 `context_summaries` 置 `invalidated_at = now()`，避免陈旧结论进入本轮上下文。
3. **四层装配**：`ContextAssemblerService` 并行读取 L1（当前会话最近消息与有效摘要）、L2-A（当前用户 `project` + `actor` 偏好）、L2-B（同项目跨会话候选摘要，经词法与时间衰减重排取 Top-3），结合 L3 与已授权证据 `[E1]` 按确定性 Token 预算完成装配，产出 `ContextManifest`。
4. **审计落盘与推理执行**：异步幂等写入 `agent.context_manifests`；进入 L0 Pi ReAct 循环，期间自动保持同轮思考签名并在逼近窗口时执行 `compactInLoopMessages`。
5. **运行后异步压缩与记忆同步**：Run 落库后，若 `compactionRecommended === true` 或距上次 `through_seq` 新增未压缩轮次 ≥ 6，触发 `ContextCompactorService.compactSessionIfNeeded()` 压缩旧区间（保留最近 4 轮原文）、写入 64 位摘要指纹；若活跃摘要超 4 条执行 Roll-up 合并。

### 2.3 场景二：偏好删除、项目变更与 0 延迟遗忘流程

```mermaid
sequenceDiagram
  autonumber
  participant U as 创作者
  participant UI as 前端偏好与记忆面板
  participant Go as Go 控制面
  participant Ag as Agent 服务
  participant PG as PostgreSQL (agent.*)

  Note over U,PG: 分支 A：创作者删除一条个人偏好
  U->>UI: 点击删除偏好 pref_id
  UI->>Go: DELETE /api/projects/:pid/agent/memory/preferences/:id
  Go->>Go: 校验登录态、组织与项目权限
  Go->>Ag: gRPC DeleteUserPreference(actor, org, project, id)
  Ag->>PG: UPDATE agent.user_preferences SET deleted_at=now() WHERE id=? AND actor_id=? AND org_id=?
  Ag-->>Go: ok
  Go-->>UI: 200 OK (下一轮检索 PG 白名单实时兜底 0ms 不可见)

  Note over U,PG: 分支 B：项目证据撤权或项目约定更新
  Go-->>Ag: StartRun 携带 project_evidence_changed / project_memory_changed
  Ag->>PG: UPDATE agent.context_summaries SET invalidated_at=now() WHERE session_id=? RETURNING id
```

---

## 3. 备选方案与取舍

<a id="conflict-precedence"></a>

以下架构决定以稳定 `DEC-MEM-*` 编号登记，统一约束 `agent/`、`backend/` 与 `frontend/` 实施：

| 决策 ID | 主题 | 采纳方案 | 淘汰方案与放弃理由 | 复评条件 |
| --- | --- | --- | --- | --- |
| `DEC-MEM-01` | **记忆分层模型与控制面边界** | **L0（进程工作记忆）/ L1（单会话短期）/ L2（个人长期偏好 + 个人同项目跨会话情节）/ L3（Go 团队项目权威约定）四层分层** | 将所有记忆揉进单一向量库或允许 Agent 直接改写 `workspace.project_memory_revision`：混淆个人习惯与团队红线，且破坏 Go 权威权限与版本审计边界 | 仅当产品正式引入“团队共享会话草稿池”时另行评审跨人授权模型 |
| `DEC-MEM-02` | **持久化方案与约束修复** | **零新增 DDL，完全复用现有 4 张表（`context_summaries`、`user_preferences`、`context_manifests`、`project_memory_revision`），将 `prompt_digest` 统一修正为 64 位小写 SHA-256** | 新增独立 `agent.long_term_memories` 表或放松 SQL `CHECK` 约束：既有 Schema 的索引、摘要 JSON 与作用域设计已完整覆盖四层模型，无必要增加迁移负担与约束弱化风险 | 未来需要独立的跨项目知识图谱或结构化实体关系表时再评估新 Schema |
| `DEC-MEM-03` | **6 级记忆冲突裁决与预算护栏** | **强制顺序：`当前用户指令 > L3 项目约定 > 已授权项目证据 [E1] > L2 显式偏好 (project > actor) > L1 当前会话 (最近轮次 > 摘要) > L2 跨会话情节`；L3 归入 Layer 4 不可裁剪，L2-B 硬顶 `min(8% 可用窗口, 1200 tokens)`** | 按向量相似度统一混排全部上下文：高相似度的旧会话记忆或个人偏好可能挤占或压倒最新项目约定与已核验原文证据 | 若模型上下文窗口与原生优先级指令协议发生结构性变化时复评预算比例 |
| `DEC-MEM-04` | **L1 滚动压缩与防膨胀机制** | **保留最近 4 轮原文，超出 6 轮或触达 78% 阈值时异步生成结构化 `summary_json`（轻量模型优先 + 确定性抽取降级）；同会话有效摘要 > 4 条自动 Roll-up 合并前 3 条并失效旧碎片** | ① 每次跑完重新总结全历史：Token 成本随会话平方增长；② 无限累加碎片摘要不合并：百轮对话后摘要本身撑爆窗口 | 线上观测到长剧编剧平均单会话轮次显著超过 200 轮时可调优分段步长 |
| DEC-MEM-05 | 跨会话记忆 | 在所属组织、成员和项目内读取近期有效摘要，按词法相关性、时间和决策权重排序 | 不复制用户记忆到独立索引 | 撤权与删除以后续读取的有效性为准 |
| `DEC-MEM-06` | **偏好写入主权与审计闭环** | **首期采取“显式管理面板 CRUD + 对话明确持久信号受控写入（附可见一键撤销提示）”，并每轮幂等落盘 `agent.context_manifests`** | 黑盒后台静默总结一切对话生成偏好且不告知用户：容易把创作者一次性的反讽、试错或临时要求固化为错误长期偏好，引发难以排查的回答漂移 | 若 `OPEN-MEM-01` 确认开启可选“自动偏好建议”，也须默认关闭并走用户确认/可撤销路径 |

---

## 4. 详细设计

### 4.1 L0 工作记忆设计（覆盖 `FR-MEM-01`）

<a id="short-term-memory"></a>
<a id="l0-working-memory"></a>

- **作用域与生命周期**：仅存在于单次 `root_run_id` 的 Pi `runAgentLoop` 内存 Transcript，Run 终止立即释放。
- **思考签名保真**：同轮多步工具循环内完整保留 `assistant` 的 `thinking` 块与 `providerMetadata`（例如 Anthropic `signature`）；跨轮由 `ReasoningSanitizerService.stripReasoningFromCrossTurnHistory()` 彻底剥离历史 `reasoning` 消息。
- **动态折叠保护**：`ContextCompactorService.compactInLoopMessages()` 在每次模型请求前的 `convertToLlm` 钩子估算当前消息 Token；一旦逼近 `availableInputTokens`，固定保护最近 6 条消息（当前用户目标 + 最近工具交互），从最早的 `toolResult` 起折叠为 `400` 字符预览，并严格保持 `toolCall` 与 `toolResult` 成对关系完整。
- **子专家隔离**：主 Agent 委派子专家时仅传入 `sharedInstructions` + 最近 4 轮精简历史 + `maxExpertSteps` 子配额；子专家仅返回结构化精炼结论写入主工作记忆，避免中间搜索噪音挤占主窗口。

### 4.2 L1 会话短期记忆设计（覆盖 `FR-MEM-02`、`NFR-MEM-04`）

<a id="l1-session-memory"></a>

#### 4.2.1 复用数据模型与约束修复

严格复用 `backend/db/schema/18-agent-runtime.sql` 中的 `agent.context_summaries`：

- `id`、`session_id`、`actor_id`、`project_id`
- `from_seq > 0`、`through_seq >= from_seq`
- `input_digest` 与 `prompt_digest`：**必须均为 64 位小写 SHA-256 十六进制串（`^[a-f0-9]{64}$`）**。修复现有 `session.service.ts` 传入 16 位截断串的缺陷，改为对摘要提示词模板版本计算完整 SHA-256 摘要。
- `summary_json`（JSONB 对象）采用统一版本化结构（零 DDL 扩展）：

```json
{
  "schemaVersion": 1,
  "text": "本段对话完成了第一集三幕冲突重构，确定男主隐忍复仇线，并已在画布创建 6 个分场节点。",
  "goals": ["重构第一集开场冲突"],
  "decisions": ["采用雨夜重逢开场", "前三秒给出怀表特写钩子"],
  "openQuestions": ["第二场反派动机待补充"],
  "canvasRefs": ["canvas_id:node_id_1"],
  "evidenceCitations": ["E1", "E2"]
}
```

- `evidence_refs`（JSONB 数组）：仅保存已引用证据的稳定 ID 与版本号，**严禁保存项目资料原文**。
- `UNIQUE (session_id, from_seq, through_seq, input_digest)` 保障异步重复触发时的写入幂等。

#### 4.2.2 滚动压缩与 Roll-up 合并算法

1. **触发条件**：Run 完成事务提交后，在非阻塞收尾任务中检查：
   - 本轮 `ContextManifest.compactionRecommended === true`（已用输入 ≥ `78%` 预算或发生历史裁剪）；或
   - `totalTurns - lastCompactedThroughSeq >= 6`（新增 ≥ 6 条对话轮次）。
2. **保护尾窗**：固定保留最近 `RETAINED_RECENT_TURNS = 4` 轮原始对话不压缩，仅压缩区间 `[lastCompactedThroughSeq + 1, totalTurns - 4]`。
3. **两级生成与降级**：
   - 首选：经 `GatewayOrchestratorService` 调用轻量总结模型，按固定脱敏系统提示词输出 ≤ 500 字结构化 JSON，显式约束“严禁抄录大段剧本或参考原文”；
   - 降级：若轻量模型失败、超时或无配额，自动回退至 `ContextCompactorService.deterministicExtractSummary()` 确定性抽取，保证压缩任务 100% 收敛。
4. **Roll-up 防膨胀**：当同一 `session_id` 下 `invalidated_at IS NULL` 的活跃摘要数量 `> 4` 时，将最早的 3 条连续摘要合并为 1 条新区间摘要 `[first.from_seq .. third.through_seq]`，随后在事务内将旧 3 条置 `invalidated_at = now()`。

### 4.3 L2 长期记忆与 L3 项目共享权威记忆协同

#### 4.3.1 L2-A 创作者显式偏好记忆（覆盖 `FR-MEM-03`、`FR-MEM-04`）

<a id="user-preferences"></a>

复用 `agent.user_preferences`（零 DDL）：

- **双作用域与覆盖顺序**：
  - `scope = 'actor'`（`project_id IS NULL`）：创作者跨项目全局偏好（例如分镜输出格式、回答简洁度、偏爱表达风格）。
  - `scope = 'project'`（`project_id IS NOT NULL`）：当前项目下的个人工作偏好；当同一 `pref_key` 同时存在 `project` 与 `actor` 记录时，装配阶段自动以 `project` 覆盖 `actor`。
- **数据校验护栏**：`pref_key` 长度 `1..64`（规范化小写键名或可读分类键）、`pref_value` 脱敏且长度 `<= 500` 字符；单用户全局偏好上限 `50` 条、单项目个人偏好上限 `30` 条，避免偏好无界膨胀挤占上下文。
- **仓储扩展（`ContextMemoryRepository`）**：
  - `listActivePreferences({ actorId, orgId, projectId })`
  - `upsertPreference({ actorId, orgId, projectId, scope, prefKey, prefValue, sourceRunId })`（基于现有部分唯一索引幂等更新并清空 `deleted_at` 或插入新活跃记录）
  - `softDeletePreference({ id, actorId, orgId })`（强制按 `(id, actor_id, org_id)` 三重条件防越权，返回受影响状态）
- **对话内受控写入与透明撤销**：
  - 为主 Agent 提供受控工具 `remember_user_preference` 与 `forget_user_preference`（仅在创作者发出明确持久指令，如“以后都按……”“记住我喜欢……”“忘掉之前那个偏好”时调用，**绝不写入 L3 项目约定**）；
  - 工具执行成功后向当前 SSE 流发射轻量事件 `memory.preference.updated`（含操作类型、`pref_id`、`scope`、`pref_key`、`pref_value` 预览），前端在对应消息下方呈现轻量提示条并支持一键撤销或直达偏好管理面板。

#### 4.3.2 L2-B 跨会话情节记忆与衰减排序（覆盖 `FR-MEM-05`）

<a id="cross-session-memory"></a>

1. **严格隔离查询**：新增 `ContextMemoryRepository.listProjectCrossSessionSummaries({ actorId, orgId, projectId, excludeSessionId, limit: 24 })`，仅查询**同一组织、同一创作者、同一项目**且 `session_id <> excludeSessionId` 且 `invalidated_at IS NULL` 的最新 24 条摘要作为合法白名单。
2. **词法匹配与时间衰减打分**：
   - 复用 lexical-ranking.helper.ts 的中文二元组与原词匹配，不向外部模型发送查询或候选。无共同词项时不按近期时间强行注入。
   - 对白名单内的候选执行二次重排：

$$\text{FinalScore}(q, m) = 0.65 \cdot \text{Sim}(q, m) + 0.25 \cdot \exp\left(-\frac{\Delta t_{\text{days}}}{30}\right) + 0.10 \cdot \text{HasDecisions}(m)$$

   - 其中 $\text{Sim}(q, m) \in [0, 1]$ 为归一化词法相似度，$\Delta t_{\text{days}}$ 为摘要距今天数（30 天特征衰减，超 90 天衰减项降至 `< 0.05`），$\text{HasDecisions}(m) \in \{0, 1\}$ 标识该摘要是否包含非空 `decisions` 列表。
3. **硬预算上限与无侵占注入**：仅取 Top-3 得分超过最低相关阈值（如 `0.25`）的跨会话摘要；其占用预算硬顶为 `min(floor(availableInputTokens * 0.08), 1200)` tokens。在 `ContextAssemblerService` 中作为独立可选区块「同项目近期会话参考记忆（仅供连续性参考）」注入，排序低于 Layer 5 已授权证据 `[E1]` 与 Layer 8 当前会话最近轮次，空间不足时优先丢弃该区块。

#### 4.3.3 L3 项目共享权威记忆协同（覆盖 `FR-MEM-06`）

- Go 控制面在创建/启动 Run 时读取 `workspace.project_memory_revision` 当前未撤回版本及 `project_memory_version`，透传至 Agent。
- Agent 将 L3 固定装配至 `ContextAssemblerService` 的 **Layer 4（`confirmedConstraints`，不可裁剪层）**，与 Layer 6 个人偏好在结构上严格分离。
- System Prompt 显式写入 **6 级冲突仲裁指令**：当个人偏好或历史会话摘要与项目约定、已核验项目证据或当前用户指令发生冲突时，必须严格依序服从高优先级来源，并在必要时向用户简短说明依据来源。

### 4.4 记忆一致性、失效与遗忘闭环（覆盖 `FR-MEM-07`、`NFR-MEM-01`）

<a id="memory-invalidation"></a>

| 触发事件 | PostgreSQL 处理 | 读取条件 |
| --- | --- | --- |
| 删除或覆盖偏好 | 软删除或更新原值 | 仅当前未删除记录 |
| Roll-up、证据换版或约定更新 | 将受影响摘要标为失效 | 排除已失效记录 |
| 会话删除、离项、注销 | 按身份和作用域撤回访问并清理个人记录 | Go 重验权限，Agent 仅选当前有效摘要 |

### 4.5 内部 gRPC 与外部 HTTP 接口契约（覆盖 `IR-MEM-01`、`FR-MEM-03`）

<a id="api-contracts"></a>

- **前端 ↔ Go HTTP API（鉴权由 Go 统一完成）**：
  - `GET /api/projects/:pid/agent/memory/preferences` 返回当前用户的 `actor_preferences` 与 `project_preferences`。每条包含 `id`、`scope`、`pref_key`、`pref_value` 和 `updated_at`，项目和来源存在时附 `project_id`、`source_run_id`。
  - `PUT /api/projects/:pid/agent/memory/preferences` 接收 `scope`（`actor` 或 `project`）、`pref_key` 和 `pref_value`，项目取自路径。面板新建传 `create_only: true`，编辑成对传回 `expected_id` 与 `expected_updated_at`。成功返回 `preference`。
  - `DELETE /api/projects/:pid/agent/memory/preferences/:prefId` 软删除本人可访问的记录。面板删除与消息撤销通过查询参数 `expected_updated_at` 核对原回执。旧版本冲突返回 409，刷新后再决定。删除项目值后，下一轮可恢复同键个人值。
- **Go ↔ Agent gRPC（扩展 `runtime.proto` 的 `AgentRuntime` 服务）**：
  - `ListUserPreferences(ListUserPreferencesRequest) returns (ListUserPreferencesResponse)`
  - `UpsertUserPreference(UpsertUserPreferenceRequest) returns (UserPreferenceRecord)`
  - `DeleteUserPreference(DeleteUserPreferenceRequest) returns (DeleteUserPreferenceResponse)`
  - 每次 RPC 均携带经 Go 核验的 `actor_id`、`org_id`、`project_id` 与 W3C `traceparent`，Agent 不信任客户端透传的未校验身份。

个人偏好按本人和作用范围维护。会话摘要另按组织、创作空间、用户、项目及来源限定，`sourceRevision` 由项目记忆版本和证据版本共同派生。项目资料更新会使不匹配的摘要退出召回，不能据此删除本人显式保存的习惯。

### 4.6 上下文装配清单审计与可观测性（覆盖 `FR-MEM-08`、`NFR-MEM-02`）

<a id="manifest-audit"></a>

打通现有 `agent.context_manifests` 表（`run_id` 主键）的真实落盘：

- **写入时机**：`SessionService` 在 `ContextAssemblerService.assemble()` 完成后、发起模型调用前异步幂等写入（`INSERT ... ON CONFLICT (run_id) DO NOTHING`）。
- **审计结构（`manifest` JSONB）**：
  - `includedSummaryIds`：纳入的 L1 当前会话摘要 ID 列表
  - `includedCrossSessionMemoryIds`：纳入的 L2-B 跨会话情节记忆 ID 列表与重排得分
  - `includedPreferenceKeys`：命中的 L2-A 偏好键与作用域列表（不含敏感原文泄露）
  - `projectMemoryVersion`：本次生效的 L3 项目约定版本号
  - `includedEvidenceCitations`：已授权项目证据编号列表（`[E1]`...）
  - `estimatedInputTokens`、`droppedHistoryCount`、`droppedEvidenceCount`、`droppedCrossSessionCount`、`compactionRecommended`
- **关键观测指标**：记忆装配耗时直方图（`agent_memory_assemble_duration_ms`）、L1 压缩触发与降级计数、失效清理错误计数与 `context_manifests` 写入成功率。

---

### 4.7 Agent Loop 的记忆接口

<a id="memory-loop-interface"></a>

读取入口以组织、成员、项目、会话和当前 Run 为范围，返回带来源、版本、范围和失效状态的记忆快照。主 Agent 加载快照供决策使用，感知独立提供本次证据。ReAct 工具观察在 L0 工作记忆内处理，进入其他 Run 的内容按 L1–L3 规则与实时授权过滤。

写入入口接收明示偏好或既有策略允许的摘要更新。执行模块传递授权范围、变更类型和操作标识，记忆模块校验并返回变更回执。暂停恢复和新 Run 重新核对来源版本及授权，旧快照仅用于定位历史记录。对应 PRD38 AC-MEM-08 和 Plan51 T-MEM-01、05。

<a id="memory-source-boundary"></a>

### 4.8 记忆如何支持跨轮制作

**FR-MEM-09**　先过滤授权与失效来源，再做内容排序。当前指令、项目约定与个人偏好的优先级只用于创作取舍。它们不能改变业务授权、版本、费用或完成状态。

| 需要回答的问题 | Agent 可保留 | 再次使用前向谁核验 |
| --- | --- | --- |
| 上次想做什么 | 目标、排除项、未答问题、明确偏好与可回查的公开消息 | 对照当前原话。暂停、改令和新选区优先。旧提案只作历史 |
| 第二张是哪张 | 有序结果引用、来源用途与缺项，模型按需看最少信息 | Backend 按[原请求和输出位置](06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#media-receipts)核验可读性与版本。摘要没有原件时先补读，缺失或歧义时不替代 |
| 哪一版已采用 | 指向可核对的目标身份、版本和原回执 | 文档内采用读 Canvas，正式作品及原始资产读 Backend。失权时剔除正文、预览和依赖该内容的旧摘要 |
| 能否继续原任务 | 原步骤与待办的可见摘要 | Agent 核对租约和停止状态。Backend 返回真实决定、原单与预算。旧记忆不能触发重做或扣费 |

普通答复、领域方法、显式流程与逐场交付共用同一受限的当前目标、选中版本和必要结果索引。模型无需获得全部聊天记录。压缩失败可退回最近的受权消息。不能恢复必要身份时停止相关动作，已完成的业务效果保持不变。

<a id="studio-digest-and-compaction"></a>

### 4.9 制作现场实时摘要（Studio Digest）、变更指纹 Diff 与 Pi-Durable 锚点压缩（2026-12-25 拟议，待评审）

> **来源与状态**：结合 [调研33 · 项目级无 RAG 知识记忆与 Intelligence UI 架构调研](../../../archive/legacy-docs/research/33-项目级无RAG知识记忆与Intelligence-UI架构调研.md) 与 [设计48 Pi-Native 收口](01-Pi架构与技术选型设计.md#pi-native-core) 拟议，用于解决短剧与画布长周期制作中「做过哪些任务、每场解析与镜头发版到哪一步、刚才谁改了画布、长对话压缩后如何绝不丢失原单与资产 ID」的工程落地问题。

#### 4.9.1 每轮实时制作现场摘要（`<glowloom_studio>`）与变更指纹 Diff（`<canvas_changes>`）

任务进度和产物状态的唯一权威始终保存在 Go Backend（剧本解析覆盖率、原单 `operation_id`、采用关系）与 Go Canvas（节点/分镜修订与 `shot_digest`）中，严禁依赖聊天记录总结充当状态库。Agent 在每轮发模前通过纯函数将当前授权快照压成确定性尾块：

1. **现场压片（`<glowloom_studio>`）**：汇总当前项目/画布的剧本分场解析进度（已核/待核/失败场数）、实体卡状态（有图/音色/锁定）、运行中与失败任务摘要、当前选中节点/镜头、以及来自 Go 的[项目级创作设定集摘要（`CreativeBible.FormatDigest`）](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md#project-creative-bible)。超出字节预算时优先收缩分镜明细行，**强制保留全局概况、在途/失败任务与项目设定集**。
2. **轻量内容指纹 Diff（`<canvas_changes>`）**：仅对用户关心的业务内容字段（标题、正文/提示词、绑定素材与分镜行，排除视口位置与尺寸）计算紧凑指纹存入会话状态；下一轮对比前后快照，自动在用户输入前拼出单行变更说明（如新增/编辑/完成/失败的节点与镜头），使 Agent 零检索即可感知“上一轮之后创作者手改或异步任务产出了什么”。
3. **KV Prompt Cache 保护与单调媒体裁剪**：
   - 系统消息头保持确定性固定顺序（角色指令 → Skill 目录），将每轮变化的 `<glowloom_studio>` 与当前计划 `<glowloom_plan>` 作为末尾非 system 临时尾块拼装，并在网关层将 `cache_control` 断点前移至紧邻的前一个稳定历史块；
   - 历史视觉/图片载荷按单调游标（`MediaRetention`）仅在累计体积超预算时向后推进折叠，不在正常相邻轮次改写历史前缀，保护多轮创作的 Prompt Cache 命中率。

#### 4.9.2 Pi-Durable 结构化 6 段锚点压缩（`beforeCompact`）

配合 `@earendil-works/pi-durable` 的 `CompactionTask.beforeCompact`，L1 长对话压缩强制采用**6 段式固定检查点模板**，并辅以确定性防漏兜底：

| 压缩段落 | 必须保真的结构化内容 | 工程红线 |
| --- | --- | --- |
| 1. 项目、画布与分镜计划 | `projectId`、`canvasId`、当前创作目标、分集/分镜进度与已完成/进行中/待做步骤 | 禁止把未核验步骤标为已完成 |
| 2. 已确认资产与素材标识 | 全部已引用或已采用的主体 ID、资产版本、节点 ID 与首尾帧绑定关系 | 严禁改写或编造 UUID |
| 3. 风格、画幅与约束 | 创作者明确指定的画风、画幅、音画约束与本轮明确禁止项 | 严禁覆盖 L3 项目约定或抄录大段剧本原文 |
| 4. 进行中与待确认任务 | 全部在途、等待审批或失败待查证的 `operation_id`、`proposal_id`、`decision_id` 与错误码 | **绝不丢弃已有任务标识**，防止压缩后重复下单扣费 |
| 5. 激活 Skill 与证据指针 | 已固定版本的 `skill_id/version/digest` 与本轮 `[E*]` / `[W*]` 证据编号 | 撤权或换版时随 `sourceRevision` 一并失效 |
| 6. 关键决策与下一步 | 已定稿决策、待澄清项与下一条可执行动作 | 再次执行写/计费动作前仍须向 Go/Canvas 回查最新修订 |

压缩文本生成后，由确定性后处理函数校验当前 `projectId`、`canvasId`、活跃 `skill` 指针与在途 `operation_id` 是否完整出现，若模型遗漏则自动追加锚点附录，保证恢复链路零失真。

## 5. 异常、风险与恢复

| 异常场景 | 可观察表现 | 系统处理与恢复边界 | 残余风险与缓解 |
| --- | --- | --- | --- |
| **轻量摘要模型失败或无预算** | 摘要触发成功，标记 `fallback=deterministic` | `ContextCompactorService` 自动切换确定性结构化抽取写入 64 位摘要指纹，保障长会话仍可安全压缩 | 确定性抽取精炼度略低于模型总结；待模型恢复后后续 Roll-up 可重新提炼 |
| **旧摘要写入触发 `CHECK` 约束失败** | 仅在旧代码 16 位 `prompt_digest` 路径出现 | 修复统一使用 64 位小写 SHA-256，且补充真实 PostgreSQL 集成单测锁死格式契约 | 历史脏数据如存在于旧测试库需先清空或标记失效 |
| **对话中误识别临时要求为长期偏好** | 消息下方出现轻量「已记住偏好 · 撤销」提示 | 严格限定仅显式持久信号触发，且提供一键撤销按钮与偏好面板随时编辑删除 | 极少数边界句式可能误判；用户可 1 次点击撤销并在管理面板完全掌控 |
| **记忆中混入敏感凭据或项目长原文** | 脱敏检查拦截并截断 | 摘要生成 Prompt 显式禁抄原文 + `ReasoningSanitizerService` 脱敏 + 长度上限硬拦截 | 非常规自定义密钥格式难以完全穷举正则；遵循密钥不入模原则多层防护 |
| **`context_manifests` 落盘瞬时失败** | 记结构化 `error` 日志与告警指标 | 异步容错，不影响当前对话正常输出与结算 | 个别 Run 缺少装配审计行；通过错误率告警及时排查 DB 连接池健康 |

---

## 6. 技术验证

本设计对应的产品验收条件见[PRD38 §5](../prd/03-Agent短期记忆与长期记忆.md#mem-ac)；实施任务与真库联验见 [Plan51](../plan/06-Agent记忆模块实施计划.md)。

| SRS ID | 设计章节或 DEC ID | 技术保证与验证条件 | 对应 PRD 或 Plan |
| --- | --- | --- | --- |
| `FR-MEM-01` | §4.1 · `DEC-MEM-01` | Pi 循环内保留 `thinking` + `signature`，跨轮剥离 `reasoning`；`compactInLoopMessages` 超预算折叠早期 `toolResult` 且不破坏成对结构；子专家历史与步数隔离单测通过 | [PRD38 AC-MEM-01](../prd/03-Agent短期记忆与长期记忆.md#mem-ac) · [Plan51](../plan/06-Agent记忆模块实施计划.md) |
| `FR-MEM-02`、`NFR-MEM-04` | §4.2 · `DEC-MEM-02`、`DEC-MEM-04` | 达到 `compactionRecommended` 或 ≥ 6 轮触发压缩，保护最近 4 轮原文，写入真实 PostgreSQL `agent.context_summaries` 满足 64 位 SHA-256 `CHECK` 约束；超 4 条摘要触发 Roll-up 并置旧行 `invalidated_at`；模型失败降级确定性抽取单测通过 | [PRD38 AC-MEM-01](../prd/03-Agent短期记忆与长期记忆.md#mem-ac) · [Plan51](../plan/06-Agent记忆模块实施计划.md) |
| `FR-MEM-03`、`IR-MEM-01` | §4.3.1 · §4.5 · `DEC-MEM-06` | Go HTTP + gRPC 偏好列表、幂等创建/更新与软删除接口测试通过；`project` 偏好同键覆盖 `actor`；跨组织/跨用户访问拒绝且不泄露存在性 | [PRD38 AC-MEM-03](../prd/03-Agent短期记忆与长期记忆.md#mem-ac) · [Plan51](../plan/06-Agent记忆模块实施计划.md) |
| `FR-MEM-04` | §4.3.1 · `DEC-MEM-06` | 明示持久偏好指令触发受控写入并发送可撤销提示事件；普通单次要求不误写入；任何指令不静默写入 L3 项目约定 | [PRD38 AC-MEM-04](../prd/03-Agent短期记忆与长期记忆.md#mem-ac) · [Plan51](../plan/06-Agent记忆模块实施计划.md) |
| `FR-MEM-05`、`NFR-MEM-01` | §4.3.2 · `DEC-MEM-05` | 同 `(org_id, actor_id, project_id)` 新会话正确召回历史会话高分决策摘要，时间衰减与决策权重排序符合公式，占用严格 `<= min(8% 窗口, 1200 tokens)`；不同成员/项目 0 召回 | [PRD38 AC-MEM-02、AC-MEM-06](../prd/03-Agent短期记忆与长期记忆.md#mem-ac) · [Plan51](../plan/06-Agent记忆模块实施计划.md) |
| `FR-MEM-06` | §3 · §4.3.3 · `DEC-MEM-03` | L3 项目约定固定落入 Layer 4 不被裁剪；构造 L2 偏好与 L3 约定冲突用例时，Context 优先级顺序与模型遵循约束测试通过 | [PRD38 AC-MEM-05](../prd/03-Agent短期记忆与长期记忆.md#mem-ac) · [Plan51](../plan/06-Agent记忆模块实施计划.md) |
| FR-MEM-07、NFR-MEM-03 | §4.4、§5、DEC-MEM-05 | 删除、撤权、证据或约定换版后，验证失效记录不再入模 | PRD38 AC-MEM-05、06 · Plan51 |
| `FR-MEM-08`、`NFR-MEM-02` | §4.6 · `DEC-MEM-06` | 真实 PostgreSQL 验证每轮 Run 幂等落盘 `agent.context_manifests` 且字段完整；压测热路径装配附加耗时并校准 P95 `<= 120 ms`（待验证） | [PRD38 AC-MEM-07](../prd/03-Agent短期记忆与长期记忆.md#mem-ac) · [Plan51](../plan/06-Agent记忆模块实施计划.md) |

[返回设计导航](../../index.mdx) · [需求37](../requirement/04-Agent短期记忆与长期记忆需求.md) · [PRD38](../prd/03-Agent短期记忆与长期记忆.md) · [设计53 · 推理链路与项目取证](03-Agent推理链路与工具调用及MCP与RAG协同设计.md)
