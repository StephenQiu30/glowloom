# Agent 解析质量、HITL 交互与动态 Evals 后台治理

> 2026-12-08 · 产品评审稿。主设计为[设计58](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md)，需求来源为[需求40](../requirement/40-Agent自治知识库写入质量、HITL中断恢复与动态Evals治理需求.md)，执行排期见[实施计划 Plan47](../plan/47-Agent自治知识库、HITL与动态Evals后台治理实施计划.md)。

## 1. 产品目标与成功指标

将织光（Glowloom）的 Agent 服务打造为**独立自治、高质量、可评测、后台可视**的自用智能体中枢：创作者在任务执行中拥有丝滑的 **Human-in-the-Loop（澄清、审计划、改参数、打回重规划、确认后续跑）** 体验；管理员在现有 `/admin` 后台即可一站式巡检 **解析质量、记忆健康度、零硬编码动态 Evals 与 HITL 运行态势**。

| 目标维度 | 成功指标与定义 | 数据来源 | 通过标准 |
| --- | --- | --- | --- |
| HITL 闭环体验 | 4 类中断（澄清/计划/计费写操作/里程碑）统一走 `<InterruptCard />` 且支持原地续跑、改参续跑与带反馈重规划 | `agent_interrupts` 与端到端测试 | 审批后 DAG 续跑成功率 = `100%`，`edit` 与 `reject_with_feedback` 全链路可用 |
| 解析质量 | 输入异常可定位，未处理范围可见 | 场次与来源处理回执 | 失败和未核对场次不计为已核对空场 |
| 动态 Evals 规范度 | 评测集、用例、Rubric 与通过阈值全部动态持久化并在后台可治理 | `eval_datasets / cases / suites / runs` | 正式评测体系静态 JSON 依赖 = `0`，支持一键坏例沉淀与基线 Diff |
| 管理后台可见性 | 管理员在 `/admin/agent-governance` 完整查看解析质量、记忆、Evals 与 HITL 四个视图 | 后台权限与功能验收 | 非 `platform_admin` 严格拦截（`403`），4 个治理视图数据与操作全部可用 |

## 2. 目标角色与核心场景

### 2.1 目标角色

- **自用创作者**：在对话与画布中把复杂多步任务交给 Agent，只在关键节点介入——缺信息时点选补充、计划不合意时直接勾改步骤、报价太贵时直接提意见换模型、批准生成后 Agent 自动接着完成后续上画布动作；可根据工作风格切换 `strict / balanced / autonomous` 介入档位。
- **平台管理员**查看脱敏解析异常、记忆健康、评测差异与中断状态。

### 2.2 关键旅程

1. **旅程 A：HITL 改参数续跑与打回重规划**
   - 创作者发起复合任务：“查第 1 集主角服装设定，然后生成 2 个镜头视频并放到画布上”。
   - Agent 完成第 1 步取证后，在第 2 步报价处弹出通用 `<InterruptCard />` 展示报价与参数。
   - 创作者选择「修改参数」将时长从 8 秒改为 5 秒，或选择「提意见重做」输入“换成 fast 模型” → Agent 不丢弃第 1 步已查好的设定，原地重报价并等待确认 → 创作者点击「批准」后，Agent 确认生成并**自动推进第 3 步上画布**。
2. **旅程 B：管理员巡检解析质量**
   - 在「解析质量」查看按版本汇总的失败码、未归场与待核数量。平台权限不展示剧本正文。
   - 有项目编辑权的创作者回到原场纠正候选或重试失败范围。
3. **旅程 C：零硬编码动态 Evals 回归与坏例沉淀**
   - 管理员发现某次线上 Run 漏检了第 2 集道具设定，在后台观测/Run 列表中点击「沉淀为评测用例」，补充期望证据与评分要点，直接保存到数据库的指定 `EvalDataset`（无需碰代码、无需写 JSON 文件）。
   - 修改解析策略或 Prompt 后，管理员在「动态 Evals」Tab 点击「运行评测套件」，系统按数据库里的用例与阈值自动跑完确定性 Grader + LLM Judge，并以红绿 Diff 展示相对基线版本的每一项变化。

## 3. 交付范围与明确非目标

