# Agent 记忆模块实施计划

> 2026-12-11 · 实施计划草案。主 PRD 为 [PRD38](../prd/38-Agent短期记忆与长期记忆.md#mem-ac)，主设计为[设计55](../design/55-Agent短期记忆与长期记忆架构设计.md)，需求来源为[需求37](../requirement/37-Agent短期记忆与长期记忆需求.md)。沿用 Plan43 的数据库、Pi、项目资料读取 与上下文基础。

## 1. 交付目标与来源 PRD

将 L0～L3 的工作、会话、个人和项目记忆装配为可独立复用的记忆模块。交付 PRD38 AC-MEM-01～08，把 Session 的记忆读取和显式更新迁到模块接口，原 Memory 管理与撤销入口继续可用。

## 2. 前置条件与依赖

准备隔离 PostgreSQL、受控摘要模型、两个成员与两个项目。核对项目授权回源、个人偏好入口和 Plan43 的存量上下文实现。使用造数夹具覆盖摘要、偏好、项目约定和授权撤回。决策与执行以设计55 的快照和写入回执作为消费接口。

现有迁移入口见 [装配](../../../agent/src/modules/context/context-assembler.service.ts)、[记忆仓储](../../../agent/src/modules/context/context-memory.repository.ts)、[记忆回归](../../../agent/tests/agent-memory.test.ts)。

<a id="module-tasks"></a>

## 3. 分阶段任务、顺序与交付物

T-MEM-01 先锁定合同。T-MEM-02、03 可并行。随后联通 T-MEM-04 和 05。

| 任务 ID | 前置与实施动作 | 交付与退出条件 | 对应验收 |
| --- | --- | --- | --- |
| T-MEM-01 · 记忆接口 | 从 Session 的记忆装配提取带组织、成员、项目与会话范围的快照接口，复用 ContextMemoryRepository 与 ContextAssembler。将读取、显式写入与回执划开，给感知/决策接入样例。 | 快照携带版本与可复核引用，循环界面无需了解底层存储，写入通过执行并关联实际结果。 | AC-MEM-07、AC-MEM-08 |
| T-MEM-02 · L0/L1 连续性 | 复用 Pi 同轮压缩与 ContextCompactor，核对工具调用配对、最近轮次留存和历史推理块剥离。以真实隔离 PostgreSQL 验证摘要指纹、Roll-up 与模型降级。 | 长会话可延续早期事实，任何压缩缺口和实际结果可追溯。 | AC-MEM-01、AC-MEM-06 |
| T-MEM-03 · L2/L3 召回与失效 | 复用仓储、本地词法排序与 Go 项目约定。先过滤主体和作用域，再应用版本、相关性、时间和冲突规则。删除或撤权后由实时权威范围剔除。 | 同项目跨会话召回正常，其他主体、项目及已删除来源的命中均为零。 | AC-MEM-02、AC-MEM-05、AC-MEM-06 |
| T-MEM-04 · 偏好写入与撤销 | 对照现有偏好 HTTP/gRPC 和面板。沿明确的持久意图执行更新，用回执发出已记住或已撤销状态。校验同键优先级、幂等与修改后的下一轮。 | 管理入口和对话入口的状态一致，可操作、可撤销。 | AC-MEM-03、AC-MEM-04 |
| T-MEM-05 · Loop 接入与切换 | 将新版快照用于新 Run 的装配。工具步回注只携带该步短期观察，核对跨 Run 的有效记忆、权限变化和审计清单。 | 同一 Run 保持上下文连续。来源变化后恢复和后续 Run 无陈旧内容，清单与快照可对照。 | AC-MEM-07、AC-MEM-08 |
| T-MEM-06 · 跨轮原件 | 共用 T-MEM-01～05 的快照和[原始输出定位](53-Agent媒体制作与原单恢复实施计划.md#media-test-matrix)，接入普通、显式方法和恢复路径 | 关闭从摘要猜选的路径前，核对结果位置、来源、授权、原决定和回退 | AC-MEM-09 |

### 切换与回退

在同一授权样本比较旧、新快照的来源、版本和排序。先启用读取再迁移受控写入。回退以原仓储及写入回执为准，继续按实时失效记录过滤，不恢复旧来源。 保留授权快照和显式偏好，重构领域路径对已选版本的读取。确认历史可回读后删除从最近一条回复推断采用和授权的逻辑。异常时停用隐式引用，允许重新点选原件。

## 4. 验证步骤、通过条件与证据记录

<a id="memory-local-acceptance"></a>

2026-12-20 在[隔离环境](43-Agent服务Pi架构重构执行计划.md#agent-local-acceptance)复跑。表中各行分别列出测试边界，创作质量、真实模型费用和跨作品效果尚无正式评审结论。

| 验证 ID | 对应验收 | 验证步骤 | 实际证据 |
| --- | --- | --- | --- |
| QA-MEM-01 | AC-MEM-01、AC-MEM-06 | 真实隔离 PG 完成九轮带工具的对话，触发滚动压缩与 Roll-up。模拟摘要失败、长工具结果与无匹配场景，核对脱敏上下文和工具配对。 | [持久化](../../../agent/tests/memory-persistence.test.ts)在 PostgreSQL 循环 30 轮，用八轮窗口验证区间摘要、滚动合并、并发去重和来源隔离。工具请求与回执配对见[上下文](../../../agent/tests/reasoning-and-context.test.ts)。 |
| QA-MEM-02 | AC-MEM-02、AC-MEM-05、AC-MEM-06 | 两项目、两账号验证同项目召回、约定冲突、删除和撤权。验证失效数据仍不出现在上下文。 | 按用户、项目和来源修订限定读取。过期版本及撤回后不能复用旧摘要。来源变更后历史隐藏见[原文复验](../../../backend/tests/agentboundary/project_evidence_test.go)。 |
| QA-MEM-03 | AC-MEM-03、AC-MEM-04 | 通过偏好面板及对话修改、撤销全局与项目同键偏好。复查下一轮结果、面板、实际记录与回执。 | [公开接口](../../../backend/tests/agentboundary/memory_preferences_test.go)及 1280、390 像素浏览器验证对话显式保存、项目覆盖、双窗口冲突与删除。旧回执撤销返回 409，新窗口刷新后保留新值。删除项目偏好后，下轮回到个人值。 |
| QA-MEM-04 | AC-MEM-07、AC-MEM-08 | 用两步受控工具循环对比前后观察，撤回一个来源后恢复任务，再开启同项目会话。核对授权证据、版本、清单与业务回执。 | [授权变更](../../../backend/tests/agentboundary/flow_access_test.go)复核已读材料与待写效果，失权后不写回。[记忆写入](../../../agent/tests/memory-persistence.test.ts)只接受有来源的明确决定，候选、假设及引文不能写成用户偏好。 |
| QA-MEM-05 | AC-MEM-09 | 在同一原始清单注入不按序完成。滚动压缩后切换领域，重启时撤权。检查模型输入、实际选中版本、卡片与付款记录。用同名候选和缺少原始顺序的旧消息做负例 | [长会话](../../../backend/tests/agentboundary/image_followup_test.go)在图片批准后插入九轮讨论并切换写作方法，检查合并摘要后重启。首项转审核，复查和报价仍绑定第二张。撤回后引用原消息不入模、不下单。[两种原清单](../../../backend/tests/agentbusiness/result_reference_test.go)和[显式消歧](../../../backend/tests/agentboundary/review_edit_test.go)按[来源判定](../design/55-Agent短期记忆与长期记忆架构设计.md#memory-source-boundary)复核。 |

## 5. 交付检查与遗留事项

记录提交、隔离环境、账号、Run 和实际结果。由 [Plan48](48-Agent执行链路解耦与任务恢复实施计划.md) 执行跨模块联验，实施状态见 [BACKLOG](../../../BACKLOG.md)。
