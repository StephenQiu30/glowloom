# Agent 解析质量、HITL 与动态 Evals 后台治理实施计划

> 2026-12-08 · 实施计划立项稿。主 PRD 为[PRD41](../prd/06-Agent自治知识库、HITL交互与动态Evals后台治理.md#agent-gov-ac)，架构合同见[设计58](../design/07-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md)，需求来源见[需求40](../requirement/07-Agent自治知识库写入质量、HITL中断恢复与动态Evals治理需求.md)。

## 1. 交付目标与分期策略

沿[决策归属](../design/07-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#human-decision-authority)分三段验收。M1 对应[阶段 3](01-Agent服务Pi架构重构执行计划.md#agent-stage-exits)，M2 的证据可随阶段 2 准备，M3 在阶段 5 联验。三段均需保留原生产决定与核账路径。

- **M1**　先关联原决定与状态，再验证四类中断和五种动作。收费提案由原审批流程控制。
- **M2**：复用项目解析回执，展示脱敏质量与记忆健康度。
- **M3**：落地 **零硬编码动态 Evals 引擎**（5 张 Agent Prisma 表 + 7 类插件 Grader + 动态 LLM Judge + Langfuse Score 自动上报 + 坏例一键沉淀 + 动态 CLI），补齐管理后台 **「动态 Evals」「HITL 与策略」** 两个视图。

## 2. 前置条件与工程约束

| 检查项 | 约束与准入条件 |
| --- | --- |
| 数据层隔离 | 先对照 `backend/db/schema/18-agent-runtime.sql` 与 `agent/prisma/schema.prisma`，复用中断、策略和评测表。统一结构入口，不运行独立 Prisma 迁移 |
| 零硬编码红线 | M3 正式 Evals 严禁读取静态 JSON 数据集或硬编码阈值；所有数据集、用例、Rubric、阈值通过 Agent DB 与 API 动态管理。 |
| 文档范围边界 | 严格不引入 PDF 解析与 OCR 依赖，仅围绕 `TXT / Markdown / 非宏 DOCX / 剧本 / 画布文本` 提质。 |
| 模块与安全边界 | Agent 遵守 `module-boundaries.test.ts` 与 Temporal 沙箱纯净；Go 保持唯一资金与 `platform_admin` 鉴权权威；前端遵守 OpenAPI 生成契约、语义主题 Token 与零浏览器业务持久化规范。 |

<a id="agov-tasks"></a>

## 3. 分阶段任务拆解与交付物

| 里程碑 | 保留与重构 | 有条件删除或停用 | 验收与回退 |
| --- | --- | --- | --- |
| M1 | 保留生产审批、运行租约和原单，统一展示与非付费交互 | 双端核对通过后移除重复唤醒。治理记录永远不能独立触发付款 | AC-AGOV-01、06。中断处重启、两端竞争与改价。异常关闭新接续，保留原确认和查单 |
| M2 | 保留项目来源、纠正记录与显式偏好。脱敏聚合失败与缺项 | 同范围结果可复现后去除脱离来源的重复推断。禁止恢复退役的项目向量处理 | AC-AGOV-02、04。权限变更后正文不可见。回退关闭汇总，仅由原项目核验 |
| M3 | 保留现有数据库套件和手动采集。增加经审核的故障样本、版本与差异 | 动态套件覆盖后移除正式评分对静态数据的依赖，保留确定性工程测试 | AC-AGOV-03～05。回放无生产写入。超预算或失败时停评测，原运行继续 |

### M1：统一 HITL 中断/挂起/恢复内核与前端交互

| 任务 ID | 范围与核心动作 | 关键代码落点 | 可验证交付物与退出条件 | 对应验收 |
| --- | --- | --- | --- | --- |
| T-AGOV-01 | 复用中断与策略表，核对三级策略与实时授权 | `agent/src/modules/hitl/` | 三档均不能绕过资金、撤权及不可逆操作保护 | AC-AGOV-01 |
| T-AGOV-02 | 将运行检查点与原审批回执关联。先验证生产流程兼容与重放，再接续非计费中断 | `creativeApprovalWorkflow`、`HitlCheckpointService` 与 Backend 决定投递 | 丢失响应、改价、重复决定和取消均能查回原状态，不出现两个审批执行者 | AC-AGOV-01、06 |
| T-AGOV-03 | 统一卡片展示，按实际许可呈现操作。不直接调用 Agent 内部接口 | Go 公开接口与前端会话组件 | 刷新不丢决定，管理员操作不能当用户付款。主题、存储及生成合同检查通过 | AC-AGOV-01、04、06 |

### M2：解析与记忆质量

| 任务 ID | 范围与核心动作 | 关键代码落点 | 可验证交付物与退出条件 | 对应验收 |
| --- | --- | --- | --- | --- |
| T-AGOV-04 | 对照原文和处理回执检查失败、未归场和待核数量 | [设计50](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md#subject-occurrence) | 授权范围与原项目一致，无重复正文 | AC-AGOV-02 |
| `T-AGOV-05` | **记忆写入防污染治理**：在 `ContextCompactorService` 与 `ContextMemoryRepository` 增加写入前去重、冲突覆盖与“已确认事实 vs 未定稿假设”过滤，暴露脱敏记忆健康度聚合查询。 | `agent/src/modules/context/context-compactor.service.ts`、`context-memory.repository.ts` | 重复偏好/冲突摘要/幻觉假设写入拦截单测通过。 | `AC-AGOV-02` |
| T-AGOV-06 | Go 汇总项目指标并代理 Agent 记忆指标，更新 OpenAPI 与后台 | 解析质量、记忆健康 | 非管理员拒绝，管理权不授予正文访问 | AC-AGOV-04、05 |

### M3：零硬编码动态 Evals 引擎与完整治理看板

| 任务 ID | 范围与核心动作 | 关键代码落点 | 可验证交付物与退出条件 | 对应验收 |
| --- | --- | --- | --- | --- |
| `T-AGOV-07` | **动态 Evals 数据层与插件评估器**：在 `agent/prisma/schema.prisma` 复用 `eval_datasets / eval_cases / eval_suites / eval_runs / eval_results` 5 张表；实现 `GraderRegistryService`（7 类确定性 + LLM-as-a-Judge 评估器）与 `EvalRunnerService`（并发限流、预算上限、库内阈值门禁、基线 Diff）。 | `agent/src/modules/evals/grader-registry.service.ts`、`eval-runner.service.ts`、`eval.repository.ts` | 零静态 JSON 文件依赖；动态 CRUD、7 类 Grader、预算熔断与基线 Diff 集成测试通过。 | `AC-AGOV-03` |
| `T-AGOV-08` | **线上自动记分、Langfuse 同步与坏例一键沉淀**：扩展 `LangfuseService.recordScore` 在每次 Run 结束自动上报零成本确定性信号；实现 `EvalCaptureService` 支持从任意历史 Run 一键脱敏沉淀为 `eval_cases`；提供动态 `pnpm eval:run --suite <slug>` CLI 入口。 | `agent/src/infrastructure/observability/prompt-registry.service.ts`、`agent/src/modules/evals/eval-capture.service.ts`、`agent/src/modules/evals/eval.cli.ts` | 线上 Run 自动记分测试、坏例一键沉淀测试与动态 CLI 退出码验证通过。 | `AC-AGOV-03` |
| `T-AGOV-09` | **管理后台「动态 Evals」与「HITL 看板」视图**：在 `/admin/agent-governance` 补齐「动态 Evals 中心」（数据集/用例/套件阈值 CRUD、一键沉淀坏例、触发评测、趋势与基线 Diff 抽屉）与「HITL 中断与策略看板」（实时挂起/历史台账、采纳/改参/打回率、全局与项目默认策略编辑）。 | `frontend/src/app/admin/agent-governance/_components/evals-panel.tsx`、`hitl-panel.tsx` | 全量 4 个后台治理视图交互测试、主题/存储策略测试与全仓库 CI 100% 绿灯。 | `AC-AGOV-03`、`AC-AGOV-04`、`AC-AGOV-05` |

<a id="agov-verify"></a>

## 4. 验证步骤与验收门禁

**2026-12-19 增量核验**　已核对 SQL、Prisma 与管理入口。[隔离复验](../../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#glowloom-execution-review)中的误调用可脱敏转为回归题。当前没有证据证明全部生产审批都经过治理中断，不能按统一接通验收。后续结果与权限边界见[本地治理验收](#governance-local-acceptance)。

<a id="governance-local-acceptance"></a>

### 2026-12-20 本地治理验收

| 范围 | 本地证据与限制 |
| --- | --- |
| M1 · 决定 | [公开澄清与接续](../../../../backend/tests/agentboundary/run_interaction_test.go)校验所属人、同一决定重复提交和竞争响应。[可编辑流程](../../../../backend/tests/agentboundary/flow_approval_test.go)在待批准和已决定未投递处换进程，按原报价恢复。策略与交互由 Agent 维护，付费批准由 Go 受理，管理端不代替作者付款 |
| M2 · 质量 | [跨集纠正](../../../../backend/tests/agentboundary/cross_episode_test.go)核对已确认的出场关系、场次和证据。[记忆复验](06-Agent记忆模块实施计划.md#memory-local-acceptance)检查来源失效、偏好冲突及压缩。后台查看计数不授予正文访问权 |
| M3 · 样本 | [Go 公开治理入口](../../../../backend/tests/agentboundary/governance_local_test.go)核对至少七项评分器、隔离采集、同源查重、审批与评分明细。默认停用新采集样本。浏览器用同一受控样本核对 E1 匹配和 E9 错配，历史结果保持原定义 |
| M3 · 可复查 | [管理接口和命令行](../../../../agent/tests/governance-http.test.ts)检查旧版本冲突、已引用题目保护、停用和失败退出码。[追踪隐私](../../../../agent/tests/observation-privacy.test.ts)接本地监听端，只记录允许的数值与不透明标识。未向外部追踪平台发送正文 |

执行[隔离入口](01-Agent服务Pi架构重构执行计划.md#agent-local-acceptance)可复跑服务与组件检查。管理页另在 1320 和 390 像素视口核对。正式盲评按[独立作品配对流程](01-Agent服务Pi架构重构执行计划.md#agent-paired-verification)执行，治理题通过率只适用于该套题。

**QA-AGOV-06**　在隔离环境对同一决定同时触发改价、重复投递、工作流重启及管理员响应。用 `agent/tests/design58-governance.test.ts` 与 `session-approval.test.ts` 分别验证两个模块，再经正式用户入口对照 [QA-MEDIA-04、05](08-Agent媒体制作与原单恢复实施计划.md#media-test-matrix)。记录用户、原清单、有效决定、原单和实际效果。单测通过只能说明模块行为。另断开评测与追踪服务，确认主任务、权限和账务仍可核对。

每个里程碑合并前必须依次通过：

1. **Agent 验证**：`cd agent && pnpm typecheck && pnpm lint && pnpm build && pnpm test`（含 `module-boundaries.test.ts` 与隔离 PG 集成测试）。
2. **Go 验证**：`cd backend && golangci-lint run ./... && go vet ./... && go test -race ./...`（含 `platform_admin` 鉴权与 Agent 边界集成测试）。
3. **Frontend 验证**：`cd canvas && pnpm typecheck && pnpm lint && pnpm format:check && pnpm test`，随后 `cd frontend && pnpm lint && pnpm format:check && pnpm test && pnpm build`（重点覆盖 `theme-policy.test.ts`、`business-storage-policy.test.ts` 与 OpenAPI 生成校验）。
4. **Workspace 文档验证**：`cd workspace && pnpm lint && pnpm format:check && node --test tests/content-navigation.test.mjs && pnpm build`。

## 5. 风险与回滚预案

| 风险 | 缓解与回滚手段 |
| --- | --- |
| 新的中断处理影响存量审批 | 关闭新增接续，原 `creativeApprovalWorkflow` 继续处理已受理审批。按原决定核账，不重启另一份付款流程 |
| 换版导致评测失真 | 固定解析器与来源版本，保留首次结果，按同一标注集复验 |
| LLM-as-a-Judge 评测开销失控 | `eval_suites.judgeConfigJson` 强制配置单次最大预算与并发上限，超预算立即熔断停止且不影响在线会话额度。 |

---

[Plan 导航](../../index.mdx) · [PRD41](../prd/06-Agent自治知识库、HITL交互与动态Evals后台治理.md) · [主设计58](../design/07-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md) · [需求40](../requirement/07-Agent自治知识库写入质量、HITL中断恢复与动态Evals治理需求.md)
