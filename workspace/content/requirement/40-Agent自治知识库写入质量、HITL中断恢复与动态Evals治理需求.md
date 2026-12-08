# Agent 自治知识库写入质量、HITL 中断恢复与动态 Evals 治理需求

> 2026-12-08 · 需求评审稿。面向织光（Glowloom）自用 Agent 平台管理者、创作者与全栈研发，定义 **Agent 服务独立自治边界**、**无 PDF/OCR 的高质量知识库写入与质检**、**统一 Human-in-the-Loop（HITL）中断/挂起/恢复内核**、**零静态 JSON 硬编码的动态 Evals 体系**，以及 **管理后台知识库与评测治理可视化** 的软件需求规格（SRS）。
>
> **关联文档**：[主设计58 · Agent 自治知识库写入质量、HITL 统一内核与动态 Evals 后台治理架构设计](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md) · [产品交付 PRD41](../prd/41-Agent自治知识库、HITL交互与动态Evals后台治理.md#agent-gov-ac) · [实施计划 Plan47](../plan/47-Agent自治知识库、HITL与动态Evals后台治理实施计划.md) · [设计50 · 创作项目知识库设计](../design/50-创作项目知识库设计.md) · [设计55 · Agent 短期记忆与长期记忆架构设计](../design/55-Agent短期记忆与长期记忆架构设计.md) · [设计56 · Agent 意图识别与工具调用及任务编排架构设计](../design/56-Agent意图识别与工具调用及任务编排架构设计.md) · [设计57 · Agent 模式视频媒体生产闭环与 Skill 运行时治理架构设计](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md)

## 1. 背景、利益相关方、系统边界与问题证据

### 1.1 业务背景与利益相关方

在完成记忆体系（设计55）、意图路由与 DAG 编排（设计56）以及 Agent 模式视频生产与 Skill 运行时治理（设计57）后，织光（Glowloom）的 Agent 服务已形成较强的创作执行能力。但面向**自用 Agent 长期高质量演进**与**业务低耦合独立运行**的目标，当前系统在四个关键维度仍存在结构性缺口：

1. **Agent 与业务边界仍有耦合残留**：文档切分规则与入库流程散落在 Go 业务侧与 Agent 侧，出现双轨未收敛；HITL 状态机强绑定资金报价审批，无法作为通用智能体能力独立演进。
2. **知识库写入质量缺乏结构化增强与质检闭环**：Go 侧当前采用机械定长滑窗切分（`walkTextChunks`）且入库校验仅判断非空，缺少面向自有文档（`TXT / Markdown / 非宏 DOCX / 剧本 / 画布文本`）的清洗门禁、结构感知切分、上下文头增强与入库质量台账（本服务明确**不引入 PDF 与额外 OCR 引擎**）。
3. **Human-in-the-Loop（HITL）机制分裂且无法断点续跑**：资金审批、澄清提问与计划审核各自为政；审批通过后无法把回执交回 DAG 续跑下一步，不支持“修改参数后继续（Edit & Resume）”与“带反馈重规划（Reject with Feedback）”。
4. **Evals 停留在静态 JSON 硬编码且管理后台不可见**：现有回归依赖静态 `rag-golden-dataset.json` 写死召回结果，缺乏数据化/配置化的动态评测集、阈值与打分追踪；且管理后台缺少查看知识库入库质量、记忆健康度、动态 Evals 与 HITL 态势的统一治理入口。

| 利益相关方 | 核心诉求 | 关注边界 |
| --- | --- | --- |
| 平台管理员（自用运维与质量负责人） | 在现有管理后台（`/admin`）直接查看全站/各项目知识库写入质量、切分分片预览、索引代际与异常、记忆健康度、动态 Evals 评测结果与 HITL 拦截态势；在线维护评测集、阈值与 HITL 策略，不改代码、不手改 JSON 文件 | 复用现有 `platform_admin` 鉴权与治理台规范；管理视图遵循最小披露与审计留痕 |
| 创作者 / 自用使用者 | Agent 回答引文准确、少漏检少幻觉；遇到缺参、多步计划、计费生成或阶段成果时以统一卡片平滑介入，支持改参数续跑和提意见重规划，而不是动辄终止重来；可按场景切换 `strict / balanced / autonomous` 介入档位 | 不因频繁弹窗打断创作；资金扣费与不可逆删除始终受硬护栏保护 |
| Agent 与后端研发 | Agent 服务完整自治拥有知识写入质量管线、HITL 内核与 Evals 数据层（自有 Prisma 表 + Temporal + Milvus）；Go 业务服务保持极薄边界（身份权限、资金账本、标准 MCP 读写与管理员代理转发），不侵入业务表 | 严守 Go 资金与权限唯一权威；严禁静态 JSON 硬编码评测数据与业务阈值 |

### 1.2 系统边界与外部依赖

- **Agent 服务独立自治范围**：
  1. **知识写入清洗、结构切分与质检自治**：针对 `TXT / Markdown / 非宏 DOCX / 剧本 / 画布文本` 执行编码清洗、乱码/重复/碎片门禁、结构感知切分 + Contextual Header 向量增强，并将入库质检台账持久化至 Agent 自有 Prisma 表；收敛未接通的 `knowledge_candidate_commit` 孤岛逻辑。
  2. **统一 HITL 中断与断点续跑内核**：提供标准化 `Interrupt / Checkpoint / Resume` 协议与数据化 `HitlPolicyEngine`，基于 Temporal Durable Signal 承接 `clarification`、`plan_review`、`action_approval`、`checkpoint_handoff` 四类中断及五种人工响应动作。
  3. **零硬编码动态 Evals 引擎**：评测集、用例、评分标准（Rubric）、套件阈值、评测 Run 与逐条明细全部持久化在 Agent Prisma 数据库；支持可插拔确定性评估器与 LLM-as-a-Judge 评估器、Langfuse Trace Score 自动上报与线上坏例一键沉淀。
- **Go 业务服务极薄边界**：
  - 仅负责：① 用户与 `platform_admin` 身份鉴权；② 资金报价冻结、扣费预留、原子结算与对账；③ 通过标准 MCP/gRPC 提供不可变原文读取、权限校验与领域写操作；④ 将 `/api/admin/agent-governance/*` 管理请求鉴权后透明转发至 Agent 内部治理接口，并聚合现有只读证据策略状态。
- **明确排除项（非目标）**：
  - **不引入 PDF 解析与 OCR 能力**：不接入重型 OCR 服务或版面视觉模型，聚焦自有纯文本、Markdown、非宏 DOCX、剧本与画布结构文本。
  - **不做商业化多租户开放平台（SSO/SAML/外部 SaaS 连接器市场）**：围绕自用高质、高可控、低耦合目标建设。
  - **严禁通过静态 JSON/YAML 文件硬编码评测集、评分 Rubric 或业务阈值**。

### 1.3 现状断层与代码实证

| 问题 ID | 严重度 | 现状、影响与代码证据 |
| --- | --- | --- |
| `PROB-AGOV-01` | **P0** | **知识库写入质量粗糙且双轨分裂**：Go 侧 `backend/internal/creation/evidence/adapter/postgres/text_index.go`（L50–77）与 `index.go`（L76–80）仅做非空校验与机械定长滑窗切分，未利用结构边界与上下文增强；而 Agent 侧 `agent/src/modules/rag/script-chunker.service.ts` 与 `knowledge-ingest-activity.service.ts` 调用的 `knowledge_candidate_commit` 在 Go 侧无对应处理器，形成双轨断层。 |
| `PROB-AGOV-02` | **P0** | **HITL 分裂且不可续跑、不可改参**：`agent/src/modules/orchestration/temporal/workflows/session-run.workflow.ts`（L51–160）仅支持资金报价审批且确认后直接结束 Run；`session.service.ts`（L2240–2247）遇到 `needsClarification` 直接提前结束本轮对话；`workflow-hitl.test.ts` 的 `suspend/resume` 仅停留在内存原型未接入主链与前端。 |
| `PROB-AGOV-03` | **P0** | **Evals 静态 JSON 硬编码，无法真实回归与动态演进**：`agent/tests/rag-golden-eval.test.ts`（L22–36）读取静态 `fixtures/rag-golden-dataset.json` 中写死的 `retrievedRefs` 做纯数学计算，未驱动真实切分/路由/检索/HITL/生成链路，且阈值写死在单测断言中；`langfuse.service.ts` 尚未上报 Trace Score 或同步动态评测集。 |
| `PROB-AGOV-04` | **P1** | **管理后台缺少知识库、记忆、Evals 与 HITL 可视化治理入口**：`frontend/src/components/governance/admin-destinations.ts`（L25–33）仅包含用户、团队、模型、计费、通知、数据中心与日志中心，管理员无法在后台查看项目知识库入库质量、切分分片、索引代际、记忆状态、动态评测趋势或 HITL 挂起与策略。 |

## 2. 解决思路、取舍与对应设计

| 问题 ID | 解决思路及取舍 | 对应设计章节 | 确认状态 |
| --- | --- | --- | --- |
| `PROB-AGOV-01` | 知识清洗、质量门禁、结构感知切分 + Contextual Header 增强与质检台账（`knowledge_ingestion_audits`）统一收口由 Agent 服务自治；Go 侧保持不可变原文与版本权限权威，不再叠加复杂 NLP/切分逻辑；彻底清理未接通的 `knowledge_candidate_commit` 孤岛。 | [设计58 §2.1、§4.1](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#knowledge-quality) | 已确认（明确排除 PDF/OCR） |
| `PROB-AGOV-02` | 在 Agent 内核抽象统一 `Interrupt / Checkpoint / Resume` 原语（Prisma 表 `agent_interrupts` + `hitl_policies`）与 Temporal Durable Signal 恢复机制，承接 4 类中断与 5 种人工动作；计费确认仍复用 Go 冻结报价与对账，但确认后支持回到 Checkpoint 续跑 DAG 下一步；前端仅需 1 个通用 `<InterruptCard />`。 | [设计58 §2.2、§4.2](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#hitl-kernel) | 已确认（优先聚焦 HITL） |
| `PROB-AGOV-03` | 在 Agent Prisma 建立 `eval_datasets / eval_cases / eval_suites / eval_runs / eval_results` 5 张表，实现零静态 JSON 硬编码的动态 Evals 引擎；代码只注册纯评估器算法，样本、Rubric、权重、门槛全由数据库动态加载，并支持线上 Run 零成本信号打分、Langfuse 同步与一键坏例沉淀。 | [设计58 §2.3、§4.3](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#dynamic-evals) | 已确认（严禁 JSON 硬编码） |
| `PROB-AGOV-04` | 在管理后台新增一级导航「Agent 治理」（`/admin/agent-governance`），内设「知识库与入库质量」「记忆与上下文」「动态 Evals」「HITL 与策略」四个视图，通过 Go 薄鉴权代理直连 Agent 内部治理 API。 | [设计58 §4.4](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#admin-governance) | 已确认（管理员后台可见） |

## 3. 软件需求规格（SRS）

### 3.1 功能需求

| 规格 ID | 对应问题 | 触发与前置条件 | 系统行为、结果与例外 | 验证方法 |
| --- | --- | --- | --- | --- |
| `FR-AGOV-01` | `PROB-AGOV-01` | 文本/剧本/画布源进入知识库索引或重建时（仅 `TXT / Markdown / 非宏 DOCX / 剧本 / 画布文本`） | **入库清洗与质量门禁**：执行编码规范化、控制字符/BOM 清理、乱码率校验、空壳/超长拦截与内容指纹去重（`content_hash` 跨版本复用向量）；硬错误拦截入库并落盘明确失败码，软告警（高重复率/高碎片率）记录质检告警但不误杀正常文档。 | Agent 单元测试与集成测试 |
| `FR-AGOV-02` | `PROB-AGOV-01` | 文档通过入库门禁进入切分与向量化阶段 | **结构感知切分与上下文头增强**：按 `Markdown 标题 → 集/场次 → 完整对白/段落 → 句末标点` 切分并保持精确字符偏移（`startOffset/endOffset` 100% 可回源原文）；生成独立向量化文本 `[文档标题 > 章节/场次 | 角色/关键实体] + 正文`，原文分片不掺入合成头；写入 `knowledge_ingestion_audits` 质量台账（块数、P50/P95 长度、碎片率、重复率、结构头覆盖率、实体数、向量复用率）。 | Agent 单元测试与端到端索引测试 |
| `FR-AGOV-03` | `PROB-AGOV-01` | 发生 L1 摘要、L2-A 偏好或 L2-B 跨会话记忆写入，或存在旧孤岛代码时 | **记忆写入防污染与单轨收敛**：长期记忆写入前执行主键/高相似度去重与“已确认事实 vs 讨论假设”过滤，防止幻觉与未定稿脑暴污染记忆；清理或收编未在 Go 落地的 `knowledge_candidate_commit` 孤岛代码，确保知识入库单一主干。 | Agent 单元测试与架构边界检查 |
| `FR-AGOV-04` | `PROB-AGOV-02` | 单轮工具循环或 L3 DAG 执行过程中命中 `HitlPolicyEngine` 规则或缺失必填槽位时 | **统一 HITL 中断与 Checkpoint 持久化**：生成标准化 `InterruptRecord`（`kind`: `clarification / plan_review / action_approval / checkpoint_handoff`），将当前 DAG `plan`、已完成 `stepOutputs`、证据引用与挂起点上下文写入 Checkpoint，发布 SSE `run.interrupted` 事件，并由 Temporal Workflow 零算力挂起等待。 | Agent 单元测试与 Temporal Workflow 测试 |
| `FR-AGOV-05` | `PROB-AGOV-02` | 用户通过统一响应接口对挂起中的 `interrupt_id` 提交带幂等 `decision_id` 的响应 | **五种人工动作原地恢复与 DAG 续跑**：① `approve`：执行挂起动作（计费类走 Go 冻结报价确认与对账）并在成功后**原地继续 DAG 后续步骤**；② `edit`：Zod 校验人工修订参数/计划后原地执行（若影响计费则刷新报价）；③ `provide_input`：注入缺失槽位继续当前步；④ `reject_with_feedback`：不终止 Run，将反馈注入推理上下文原地重规划；⑤ `cancel/stop`：安全收尾并清理。重复提交相同 `decision_id` 幂等返回原回执。 | Agent + Temporal 集成测试与前端交互测试 |
| `FR-AGOV-06` | `PROB-AGOV-02` | 管理员配置默认策略或用户在会话切换介入档位时 | **数据化 HITL 三级策略引擎**：从 Agent `hitl_policies` 表动态加载 `strict / balanced / autonomous` 策略规则与工具例外清单；Tier 0（只读）自动放行、Tier 1 按档位决定、Tier 2（计费与不可逆删除）为硬护栏永不绕过；前端以单一通用 `<InterruptCard />` 承接全部 4 类中断展示与响应。 | Agent 策略单测与前端组件测试 |
| `FR-AGOV-07` | `PROB-AGOV-03` | 管理员创建/维护评测集、用例、套件门槛或触发评测执行时 | **零硬编码动态 Evals 引擎**：评测集（`eval_datasets`）、用例（`eval_cases`）、套件与阈值（`eval_suites`）、评测运行（`eval_runs`）与明细（`eval_results`）全部存库管理，**禁止读取静态 JSON 文件或硬编码业务阈值**；支持可插拔确定性评估器（切分质量、路由与工具白名单、HITL 合规、检索 Recall/MRR、编造引用数）与 LLM-as-a-Judge 评估器（动态加载 Rubric 与裁判模型），产出与基线 `baseline_run_id` 的逐条对比 Diff 并可选同步 Langfuse Dataset Run。 | Agent Evals 集成测试与无硬编码门禁测试 |
| `FR-AGOV-08` | `PROB-AGOV-03` | 每次线上 Run 结束，或管理员在后台标记坏例时 | **线上零成本打分与坏例一键沉淀**：Run 结束自动将确定性质量信号（编造引用数、工具错误率、重规划次数、Self-RAG 触发、HITL 次数、耗时/Token）写入 Agent 观测记录并同步 Langfuse Trace Score；管理员可将任意历史 Run 一键脱敏沉淀为指定 `eval_dataset` 下的新 `eval_case`。 | Agent 单元测试与后台联调测试 |
| `FR-AGOV-09` | `PROB-AGOV-04` | 具备 `platform_admin` 权限的管理员访问 `/admin/agent-governance` 时 | **管理后台知识库、记忆、Evals 与 HITL 治理中心**：提供 4 个清晰视图：① 知识库全景（按项目查看源文档、索引模式、代际 `generation`、入库质检报告、分片与上下文头预览、异常原因、触发重建/回滚）；② 记忆与上下文健康度（L1/L2 条数、换版失效与清理状态）；③ 动态 Evals 中心（在线维护数据集/用例/套件阈值、触发评测、查看趋势与基线 Diff、坏例沉淀）；④ HITL 中断与策略看板（实时挂起/历史台账、采纳/改参/打回率统计、默认策略配置）。 | Go 鉴权测试、前端组件测试与 E2E 检查 |

### 3.2 非功能需求

| 规格 ID | 维度 | 可量化指标与约束 | 验证方法 |
| --- | --- | --- | --- |
| `NFR-AGOV-01` | 架构独立与低耦合 | Agent 新增数据模型全部落入 Agent 自有 Prisma Schema（独立迁移）；Go 业务库不新增与 Evals/HITL/切分质检耦合的业务表；Go 仅保留薄鉴权转发与权威资金/资源接口。 | Schema 审查与 `module-boundaries.test.ts` |
| `NFR-AGOV-02` | Evals 零硬编码规范 | 正式 Evals 运行引擎与套件配置中静态 JSON 数据集文件依赖 = `0`，写死在代码中的评测通过阈值 = `0`（单测仅允许内存构造算法输入，不替代动态 Evals 体系）。 | 代码审计与静态检查 |
| `NFR-AGOV-03` | 权限与资金安全底线 | 管理后台全部 `/api/admin/agent-governance/*` 接口强制校验 `platform_admin`，普通成员返回 `403`；HITL 任何策略档位均不得绕过 Go 资金冻结与原子确认机制；越权访问或越权审批通过率 = `0%`。 | Go 权限集成测试与策略单测 |
| `NFR-AGOV-04` | 性能与稳定性 | 入库质检增加的 CPU 开销 P95 < `150ms`/篇（10 万字内）；HITL Temporal 挂起期间 Agent Worker 零内存常驻占用；单次 Evals 批量执行受并发限流与单次预算上限保护，不阻塞线上创作会话。 | 基准测试与并发压测 |
| `NFR-AGOV-05` | 前端工程规范 | 管理后台与 `<InterruptCard />` 100% 使用项目语义化主题 Token，通过 `theme-policy.test.ts`、`business-storage-policy.test.ts` 与 OpenAPI 生成客户端规范。 | 前端全量 CI 检查 |

### 3.3 数据与接口需求

- **`DR-AGOV-01`（Agent 自有 Prisma 表扩展）**：在 `agent/prisma/schema.prisma` 新增 8 张表：`knowledge_ingestion_audits`、`agent_interrupts`、`hitl_policies`、`eval_datasets`、`eval_cases`、`eval_suites`、`eval_runs`、`eval_results`，全部支持租户/项目维度索引与不可变版本追踪。
- **`IR-AGOV-01`（HITL 运行时接口与事件）**：新增 SSE 事件 `run.interrupted`、`run.resumed`；新增统一响应入口 `POST /sessions/:sid/runs/:rid/interrupts/:iid/respond`（向后兼容既有 `/commands` 与 `/decisions` 协议）。
- **`IR-AGOV-02`（后台治理接口）**：Go 新增薄鉴权代理 `/api/admin/agent-governance/*`（转发至 Agent 内部治理接口），覆盖知识库质检查询/重建、记忆健康度查询、动态 Evals 全生命周期 CRUD 与执行、HITL 台账与策略管理。

## 4. 关键待确认项与来源追溯

| 编号 | 类别 | 内容与建议决策 | 状态 |
| --- | --- | --- | --- |
| `DEC-AGOV-01` | 架构边界 | Agent 完整能力（知识加工质检、HITL、动态 Evals）全部归 Agent 服务自治，与 Go 业务服务保持低耦合。 | **已确认**（2026-12-08 用户明确指令） |
| `DEC-AGOV-02` | 文档范围 | 明确不引入 PDF 与额外 OCR 引擎，聚焦 `TXT / Markdown / 非宏 DOCX / 剧本 / 画布文本` 的写入质量提升。 | **已确认**（2026-12-08 用户明确指令） |
| `DEC-AGOV-03` | Evals 规范 | 严禁使用静态 JSON 文件硬编码评测集与阈值，评测数据、Rubric、阈值、运行结果全入库动态治理。 | **已确认**（2026-12-08 用户明确指令） |
| `DEC-AGOV-04` | 管理后台 | 管理员在现有 `/admin` 管理后台可完整查看并治理知识库体系、记忆状态、动态 Evals 与 HITL 态势。 | **已确认**（2026-12-08 用户明确指令） |
| `OPEN-AGOV-01` | 运维细节 | Evals 是否需要定时 Nightly 自动触发（Temporal Cron Schedule），还是首批仅支持管理后台手动触发 + CI API 触发？建议首批支持“后台手动 + CI API”，二期按需开启定时调度。 | 待确认（不阻塞实施） |

---

[需求导航](00-需求导航.md) · [主设计58](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md) · [PRD41](../prd/41-Agent自治知识库、HITL交互与动态Evals后台治理.md) · [Plan47](../plan/47-Agent自治知识库、HITL与动态Evals后台治理实施计划.md)
