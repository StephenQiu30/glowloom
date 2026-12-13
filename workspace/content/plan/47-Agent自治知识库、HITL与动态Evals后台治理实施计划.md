# Agent 解析质量、HITL 与动态 Evals 后台治理实施计划

> 2026-12-08 · 实施计划立项稿。主 PRD 为[PRD41](../prd/41-Agent自治知识库、HITL交互与动态Evals后台治理.md#agent-gov-ac)，架构合同见[设计58](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md)，需求来源见[需求40](../requirement/40-Agent自治知识库写入质量、HITL中断恢复与动态Evals治理需求.md)。

## 1. 交付目标与分期策略

坚持 **Agent 服务完全自治、与 Go 业务服务极薄解耦** 的原则，分 **三个独立可验收里程碑（M1 → M2 → M3）** 推进，每个里程碑均可独立合并到 `main` 并保障全量 CI 100% 绿色：

- **M1（最高优先级）**：落地统一 **HITL 内核**（`Interrupt / Checkpoint / Resume` + `HitlPolicyEngine` + Temporal 续跑 + 前端通用 `<InterruptCard />`），彻底打通 4 类中断、5 种人工动作与审批后 DAG 续跑。
- **M2**：复用项目解析回执，展示脱敏质量与记忆健康度。
- **M3**：落地 **零硬编码动态 Evals 引擎**（5 张 Agent Prisma 表 + 7 类插件 Grader + 动态 LLM Judge + Langfuse Score 自动上报 + 坏例一键沉淀 + 动态 CLI），补齐管理后台 **「动态 Evals」「HITL 与策略」** 两个视图。

## 2. 前置条件与工程约束

| 检查项 | 约束与准入条件 |
| --- | --- |
| 数据层隔离 | 新增 7 张表全部落在 `agent/prisma/schema.prisma`（Agent 独立数据库迁移），Go 业务库零新增智能体业务 DDL。 |
| 零硬编码红线 | M3 正式 Evals 严禁读取静态 JSON 数据集或硬编码阈值；所有数据集、用例、Rubric、阈值通过 Agent DB 与 API 动态管理。 |
| 文档范围边界 | 严格不引入 PDF 解析与 OCR 依赖，仅围绕 `TXT / Markdown / 非宏 DOCX / 剧本 / 画布文本` 提质。 |
| 模块与安全边界 | Agent 遵守 `module-boundaries.test.ts` 与 Temporal 沙箱纯净；Go 保持唯一资金与 `platform_admin` 鉴权权威；前端遵守 OpenAPI 生成契约、语义主题 Token 与零浏览器业务持久化规范。 |

<a id="agov-tasks"></a>

## 3. 分阶段任务拆解与交付物

### M1：统一 HITL 中断/挂起/恢复内核与前端交互

| 任务 ID | 范围与核心动作 | 关键代码落点 | 可验证交付物与退出条件 | 对应验收 |
| --- | --- | --- | --- | --- |
| `T-AGOV-01` | **HITL 数据模型与策略引擎**：在 `agent/prisma/schema.prisma` 新增 `agent_interrupts` 与 `hitl_policies` 迁移；实现 `HitlPolicyEngineService`（`strict / balanced / autonomous` + Tier 0/1/2 硬护栏，禁止将 Tier 2 写入自动放行白名单）。 | `agent/prisma/schema.prisma`、`agent/src/modules/hitl/hitl-policy.service.ts`、`hitl.repository.ts` | 迁移与 Prisma Client 生成通过；策略引擎单测覆盖三档位与 Tier 2 不可绕过红线。 | `AC-AGOV-01` |
| `T-AGOV-02` | **统一 Checkpoint 与 Temporal 续跑**：实现 `HitlCheckpointService` 与 `interruptibleRunWorkflow`（向后兼容 `creativeApprovalWorkflow`），支持 `clarification / plan_review / action_approval / checkpoint_handoff` 挂起与 `approve / edit / provide_input / reject_with_feedback / cancel` 幂等唤醒；计费确认成功后将回执写回 Checkpoint 续跑 DAG 后续步骤。 | `agent/src/modules/hitl/hitl-checkpoint.service.ts`、`agent/src/modules/orchestration/temporal/workflows/interruptible-run.workflow.ts`、`session.service.ts`、`task-orchestrator.service.ts` | 审批后续跑、改参续跑、打回重规划与重复 `decision_id` 幂等集成测试全部通过；既有 `session-approval.test.ts` 与 Go 边界测试零回归。 | `AC-AGOV-01` |
| `T-AGOV-03` | **前端通用 `<InterruptCard />` 与档位切换**：在对话流新增唯一通用中断卡片消费 `run.interrupted / run.resumed` SSE 事件，支持选项表单、可编辑计划清单、报价/Diff 确认与打回反馈；补充会话级 HITL 档位切换器与 Go 薄路由转发。 | `backend/internal/agent/adapter/http/`、`frontend/src/components/conversations/interrupt-card.tsx`、`conversation-thread.tsx` | 前端组件单测、`theme-policy.test.ts`、`business-storage-policy.test.ts` 与 `next build` 全绿。 | `AC-AGOV-01`、`AC-AGOV-04` |

### M2：解析与记忆质量

| 任务 ID | 范围与核心动作 | 关键代码落点 | 可验证交付物与退出条件 | 对应验收 |
| --- | --- | --- | --- | --- |
| T-AGOV-04 | 对照原文和处理回执检查失败、未归场和待核数量 | [设计50](../design/50-创作项目知识库设计.md#subject-occurrence) | 授权范围与原项目一致，无重复正文 | AC-AGOV-02 |
| `T-AGOV-05` | **记忆写入防污染治理**：在 `ContextCompactorService` 与 `ContextMemoryRepository` 增加写入前去重、冲突覆盖与“已确认事实 vs 未定稿假设”过滤，暴露脱敏记忆健康度聚合查询。 | `agent/src/modules/context/context-compactor.service.ts`、`context-memory.repository.ts` | 重复偏好/冲突摘要/幻觉假设写入拦截单测通过。 | `AC-AGOV-02` |
| T-AGOV-06 | Go 汇总项目指标并代理 Agent 记忆指标，更新 OpenAPI 与后台 | 解析质量、记忆健康 | 非管理员拒绝，管理权不授予正文访问 | AC-AGOV-04、05 |

### M3：零硬编码动态 Evals 引擎与完整治理看板

| 任务 ID | 范围与核心动作 | 关键代码落点 | 可验证交付物与退出条件 | 对应验收 |
| --- | --- | --- | --- | --- |
| `T-AGOV-07` | **动态 Evals 数据层与插件评估器**：在 `agent/prisma/schema.prisma` 新增 `eval_datasets / eval_cases / eval_suites / eval_runs / eval_results` 5 张表；实现 `GraderRegistryService`（7 类确定性 + LLM-as-a-Judge 评估器）与 `EvalRunnerService`（并发限流、预算上限、库内阈值门禁、基线 Diff）。 | `agent/src/modules/evals/grader-registry.service.ts`、`eval-runner.service.ts`、`eval.repository.ts` | 零静态 JSON 文件依赖；动态 CRUD、7 类 Grader、预算熔断与基线 Diff 集成测试通过。 | `AC-AGOV-03` |
| `T-AGOV-08` | **线上自动记分、Langfuse 同步与坏例一键沉淀**：扩展 `LangfuseService.recordScore` 在每次 Run 结束自动上报零成本确定性信号；实现 `EvalCaptureService` 支持从任意历史 Run 一键脱敏沉淀为 `eval_cases`；提供动态 `pnpm eval:run --suite <slug>` CLI 入口。 | `agent/src/infrastructure/observability/prompt-registry.service.ts`、`agent/src/modules/evals/eval-capture.service.ts`、`agent/src/modules/evals/eval.cli.ts` | 线上 Run 自动记分测试、坏例一键沉淀测试与动态 CLI 退出码验证通过。 | `AC-AGOV-03` |
| `T-AGOV-09` | **管理后台「动态 Evals」与「HITL 看板」视图**：在 `/admin/agent-governance` 补齐「动态 Evals 中心」（数据集/用例/套件阈值 CRUD、一键沉淀坏例、触发评测、趋势与基线 Diff 抽屉）与「HITL 中断与策略看板」（实时挂起/历史台账、采纳/改参/打回率、全局与项目默认策略编辑）。 | `frontend/src/app/admin/agent-governance/_components/evals-panel.tsx`、`hitl-panel.tsx` | 全量 4 个后台治理视图交互测试、主题/存储策略测试与全仓库 CI 100% 绿灯。 | `AC-AGOV-03`、`AC-AGOV-04`、`AC-AGOV-05` |

<a id="agov-verify"></a>

## 4. 验证步骤与验收门禁

每个里程碑合并前必须依次通过：

1. **Agent 验证**：`cd agent && pnpm typecheck && pnpm lint && pnpm build && pnpm test`（含 `module-boundaries.test.ts` 与隔离 PG 集成测试）。
2. **Go 验证**：`cd backend && golangci-lint run ./... && go vet ./... && go test -race ./...`（含 `platform_admin` 鉴权与 Agent 边界集成测试）。
3. **Frontend 验证**：`cd canvas && pnpm check && pnpm test && pnpm build`，随后 `cd frontend && pnpm lint && pnpm format:check && pnpm test && pnpm build`（重点覆盖 `theme-policy.test.ts`、`business-storage-policy.test.ts` 与 OpenAPI 生成校验）。
4. **Workspace 文档验证**：`cd workspace && pnpm lint && pnpm format:check && node --test tests/content-navigation.test.mjs && pnpm build`。

## 5. 风险与回滚预案

| 风险 | 缓解与回滚手段 |
| --- | --- |
| 新 `interruptibleRunWorkflow` 与在途旧审批 Run 历史不兼容 | 保留 `creativeApprovalWorkflow` 独立名称与回放路径，仅新发起 Run 路由至新工作流，支持按开关一键切回。 |
| 换版导致评测失真 | 固定解析器与来源版本，保留首次结果，按同一标注集复验 |
| LLM-as-a-Judge 评测开销失控 | `eval_suites.judgeConfigJson` 强制配置单次最大预算与并发上限，超预算立即熔断停止且不影响在线会话额度。 |

---

[Plan 导航](00-Plan导航.md) · [PRD41](../prd/41-Agent自治知识库、HITL交互与动态Evals后台治理.md) · [主设计58](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md) · [需求40](../requirement/40-Agent自治知识库写入质量、HITL中断恢复与动态Evals治理需求.md)
