# Agent 解析质量、HITL 中断恢复与动态 Evals 治理需求

> 2026-12-13 · [SRC-AGH-36](02-完整创作Agent与Skill多Agent需求.md#src-agh-36) 修订 DEC-AGOV-01、04 中的项目知识处理范围。保留原始决策、记忆、评测与审批要求。
>
> **关联文档**：[主设计58 · Agent 解析质量、HITL 统一内核与动态 Evals 后台治理架构设计](../design/07-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md) · [产品交付 PRD41](../prd/06-Agent自治知识库、HITL交互与动态Evals后台治理.md#agent-gov-ac) · [实施计划 Plan47](../plan/02-Agent自治知识库、HITL与动态Evals后台治理实施计划.md) · [设计50 · 创作项目知识库设计](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md) · [设计55 · Agent 短期记忆与长期记忆架构设计](../design/04-Agent短期记忆与长期记忆架构设计.md) · [设计56 · Agent 意图识别与工具调用及任务编排架构设计](../design/05-Agent意图识别与工具调用及任务编排架构设计.md) · [设计57 · Agent 模式视频媒体生产闭环与 Skill 运行时治理架构设计](../design/06-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md)

## 1. 背景、利益相关方、系统边界与问题证据

### 1.1 业务背景与利益相关方

2026-12-19 对照[生产审批与治理中断](../design/07-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#human-decision-authority)后，当前需求聚焦于创作者能否在正确的位置接续、能否核对已生效的决定以及能否用脱敏案例复验故障。

1. 项目资料应由所属业务域维护，人工审批与动态评测沿用 Agent 治理能力。
2. 缺少按原文定位漏场、误绑和核对进度的质量信号。
3. 审批、计划审核与澄清要能区分，修改付费输入后必须重新报价确认。原任务受理后只能查原结果。
4. 治理后台需要展示解析质量、记忆健康、动态评测和中断状态。单个模块测试通过无法证明与真实制作交接成功。

| 利益相关方 | 核心诉求 | 关注边界 |
| --- | --- | --- |
| 平台管理员 | 查看解析质量、记忆健康、评测结果和人工审批态势 | 仅展示脱敏汇总，项目原文另验权限 |
| 创作者 | 需要澄清、审查计划或批准清单时，可修改、反馈或取消，完成项保留 | 用户可选择介入档位。涉及新增消费或不可逆动作仍需明确确认 |
| 研发 | 复用 Go 业务授权和回执，Agent 维护中断与评测 | 不复制原文、钱包或付款决定 |

### 1.2 系统边界与外部依赖

- **Agent 服务独立自治范围**：
  1. **解析质量**：按 [设计50](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md#subject-occurrence) 提交候选，Go 汇总可见范围内的失败、未归场、待核与错绑问题。
  2. **人工介入**　统一澄清、计划、动作和阶段审阅的交互。Agent 保持运行检查点，付款提交和结果按原业务决定接续。
  3. **零硬编码动态 Evals 引擎**：评测集、用例、评分标准（Rubric）、套件阈值、评测 Run 与逐条明细全部持久化在 Agent Prisma 数据库；支持可插拔确定性评估器与 LLM-as-a-Judge 评估器、Langfuse Trace Score 自动上报与线上坏例一键沉淀。
- **Go 业务职责**
  - Backend 维护用户与管理员身份、项目权限、正式资料、审批、任务、计价与对账。Canvas 维护文档、修订及画布选择的实际写入。后台沿授权接口分别读取。[权威边界](../design/01-Pi架构与技术选型设计.md#agent-service-owners)。
- **明确排除项（非目标）**：
  - **不引入 PDF 解析与 OCR 能力**：不接入重型 OCR 服务或版面视觉模型，聚焦自有纯文本、Markdown、非宏 DOCX、剧本与画布结构文本。
  - **不做商业化多租户开放平台（SSO/SAML/外部 SaaS 连接器市场）**：围绕自用高质、高可控、低耦合目标建设。
  - **严禁通过静态 JSON/YAML 文件硬编码评测集、评分 Rubric 或业务阈值**。

### 1.3 初次巡检记录

以下 PROB-AGOV-01～04 记录初稿问题。后续已有治理入口、独立中断模块和动态评测数据结构。当前差距与接线范围见[设计58](../design/07-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md)，旧代码路径不作现行清单。

| 问题 ID | 严重度 | 现状、影响与代码证据 |
| --- | --- | --- |
| PROB-AGOV-01 | P0 | 单看模型输出无法发现漏处理的原文和错绑的主体 |
| `PROB-AGOV-02` | **P0** | **HITL 分裂且不可续跑、不可改参**：`agent/src/modules/orchestration/temporal/workflows/session-run.workflow.ts`（L51–160）仅支持资金报价审批且确认后直接结束 Run；`session.service.ts`（L2240–2247）遇到 `needsClarification` 直接提前结束本轮对话；`workflow-hitl.test.ts` 的 `suspend/resume` 仅停留在内存原型未接入主链与前端。 |
| `PROB-AGOV-03` | **P0** | **Evals 静态 JSON 硬编码，无法真实回归与动态演进**：`agent/tests/rag-golden-eval.test.ts`（L22–36）读取静态 `fixtures/rag-golden-dataset.json` 中写死的 `retrievedRefs` 做纯数学计算，未驱动真实切分/路由/检索/HITL/生成链路，且阈值写死在单测断言中；`langfuse.service.ts` 尚未上报 Trace Score 或同步动态评测集。 |
| `PROB-AGOV-04` | **P1** | **管理后台缺少解析质量、记忆、Evals 与 HITL 可视化治理入口**：`frontend/src/components/governance/admin-destinations.ts`（L25–33）仅包含用户、团队、模型、计费、通知、数据中心与日志中心，管理员无法在后台查看项目知识库入库质量、切分分片、索引代际、记忆状态、动态评测趋势或 HITL 挂起与策略。 |

## 2. 解决思路、取舍与对应设计

| 问题 ID | 解决思路及取舍 | 对应设计章节 | 确认状态 |
| --- | --- | --- | --- |
| PROB-AGOV-01 | 复用来源处理回执与核对记录，按集场核查覆盖和证据 | [设计50](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md#subject-occurrence) | 设计待验证 |
| PROB-AGOV-02 | 统一澄清、审核、审批和交接的展示与恢复检查点。费用由 Backend 保留原决定和原单，受理回执只解锁满足前置条件的动作 | [设计58 §2.2、§4.2](../design/07-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#hitl-kernel) | 已确认优先处理 HITL，接续方案待联验 |
| `PROB-AGOV-03` | 复用 Agent 已有 `eval_datasets / eval_cases / eval_suites / eval_runs / eval_results` 5 张表，实现零静态 JSON 硬编码的动态 Evals 引擎；代码只注册纯评估器算法，样本、Rubric、权重、门槛全由数据库动态加载，并支持线上 Run 零成本信号打分、Langfuse 同步与一键坏例沉淀。 | [设计58 §2.3、§4.3](../design/07-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#dynamic-evals) | 已确认（严禁 JSON 硬编码） |
| `PROB-AGOV-04` | 沿管理后台既有导航「Agent 治理」（`/admin/agent-governance`），内设「解析质量」「记忆与上下文」「动态 Evals」「HITL 与策略」四个视图，Go 汇总项目质量，其余视图经鉴权转发至 Agent。 | [设计58 §4.4](../design/07-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#admin-governance) | 已确认（管理员后台可见） |

## 3. 软件需求规格（SRS）

### 3.1 功能需求

| 规格 ID | 对应问题 | 触发与前置条件 | 系统行为、结果与例外 | 验证方法 |
| --- | --- | --- | --- | --- |
| FR-AGOV-01 | PROB-AGOV-01 | 读取授权来源 | 拦截空正文、乱码和失配版本，保留失败原因与重试入口。重复文本提示核对，不删除合法重复台词 | 导入与重试测试 |
| FR-AGOV-02 | PROB-AGOV-01 | 分集解析完成 | 按输入范围核对缺场、未归属行、关系证据与歧义，未完成不得当作零出场 | PRD19 AC-AH-61～64 |
| `FR-AGOV-03` | `PROB-AGOV-01` | 发生 L1 摘要、L2-A 偏好或 L2-B 跨会话记忆写入，或存在旧孤岛代码时 | **记忆写入防污染与单轨收敛**：长期记忆写入前执行主键/高相似度去重与“已确认事实 vs 讨论假设”过滤，防止幻觉与未定稿脑暴污染记忆；禁止候选和私有记忆覆盖正式项目事实。 | Agent 单元测试与架构边界检查 |
| FR-AGOV-04 | PROB-AGOV-02 | 澄清、计划、动作或阶段需要人工决定 | 保留原目标、版本、完成项和允许的操作。非收费决定由 Agent 保存，收费动作关联 Backend 原清单与决定。重开能解释当前等待原因 | 原会话重开、跨服务回执比对 |
| FR-AGOV-05 | PROB-AGOV-02 | 提交批准、修改、补充、反馈或取消 | 重复决定只应用一次。修改收费输入后废止旧方案并重新报价。仅在业务回执满足后续条件时继续。撤权、未知、取消均不得产生新派发 | 决定竞争、改参、迟到与重启 |
| `FR-AGOV-06` | `PROB-AGOV-02` | 管理员配置默认策略或用户在会话切换介入档位时 | **数据化 HITL 三级策略引擎**：从 Agent `hitl_policies` 表动态加载 `strict / balanced / autonomous` 策略规则与工具例外清单；Tier 0（只读）自动放行、Tier 1 按档位决定、Tier 2（计费与不可逆删除）为硬护栏永不绕过；前端以单一通用 `<InterruptCard />` 承接全部 4 类中断展示与响应。 | Agent 策略单测与前端组件测试 |
| `FR-AGOV-07` | `PROB-AGOV-03` | 管理员创建/维护评测集、用例、套件门槛或触发评测执行时 | **零硬编码动态 Evals 引擎**：评测集（`eval_datasets`）、用例（`eval_cases`）、套件与阈值（`eval_suites`）、评测运行（`eval_runs`）与明细（`eval_results`）全部存库管理，**禁止读取静态 JSON 文件或硬编码业务阈值**；支持可插拔确定性评估器（场次覆盖、路由与工具白名单、HITL 合规、出场精确率与召回率、编造引用数）与 LLM-as-a-Judge 评估器（动态加载 Rubric 与裁判模型），产出与基线 `baseline_run_id` 的逐条对比 Diff 并可选同步 Langfuse Dataset Run。 | Agent Evals 集成测试与无硬编码门禁测试 |
| `FR-AGOV-08` | `PROB-AGOV-03` | 每次线上 Run 结束，或管理员在后台标记坏例时 | **线上零成本打分与坏例一键沉淀**：Run 结束自动将确定性质量信号（编造引用数、工具错误率、重规划次数、证据缺口、HITL 次数、耗时/Token）写入 Agent 观测记录并同步 Langfuse Trace Score；管理员可将任意历史 Run 一键脱敏沉淀为指定 `eval_dataset` 下的新 `eval_case`。 | Agent 单元测试与后台联调测试 |
| FR-AGOV-09 | PROB-AGOV-04 | 平台管理员进入 Agent 治理 | 查看脱敏解析质量、记忆与失效状态、评测趋势与坏例、HITL 台账及策略。项目原文与纠错另验项目权限 | 后台鉴权与端到端测试 |
| FR-AGOV-10 | PROB-AGOV-02、SRC-AGV2-16 | 业务审批在途时，管理员处理治理记录或用户同时修改清单 | 区分治理响应、Backend 收到用户决定、执行者已应用、任务已受理。后台不能代用户确认，重复投递不得产生第二笔效果 | [AC-AGOV-06](../prd/06-Agent自治知识库、HITL交互与动态Evals后台治理.md#agent-gov-ac) · [QA-AGOV-06](../plan/02-Agent自治知识库、HITL与动态Evals后台治理实施计划.md#agov-verify) |

### 3.2 非功能需求

| 规格 ID | 维度 | 可量化指标与约束 | 验证方法 |
| --- | --- | --- | --- |
| NFR-AGOV-01 | 服务和数据边界 | Agent 只读写本域运行与评测。复用统一 SQL 入口，禁止独立 ORM 迁移和跨库复制。Go 负责授权与业务结果 | 对照结构、权限与模块测试 |
| `NFR-AGOV-02` | Evals 零硬编码规范 | 正式 Evals 运行引擎与套件配置中静态 JSON 数据集文件依赖 = `0`，写死在代码中的评测通过阈值 = `0`（单测仅允许内存构造算法输入，不替代动态 Evals 体系）。 | 代码审计与静态检查 |
| `NFR-AGOV-03` | 权限与资金安全底线 | 管理后台全部 `/api/platform/agent-governance/*` 接口强制校验 `platform_admin`，普通成员返回 `403`；HITL 任何策略档位均不得绕过 Go 资金冻结与原子确认机制；越权访问或越权审批通过率 = `0%`。 | Go 权限集成测试与策略单测 |
| `NFR-AGOV-04` | 性能与稳定性 | HITL Temporal 挂起期间 Agent Worker 无需常驻等待进程；单次 Evals 批量执行受并发限流与单次预算上限保护，不阻塞线上创作会话。 | 基准测试与并发压测 |
| `NFR-AGOV-05` | 前端工程规范 | 管理后台与 `<InterruptCard />` 100% 使用项目语义化主题 Token，通过 `theme-policy.test.ts`、`business-storage-policy.test.ts` 与 OpenAPI 生成客户端规范。 | 前端全量 CI 检查 |

### 3.3 数据与接口需求

- **DR-AGOV-01**　复用 `agent_interrupts`、`hitl_policies` 与五张 `eval_*` 表。治理记录须能追到所属运行与决定，只保留必要引用与脱敏内容。
- **IR-AGOV-01**　公开入口提供可恢复的待处理项、决定结果及后续状态。统一事件和响应地址属于候选合同。沿原批准与控制投递处理已受理决定，不能将管理端响应当作付款确认。
- **IR-AGOV-02**　Go Backend 在 `/api/platform/agent-governance/*` 对管理员鉴权，按来源汇总项目质量与 Agent 记忆、中断和评测数据。治理访问不授予原文读取权。

## 4. 关键待确认项与来源追溯

| 编号 | 类别 | 内容与建议决策 | 状态 |
| --- | --- | --- | --- |
| `DEC-AGOV-01` | 架构边界 | Agent 完整能力（知识加工质检、HITL、动态 Evals）全部归 Agent 服务自治，与 Go 业务服务保持低耦合。 | **原确认**（2026-12-08，范围变更见页首） |
| `DEC-AGOV-02` | 文档范围 | 明确不引入 PDF 与额外 OCR 引擎，聚焦 `TXT / Markdown / 非宏 DOCX / 剧本 / 画布文本` 的写入质量提升。 | **原确认**（2026-12-08，范围变更见页首） |
| `DEC-AGOV-03` | Evals 规范 | 严禁使用静态 JSON 文件硬编码评测集与阈值，评测数据、Rubric、阈值、运行结果全入库动态治理。 | **原确认**（2026-12-08，范围变更见页首） |
| `DEC-AGOV-04` | 管理后台 | 管理员在现有 `/admin` 管理后台可完整查看并治理知识库体系、记忆状态、动态 Evals 与 HITL 态势。 | **原确认**（2026-12-08，范围变更见页首） |
| `OPEN-AGOV-01` | 运维细节 | Evals 是否需要定时 Nightly 自动触发（Temporal Cron Schedule），还是首批仅支持管理后台手动触发 + CI API 触发？建议首批支持“后台手动 + CI API”，二期按需开启定时调度。 | 待确认（不阻塞实施） |

---

[需求导航](../../index.mdx) · [主设计58](../design/07-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md) · [PRD41](../prd/06-Agent自治知识库、HITL交互与动态Evals后台治理.md) · [Plan47](../plan/02-Agent自治知识库、HITL与动态Evals后台治理实施计划.md)