| 里程碑 | 交付内容 | 关联设计 |
| --- | --- | --- |
| **M1：统一 HITL 内核与交互** | `HitlModule`（`agent_interrupts` + `hitl_policies`）、Temporal `interruptibleRunWorkflow`、5 种人工动作、DAG 续跑、前端通用 `<InterruptCard />` 与档位切换 | [设计58 §2.2、§3.2、§4.2](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#hitl-kernel) |
| M2 解析与记忆 | 复用项目处理回执与核对状态，展示脱敏汇总和记忆健康 | [设计58 §2.1](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#knowledge-quality) |
| **M3：零硬编码动态 Evals 与完整治理看板** | `EvalModule`（5 张 Prisma 表、7 类插件 Grader、LLM Judge、Langfuse Score 同步、坏例一键沉淀、动态 CLI）、后台「动态 Evals」与「HITL 看板」Tab | [设计58 §2.3、§3.3、§4.3、§4.4](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md#dynamic-evals) |

### 明确非目标

1. **不做 PDF 解析与 OCR**：仅覆盖 `TXT / Markdown / 非宏 DOCX / 剧本 / 画布文本`。
2. **不做静态 JSON 文件评测集**：禁止用仓库静态 JSON 替代动态数据库评测体系。
3. **不做外部商业多租户连接器市场与 SSO/SAML 改造**。

## 4. 核心业务规则

| 规则 ID | 规则内容 | 异常与兜底 |
| --- | --- | --- |
| `BR-AGOV-01` | 任何 HITL 策略档位（包括 `autonomous`）都不得跳过 Tier 2 硬护栏（计费生成与不可逆删除）。 | 管理员试图将 Tier 2 工具加入自动放行白名单时，API 与前端同步拒绝并提示原因。 |
| `BR-AGOV-02` | 对同一 `interrupt_id` 携带相同 `decision_id` 的重复提交必须幂等；对已解决或超时的中断提交响应必须明确返回状态冲突，严禁重复执行动作。 | 前端收到 `resolved / expired` 状态后立即刷新卡片为只读终态。 |
| BR-AGOV-03 | 空正文、乱码、修订失配阻断采用，缺口和歧义提示复核 | 保留原因，按当前权限重试 |
| `BR-AGOV-04` | 动态 Evals 触发执行必须受单次预算上限与并发数限制，不得抢占线上创作会话配额或导致失控模型账单。 | 超预算时立即优雅中止剩余用例并标记 Run 为 `failed (budget_exceeded)`。 |
| `BR-AGOV-05` | 管理后台 `/admin/agent-governance` 全量接口仅对 `platform_admin` 开放，记忆与对话内容在管理员视图默认做必要脱敏与最小披露。 | 普通用户或失效会话访问统一返回 `403` / `401`。 |

<a id="agent-gov-ac"></a>

**人工决定的重复提交（AC-AGOV-01）** 同一中断与决定 ID 的同参重试或省略原编辑数据的查询，返回首次保存的动作、编辑内容和反馈。换动作或显式更改内容返回冲突，不能覆盖原记录、再次唤醒工作流或用新请求拼装恢复指令。

## 5. 可观察验收标准

- **`AC-AGOV-01`（统一 HITL 四类中断与五种动作）**：① `clarification`、`plan_review`、`action_approval`、`checkpoint_handoff` 均通过统一 `run.interrupted` 事件与 `<InterruptCard />` 渲染；② `approve` 计费提案后 DAG 自动续跑后续步骤；③ `edit` 可改参/改计划原地续跑；④ `reject_with_feedback` 不杀死 Run 且原地重规划；⑤ `autonomous` 模式仍强制拦截 Tier 2 计费动作。
- **AC-AGOV-02**：核对失败与未处理计数，确认重复台词保留，原文仅向可读成员显示。未确认候选不进入长期记忆或正式出场统计。
- **`AC-AGOV-03`（零硬编码动态 Evals 体系）**：① 通过后台或 API 动态创建 `EvalDataset`、`EvalCase` 与带自定义阈值的 `EvalSuite`（全程零静态 JSON 文件）；② 执行 `EvalRun` 真实驱动场次/路由/工具/HITL/检索/引用与 LLM Judge 评估器，按库内阈值判定 Pass/Fail 并生成相对 `baselineRunId` 的逐条 Diff；③ 线上 Run 结束后自动写入确定性 Score，且支持一键将指定 Run 沉淀为新的 `EvalCase`。
- **`AC-AGOV-04`（管理后台可视化治理）**：① `platform_admin` 登录 `/admin/agent-governance` 可正常查看并操作「解析质量」「记忆与上下文」「动态 Evals」「HITL 与策略」四个视图；② 非管理员访问对应接口返回 `403`；③ 前端通过 `theme-policy.test.ts`、`business-storage-policy.test.ts`、ESLint、Prettier 与 Next.js 构建检查。
- **`AC-AGOV-05`（架构低耦合与全量 CI 通过）**：① Agent 7 张新表全部位于 Agent Prisma Schema，Go 业务库零新增智能体业务表；② 未接通的 `knowledge_candidate_commit` 孤岛完成清理收敛；③ 全仓库 CI（`workspace`、`frontend`、`backend` 含 Go `-race` 与 Agent 集成测试）100% 通过。

---

[PRD 导航](00-PRD导航.md) · [需求40](../requirement/40-Agent自治知识库写入质量、HITL中断恢复与动态Evals治理需求.md) · [主设计58](../design/58-Agent自治知识库写入质量、HITL统一内核与动态Evals后台治理架构设计.md) · [Plan47](../plan/47-Agent自治知识库、HITL与动态Evals后台治理实施计划.md)
