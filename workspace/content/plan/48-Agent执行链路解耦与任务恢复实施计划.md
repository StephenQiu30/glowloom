# Agent 执行链路解耦与任务恢复实施计划

> 2026-12-11 · 实施计划草案，待评审与容量排序。主 PRD 为 [PRD39](../prd/39-Agent意图识别与工具调用及任务编排.md#orch-ac)，主设计为 [设计56](../design/56-Agent意图识别与工具调用及任务编排架构设计.md)，需求来源为 [需求38](../requirement/38-Agent意图识别与工具调用及任务编排需求.md)。既有 Agent Runtime 与 RAG 迁移见 [Plan43](43-Agent服务Pi架构重构执行计划.md)；Go 模块边界基线见 [Plan42](42-Go模块化单体架构改造执行计划.md)。本计划承接四个运行模块、主子 Agent 协作、业务能力与持久恢复的集成。

## 1. 交付目标与来源 PRD

按目标服务调用顺序交付 Agent 执行链路：

**前端请求 → Go Agent 准入与授权 → AgentRuntime gRPC → 主 Agent（感知、记忆、决策）→ 执行模块（按需委派、长 DAG 用 Temporal）→ Business/Canvas MCP 能力调用 → Go Agent 组合根 → Go 领域 owner → Run Event / Go SSE → 前端状态与结果。**

目标是让领域业务事实只由对应 Go owner 维护，让 Agent 内核通过版本化能力合同组合跨域任务；Worker 重启或响应未知时，复用原 operation 回执恢复同一 DAG，不重复副作用或扣费。

主 PRD39 的交付范围：

- **AC-ORCH-01～08**：意图路由、工具集裁剪和监督、DAG、HITL、局部恢复、Critic 与进度审计。先盘点并验证现有实现，已满足的项保留证据，不重复重写。
- **AC-ORCH-09**：新领域能力通过 owner descriptor/provider 注册；授权和失败由 owner 判定，不需要在 Agent 通用执行内核增加领域分支。
- **AC-ORCH-10**：Worker 在步骤边界及写入结果未知时重启，系统按同一个 Run 恢复；已成功操作和扣费最多生效一次，用户能看到完成项、待核实项和剩余步骤。
- **AC-ORCH-11**：四个模块有独立合同，多个 AI 入口对同一目标沿用一致的权限、证据和完成条件。
- **AC-ORCH-12**：按需委派工具调用 Agent 或领域专家，并将步骤结果、证据与回执返回主 Agent。

范围边界：

- Go 继续使用模块化单体；不以拆微服务解决代码边界问题。
- Go 是用户/项目授权、业务规则、数据、事务、幂等、计价与账务的权威方。
- MCP 继续承接 Agent 可调用的业务能力，gRPC 继续承接 Runtime 控制及既有 Gateway/账务合同，SSE 继续承接用户可见进度。
- 不新增业务数据库表或列；长 DAG 的持久步骤推进由 Temporal History 承接，Run Event 和 context manifest 继续承担回读与审计视图。
- 真实供应商调用、生产流量切换、生产数据迁移和任何真实扣费不属于本文档整理授权。

模块计划承接实现和独立验收。Plan48 承接现状基线、共享合同、跨模块串接、同一 Run 的端到端验证与渐进切换。同一项工作以模块计划为实现记录。

| 模块 | 主 PRD | 模块实施计划 |
| --- | --- | --- |
| 感知 | [PRD42](../prd/39-Agent意图识别与工具调用及任务编排.md#prd-42) | [Plan49](#plan-49) |
| 决策 | [PRD43](../prd/39-Agent意图识别与工具调用及任务编排.md#prd-43) | [Plan50](#plan-50) |
| 记忆 | [PRD38](../prd/38-Agent短期记忆与长期记忆.md) | [Plan51](../plan/51-Agent记忆模块实施计划.md) |
| 执行 | [PRD44](../prd/39-Agent意图识别与工具调用及任务编排.md#prd-44) | [Plan52](#plan-52) |

<a id="agent-implementation-gaps"></a>

### 1.1 当前源码与目标设计的差距

基线为 2026-12-11 本地源码，HEAD a98d97af1。以下为静态调用链与合同检查。上线状态和专项验收结果继续以真实运行证据为准。

| 能力 | 已有实现与证据 | 与设计的差距 | 实施归属 |
| --- | --- | --- | --- |
| 统一入口与主角色 | [会话提交](../../../frontend/src/components/conversations/use-conversation.ts#L1208)共用 Go Run 接口，[普通路径装配 Producer](../../../agent/src/modules/session/session.service.ts#L2565)。[画布静态图](../../../agent/src/modules/session/session.service.ts#L2875)逐节点创建 stage-only Producer，[整集分镜](../../../agent/src/modules/session/session.service.ts#L2836)按场次回调生成。 | 共用接口与运行宿主已经存在。静态图、整集分镜与动态计划仍需统一进入通用主 Agent，并将专业步骤改成可追溯子任务。 | Plan50 T-DEC-04，Plan48 T-ORCH-11 |
| 专家委派与工具调用 Agent | [Pi delegate](../../../agent/src/modules/pi/pi-producer.service.ts#L743)确实用专家角色运行 Pi，并传播取消。Skill 声明可生成专家，[未绑定领域的常规首跑](../../../agent/src/modules/session/session.service.ts#L2565)装配空专家集合。 | 角色跟选中领域走。缺少面向主 Agent 的统一子角色/能力目录、专门工具调用角色和结构化委派结果。DAG 的 role 目前在[步骤提示词](../../../agent/src/modules/session/session.service.ts#L2699)中传给相同 Producer。 | Plan52 T-EXEC-02、04 |
| 四模块与两层循环 | [Session 生成入口](../../../agent/src/modules/session/session.service.ts#L2167)内协调分类、RAG、记忆、工具集和计划，[Pi runLoop](../../../agent/src/modules/pi/pi-producer.service.ts#L418)已处理内层推理和工具。 | 感知/记忆装配和决策仍由会话编排耦合驱动，缺少通用主 Agent 对直答、委派、等待和终态的统一合同。Pi 计数生于[每次 generate](../../../agent/src/modules/pi/pi-producer.service.ts#L310)，各 DAG 步有独立数字门限，尚未统一为贯穿整个 Run 的推理与工具步预算。 | Plan49、Plan50、Plan51 |
| 步骤工具与完成语义 | [工具裁剪](../../../agent/src/modules/tool-calling/tool-orchestrator.service.ts#L199)处理显式列表和领域候选。[调度器](../../../agent/src/modules/orchestration/task-orchestrator.service.ts#L26)按步骤种类决定并发，未等待审批时以执行返回的文本推进完成。 | 显式列表无可用交集时仍能回落到领域候选，缺少严格的步骤允许集合。并发应以能力 effect 和资源依赖判定。业务写入应以 owner 回执判定完成。 | Plan52 T-EXEC-01、04 |
| 业务扩展隔离 | [意图和角色枚举](../../../agent/src/modules/orchestration/orchestration.types.ts#L5)、[工具名规则](../../../agent/src/modules/tool-calling/tool-orchestrator.service.ts#L32)与 [Go 组合层](../../../backend/internal/app/agent/wiring.go#L105)已有路由和集成。 | 通用路径仍认识业务名和工具前缀，Go Agent 组合层仍直接拼装部分存储和查询。迁为领域注册声明、能力 ID/版本及 owner 窄接口。 | Plan48 T-ORCH-02、03，Plan52 T-EXEC-01 |
| DAG 恢复与回读 | [现有 Worker](../../../agent/src/modules/orchestration/temporal/temporal-worker.runtime.ts#L95)接入创作审批，画布及动态排程均有实现。动态计划由 [Session](../../../agent/src/modules/session/session.service.ts#L2645)直接调用进程内调度。已有步骤事件、计划卡片和终态摘要。 | [stageDagWorkflow](../../../agent/src/modules/orchestration/temporal/workflows/stage-dag.workflow.ts#L29)已定义，当前动态 DAG 路径未启动它，步骤状态和输出仍在[进程内](../../../agent/src/modules/orchestration/task-orchestrator.service.ts#L54)。需要以同一 Run 持久状态、实时授权和原回执驱动续跑与刷新回读。 | Plan52 T-EXEC-03，Plan48 T-ORCH-06、07 |

## 2. 前置条件与依赖

| 前置项 | 准备和判定方式 | 阻塞处理 |
| --- | --- | --- |
| 计划与领域边界协调 | 对照 [Plan42](42-Go模块化单体架构改造执行计划.md) 核实每个领域 owner 已公开的应用接口、依赖规则和现有 Agent 集成边界。重复能力直接复用，不另建一套 domain port。 | 若领域仍没有稳定 owner 接口，先由对应领域设计补全接口和所有权，再迁移调用点。 |
| Agent Runtime 合同与 Temporal 环境 | 对照 [Plan43](43-Agent服务Pi架构重构执行计划.md) 核实 gRPC 消息版本、现有 Run 生命周期、Temporal namespace/task queue、worker 注册、History 保留与取消语义。 | 不假定 stageDagWorkflow 已在生产执行；先用隔离环境证实从 StartRun 到 Workflow 的完整路径。 |
| 领域幂等与回执合同 | 每个写/计费能力明确稳定 operation identity、原结果读取、未知结果对账、并发重复提交和撤权语义。 | 缺少 owner 回执或幂等保障的写能力不得接入可自动恢复的 Activity；暂时保持现有人工核查/不可自动重试边界。 |
| 合同与生成代码 | 明确 runtime.proto/MCP descriptor 的兼容窗口、生成文件更新方式及老客户端双读策略。 | 先锁定版本迁移与兼容清单，禁止一次性删除旧 JSON 输入字段。 |
| 隔离验证环境 | 提供隔离 PostgreSQL、Temporal、Go/Agent worker、SSE 前端测试夹具及受控的 Canvas/Script 域 adapter。 | 若环境不具备重启与网络断响应故障注入能力，AC-ORCH-10 保持阻塞，不用单元模拟替代恢复验收。 |
| 状态与容量 | 本计划没有负责人、估算或承诺日期；实施优先级与状态由 BACKLOG 维护。 | 评审通过并安排容量后再开始 T-ORCH-02 之后的实现工作。 |

## 3. 分阶段任务、顺序与交付物

先完成 T-ORCH-01、02、04 的共用合同。模块按各计划可并行实现，决策与执行先用受控接口验证。T-ORCH-05 冻结兼容版本后，由 T-ORCH-09 联通直答和只读，按 T-ORCH-11 核对通用主 Agent 与子 Agent。随后联验 T-ORCH-10 的委派和非计费写、T-ORCH-06 的长任务恢复、T-ORCH-07 的进度回读，最后执行 T-ORCH-08。

<a id="orchestration-tasks"></a>

| 任务 ID | 前置与实施动作 | 交付物与退出条件 | 对应 PRD 验收 |
| --- | --- | --- | --- |
| T-ORCH-01 · 现状基线 | 盘点需求38/设计56/PRD39和源码；为 AC-ORCH-01～08逐项记录已实现、部分实现、未接线或未验证；绘制 Go HTTP → gRPC → Session → MCP/gRPC → Go owner → SSE 的实际调用图，并标记纯组合根依赖与业务规则泄漏。与 Plan42/43/44 去重。 | 当前代码事实、模块依赖表、待迁移 capability 清单和验收差距表；不把历史计划中的设计目标误记为当前实现。 | AC-ORCH-01～13 的基线证据 |
| T-ORCH-02 · 合同与依赖门禁 | 先确定能力 descriptor、版本化输入输出、effect、授权上下文、结构化错误、operation identity 和结果引用；增加 Agent/Go 依赖方向检查。runtime.proto 与 MCP 先做兼容增量，不改变现有调用者的语义。 | 旧调用仍可工作；新增合同拒绝未知版本/字段；静态检查能拦截 Agent 内核导入具体领域包、业务域反向依赖 Agent 或越层访问存储。 | AC-ORCH-09 |
| T-ORCH-03 · 领域能力接入联验 | 按 [Plan52 T-EXEC-01](#plan-52) 获取首个 owner 读写能力与权限证据。 | 核对能力注册、回执和兼容接口，再将第二领域接到相同合同。 | AC-ORCH-03、04、09 |
| T-ORCH-04 · 四模块合同 | 在现有 NestJS Agent 宿主内定义感知、决策、记忆、执行各自的接口、状态归属与调用方向。Session 保留生命周期和事件。识别可直接复用的 IntentRouter、记忆仓储、工具策略、MCP、Pi 和调度实现。 | 合同测试可分别替换各模块。新增领域通过能力注册，现有入口继续可用。 | AC-ORCH-01～07、AC-ORCH-09、AC-ORCH-11 |
| T-ORCH-05 · 能力版本与上下文类型化 | 将 StartRun、能力调用、owner snapshot 和错误响应逐步从开放 map/无版本 JSON 迁到类型化、版本化 DTO；能力快照在 Run 启动时冻结。过渡层仅负责旧合同转换，不承载新的领域判断。 | 双版本读写兼容条件清晰；旧 Run 可读旧合同，新 Run 使用明确版本；未授权能力不会因 Agent manifest 中的角色/Skill 值被放行。 | AC-ORCH-08、AC-ORCH-09 |
| T-ORCH-09 · 四模块接入与 Loop 联验 | 汇总 [Plan49](#plan-49)、[Plan50](#plan-50)、[Plan51](../plan/51-Agent记忆模块实施计划.md)、[Plan52](#plan-52) 的接口与验收证据。 | 用两个入口验证感知与记忆快照进入决策，检查 Pi ReAct 工具观察回注与预算，最后核对执行结果及停止原因。 | AC-ORCH-11 |
| T-ORCH-11 · 唯一通用主角色联验 | 先用三入口的获准取证对照同一主 Agent。依次接显式 Skill、画布节点、短剧场次和动态 DAG 的子任务，落实 [Plan50 T-DEC-04](#plan-50) 与 [Plan52 T-EXEC-04](#plan-52)。 | Run 直属主角色及其子任务的父 Run、步骤、角色、结果可核对。注册第二专家无需修改核心。旧入口的选区、进度、真实产物和回执语义通过回归。 | AC-ORCH-13 |
| T-ORCH-10 · 工具调用 Agent 联验 | 按 [Plan52 T-EXEC-02](#plan-52) 的委派合同串接跨集取证与画布写入。 | 同一 Run 中记录子任务、权限、取消、证据和 owner 回执，并对照主 Agent 汇总。 | AC-ORCH-09、12 |
| T-ORCH-06 · 持久恢复联验 | 按 [Plan52 T-EXEC-03](#plan-52) 运行 planned_dag 的实际 Runtime 到 Temporal 路径。 | 将相同 Run 的步骤、审批、账务和 owner 回执交叉核对。 | AC-ORCH-05、06、10 |
| T-ORCH-07 · Run 状态回读 | 让 plan/step 状态和精炼结果引用进入既有 Run Event/context manifest 读模型；前端断线/刷新后按 run_id 回读正在运行、等待审批、待核实、部分完成或终态。恢复事件要与 Temporal/owner receipt 一致，避免仅重放临时 SSE 帧。 | 断线重连与页面刷新不丢同一 Run 状态；敏感业务正文仍按 Go 实时授权读取；临时事件序号不冒充持久状态。 | AC-ORCH-08、AC-ORCH-10 |
| T-ORCH-08 · 跨层验收与渐进切换 | 对单一能力域先做影子/隔离对照，再按 capability 逐项切换；逐条运行 AC-ORCH-01～13，包含只读越权、旧合同兼容、写结果未知、Worker 重启、HITL、撤权和部分失败。只有该能力的回执/计费/状态一致后，才扩大适用范围。 | AC 全部达到后记录提交、环境、样例、实际结果和限制；发现双写、越权、重复扣费或状态虚报立即停止新路径并按原 owner receipt 对账。生产发布和真实付费仍单独授权。 | AC-ORCH-01～13 |

同进程角色、能力合同和 Run 回读稳定后，接入 [Plan52 T-EXEC-05](#plan-52) 的只读远端子 Agent。在隔离环境通过 AC-EXEC-05 后再评估远端写入。

### 切换与回退顺序

1. 以能力 ID 为边界逐个启用新 adapter，不全局切换所有 MCP 工具。
2. 读能力先核对新旧输出及授权范围；随后迁移低风险非计费写能力；计费能力最后接入并沿用既有 Go 审批和账务流程。
3. 一旦出现权限扩大、已完成步骤重复生效、重复扣费或界面显示状态与 owner receipt 不一致，关闭新 capability 版本的准入。
4. 对每个在途 Run 查询其冻结的合同版本、Temporal History、operation receipt、审批结果和账务回执；已受理操作由原 owner 对账/续接，不创建替代操作。
5. 恢复准入前，对触发问题的故障样本重放并验证新旧状态、写入结果和计费记录一致。

<a id="orchestration-verification"></a>

## 4. 验证步骤、通过条件与证据记录

| 任务或验证 ID | 对应验收 | 验证方法与通过条件 | 实际结果、证据与边界 |
| --- | --- | --- | --- |
| QA-ORCH-01 · 依赖方向 | AC-ORCH-09 | Go module/static dependency checks 与 Agent module boundary checks；Agent 通用内核不导入具体 Go 业务模块或领域包，业务域不依赖 Agent；组合根仅依赖 owner 公布的接口。 | 未运行。本轮只整理需求、设计与计划；实施阶段记录命令、提交与检查输出。 |
| QA-ORCH-02 · 合同兼容 | AC-ORCH-08、AC-ORCH-09 | 生成 gRPC/MCP DTO；旧版本 StartRun 和新版本 descriptor 并行运行；未知版本被结构化拒绝，过渡字段可按计划移除前须确认所有调用方。 | 未运行。 |
| QA-ORCH-03 · 域接入 | AC-ORCH-03、AC-ORCH-09 | 用一个独立 fixture domain 注册读/写能力；覆盖有权、只读、撤权、未知参数和版本不兼容；能力进入 Agent 内核不需要领域专属分支。 | 未运行。 |
| QA-ORCH-04 · Temporal 恢复 | AC-ORCH-05、AC-ORCH-06、AC-ORCH-10 | 隔离 PostgreSQL/Temporal 环境中，分别在步骤开始前、owner 副作用成功后但响应丢失、步骤回执持久后杀停 Worker；重启后按原 Run 恢复。 | 未运行；单元模拟不足以证明 History 重放与真实 owner 幂等。 |
| QA-ORCH-05 · 幂等与账务 | AC-ORCH-04、AC-ORCH-10 | 同一 operation identity 并发提交与重放；核对唯一业务结果、原回执和唯一账务记录；未知状态先对账而非创建新 operation。 | 未运行；不得触发真实付费，使用隔离账本/受控夹具。 |
| QA-ORCH-06 · UI/SSE 状态回放 | AC-ORCH-08、AC-ORCH-10 | 执行中断线、刷新、重新订阅；前端按 run_id 恢复同一计划、步骤状态、等待审批和部分结果，且每项与持久 Run/Temporal/owner 结果一致。 | 未运行。 |
| QA-ORCH-07 · 原功能回归 | AC-ORCH-01～08 | 对规则/LLM 降级、权限收窄、Skill、只读重试、写入禁止盲重、Critic、计划卡片和模型/账务路径执行针对性回归。 | 未运行。 |
| QA-ORCH-08 · 业务接受 | AC-ORCH-01～13 | 用获准的项目与创作样例完成复合查询→写入→恢复任务；确认结果可编辑、证据可追溯、审批仍生效、失败边界明确。 | 未运行；正式业务与真实供应商验收需各自授权。 |
| QA-ORCH-09 · 模块合同与多入口 | AC-ORCH-11 | 分别用缺参、不可见项目记忆、授权证据和业务回执验证四个模块。至少两个入口以同一目标对照授权、结果与澄清。 | 未运行。 |
| QA-ORCH-10 · 受限委派 | AC-ORCH-12 | 对比已知工具直接调用和需要选择工具的子任务。注入参数校验失败、预算耗尽、撤权、取消及计费待批。核对子任务无递归调用、调用量受限、完成结果有回执并回到同一 Run。 | 未运行。 |
| QA-ORCH-11 · 主子智能体 | AC-ORCH-13 | 用受控模型从三个入口以及静态图、短剧阶段和动态 DAG 发起任务。核对实际运行角色、父 Run、步骤、预算用量、授权范围以及最终交付。换入第二个专家并检查通用模块依赖。 | 未运行。本轮完成源码与设计对照。 |

**2026-12-11 首批本地实现证据**。Agent Runtime 将画布节点、短剧专业步骤与动态 DAG 步接到真实 Pi 子角色，并将角色与步骤关联回原 Run。感知取证与记忆读快照已从会话主体中提取。当前 Pi 循环共享轮次和工具额度，显式步骤权限保持交集，写入按回执确认。Agent 类型检查通过，Jest 173 项通过、36 项跳过。A2A 双进程、Temporal Worker 重启、三入口产品联验以及真实供应商验收仍按本计划分别执行。

## 5. 交付检查与遗留事项

- 现有 Requirement、Design、PRD 与 Plan 已补齐四模块和委派的追溯关系；接口、执行路径与验收尚未实现或验证。
- 实施状态、优先级、估算、负责人和阻塞归 BACKLOG；本计划不填入未确认的排期或承诺。
- 先评审 T-ORCH-01 的差距清单和 T-ORCH-02 的 capability contract，再按边界/写入风险拆分可合并工作；T-ORCH-03/04 可在合同冻结后并行。T-ORCH-06 依赖首条委派路径通过及 owner operation receipt。模块内失败在对应模块计划记录，跨模块问题在 Plan48 记录。
- 如果 Temporal History 无法在当前保留周期内满足单 Run 恢复，或 Activity payload 必须保存大体量数据，应先更新需求/设计再决定存储扩展；不在执行阶段自行绕开零 DDL 约束。
- 检查导航、引用、模板必备章节及实际证据。发布、切生产或真实计费需要独立验收与授权。

[Plan 导航](00-Plan导航.md) · [主 PRD39](../prd/39-Agent意图识别与工具调用及任务编排.md) · [设计56](../design/56-Agent意图识别与工具调用及任务编排架构设计.md) · [需求38](../requirement/38-Agent意图识别与工具调用及任务编排需求.md)

## 6. 模块任务与验收

感知、决策、执行共用本计划的切换顺序。先核对当前实现，复用已满足条件的能力并取得当前版本证据。各模块记录版本、环境、样例、Run、结果和限制，再按第 4 节联验。记忆有独立的存储与迁移边界，见 [Plan51](51-Agent记忆模块实施计划.md)。

<a id="plan-49"></a>

### Plan49 · 感知

> 2026-12-11 · 实施计划草案。主 PRD 为 [PRD42](../prd/39-Agent意图识别与工具调用及任务编排.md#prd-42)，主设计为[设计56](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#agent-module-design)。

交付可独立验收的 Agent 感知模块，落实 AC-PER-01～03。让创作者在首页 Agent 模式、画布 Agent 和短剧工作室提交同一目标时，系统能识别其当前选区、附件与项目事实，并在证据或目标不足时给出准确反馈。

复用 Go 准入提供的资源范围、项目版本与回源 ACL。隔离样本包括两个项目、两个成员、有效与撤回的资料、已删除画布节点和不完整附件。用相同目标通过两个现有产品入口采样。

现有迁移入口见 [SessionService](../../../agent/src/modules/session/session.service.ts)、[Agentic RAG](../../../agent/src/modules/rag/agentic-rag-orchestrator.service.ts)、[引用核验](../../../agent/src/modules/rag/citation-verifier.service.ts)。

| 任务 ID | 前置与实施动作 | 交付与退出条件 | 对应验收 |
| --- | --- | --- | --- |
| T-PER-01 · 统一输入与目标引用 | 在 SessionService 的 Run 装配处提取输入投影，校验身份、选区、附件引用和版本，输出观察结果或缺项，由两个入口对照同一夹具。 | 可独立调用的感知接口及入口适配。目标引用、输入降级和缺项均有结构化结果。 | AC-PER-01 |
| T-PER-02 · 当前项目的授权证据 | 组合 RAG 的候选召回、Go 权限回源与 CitationVerifier。观察仅携带已核验的来源标识、版本、引用以及不可用原因，保持数据与指令分离。 | 可复用的授权证据适配与输入标记。证据重新进入模型前复核当前授权。 | AC-PER-02 |
| T-PER-03 · 缺项与故障反馈 | 将解析、证据为空、超时、冲突与权限阻断收口为感知结果类别，映射到澄清和部分结果，复用现有获准降级路径。 | 不会把超时当作事实为空的结构化状态，日志按 Run 关联。 | AC-PER-03 |

#### 切换与回退

先对比两入口的旧输入投影与新观察结果，再切只读取证。链路可以回退到原输入装配。任一版本出现证据泄露时，该来源停止进入模型上下文。

| 验证 ID | 对应验收 | 验证步骤 | 实际证据 |
| --- | --- | --- | --- |
| QA-PER-01 | AC-PER-01 | 隔离 Go 与 Agent 从两个入口发起四类请求，核对传给决策的目标和实际写入数。 | 未运行 |
| QA-PER-02 | AC-PER-02 | 隔离真实 Go ACL，受控检索返回混合候选。比较获准、撤权和跨项目的上下文证据与用户输出。 | 未运行 |
| QA-PER-03 | AC-PER-03 | 故障注入比较日志、模型输入、引用 UI 与用户反馈，核对无未授权降级。 | 未运行 |

<a id="plan-50"></a>

### Plan50 · 决策

> 2026-12-11 · 实施计划草案。主 PRD 为 [PRD43](../prd/39-Agent意图识别与工具调用及任务编排.md#prd-43)，主设计为[设计56](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#agent-loop)。

交付可独立验收的 Agent 决策模块，落实 AC-DEC-01～04。让创作者在同一入口获得与目标匹配的答复、澄清或复合任务交付。任务推进可以使用已获得的结果修正下一步，并在达到条件时结束。

与感知、记忆、执行先对齐观察、快照、决策与回执结构。使用受控 Pi 模型、假执行接口、可预置时钟和预算，联合验收依赖 Plan49、51 和 52 的相关分支。

现有迁移入口见 [IntentRouter](../../../agent/src/modules/orchestration/intent-router.service.ts)、[TaskPlanner](../../../agent/src/modules/orchestration/task-planner.service.ts)、[Pi Producer](../../../agent/src/modules/pi/pi-producer.service.ts)、[Pi 回归](../../../agent/tests/pi-runtime.test.ts)。

| 任务 ID | 前置与实施动作 | 交付与退出条件 | 对应验收 |
| --- | --- | --- | --- |
| T-DEC-01 · 意图、Skill 与模式分流 | 将 IntentRouter 的输出收口为可判定的直答、澄清、执行、委派、计划、停止分支。接入观察与记忆快照，保留显式 Skill 优先。 | 意图和模式合同，已有入口和规则降级的对照样例。 | AC-DEC-01 |
| T-DEC-02 · Agent Loop 与 ReAct 反馈 | 让主 Agent 驱动 Run 分支与汇总，Pi runLoop 驱动内层决策。使用一次共享 Run 预算消费，按调用 ID 反馈。接通取消、无进展和终止原因。 | 外层状态与 Pi 钩子映射，无重复调度的两步链，预算、退出与错误合同。 | AC-DEC-02 |
| T-DEC-03 · 计划选择、局部重规划与汇总 | 从 TaskPlanner 产出计划与能力标签，校验依赖和预算，交给执行模块调度。用原计划回执与剩余目标局部重规划，复用 Critic 核对交付。 | 计划与执行分界，已完成步骤固定，非法计划有安全退出路径。 | AC-DEC-03 |
| T-DEC-04 · 通用主 Agent 装配 | 从 SessionService 的普通、显式图及整集分镜入口收口到一个主 Agent 用例。当前 Producer 保留为通用身份。显式 Skill、短剧阶段和画布节点转成目标、范围与子任务合同。 | 入口装配与领域提示分离。三入口共享主用例，流程与领域配置不能替换主角色。 | AC-DEC-04 |

#### 切换与回退

先验证直答和澄清，再启用只读 ReAct，再连接复合计划。按新 Run 切换路径，旧 Run 使用原模式和计划版本。

| 验证 ID | 对应验收 | 验证步骤 | 实际证据 |
| --- | --- | --- | --- |
| QA-DEC-01 | AC-DEC-01 | 使用受控分类响应和故障模拟，核对分流、Skill、SSE 与执行接口调用次数。 | 未运行 |
| QA-DEC-02 | AC-DEC-02 | 用 Pi fixture 验证提案、观察回注与再选择，注入截断参数、重复失败、预算耗尽和用户中止。 | 未运行 |
| QA-DEC-03 | AC-DEC-03 | 受控模型输出有效、成环、越权、超预算计划。核对节点派发、重规划次数和最终输出。 | 未运行 |
| QA-DEC-04 | AC-DEC-04 | 用相同受控目标跑三个入口，核对实际主角色、显式选择、计划快照和最终交付。验证第二领域通过注册接入。 | 未运行 |

<a id="plan-52"></a>

### Plan52 · 执行与工具委派

> 2026-12-11 · 实施计划草案。主 PRD 为 [PRD44](../prd/39-Agent意图识别与工具调用及任务编排.md#prd-44)，主设计为[设计56](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#agent-delegation-design)。

交付可独立验收的 Agent 执行模块，落实 AC-EXEC-01～05。让 Agent 工具调用、专家任务与长任务按授权行动，创作者能核对结果、审批、失败以及恢复状态。重试或重启后已完成写入和扣费只生效一次。

实施前按[项目 Agent 协作与协议规范](../../PROJECT.md#agent-protocol-standards)记录规范版本、SDK、传输绑定与项目扩展。验证时在 QA-EXEC-01 和 QA-EXEC-05 分别记录双端握手与能力协商、协议错误和业务错误、与规范匹配的授权和结果。

消费 Plan50 的模式、行动、计划输出，同时以稳定能力合同与领域 owner 开发隔离测试。长 DAG 依赖已具备原操作查询和幂等写的 owner、隔离 Temporal 和 Go 回执接口。

现有迁移入口见 [工具监督](../../../agent/src/modules/tool-calling/tool-orchestrator.service.ts)、[Go 组合入口](../../../backend/internal/app/agent/wiring.go)、[DAG Workflow 定义](../../../agent/src/modules/orchestration/temporal/workflows/stage-dag.workflow.ts)、[DAG 回归](../../../agent/tests/orchestration-engine.test.ts)。

| 任务 ID | 前置与实施动作 | 交付与退出条件 | 对应验收 |
| --- | --- | --- | --- |
| T-EXEC-01 · 统一受权执行 | 将 Pi 钩子、ToolPolicy、ToolOrchestrator 和 MCP 调用接入同一执行入口。Go 组合根逐域绑定 owner 查询和命令端口，执行时复核实时 ACL。 | 有效果分类、版本、超时、重试和 operation identity 的调用接口，支持旧 MCP 名称兼容。 | AC-EXEC-01 |
| T-EXEC-02 · 工具调用 Agent 与领域专家 | 复用 Pi delegate 角色装配，增加工具调用角色和委派请求、结果合同。限定单层委派、父预算、有效工具集合和取消传播。统一回传依据、缺口与回执。 | 工具调用与专家委派共用监督路径，按 Run 与步骤有可核对的结果记录。 | AC-EXEC-02 |
| T-EXEC-03 · 持久执行、回执和恢复 | 让实际 planned_dag 主路径启动 stageDagWorkflow，将 I/O 移至 Activity。按现有 HITL 合同等待，按 operation identity 对账，投影持久状态与回执到现有 Run 读模型。 | Runtime 到 Temporal 的真实接线，持久步骤与回读路径，通过版本保留旧 Run 的恢复能力。 | AC-EXEC-03 |
| T-EXEC-04 · 真实子角色与步骤执行 | 用角色 ID 和能力版本驱动子 Agent 调度，替换按节点生成 stage-only Producer、按提示词模拟 DAG 专家两条路径。显式允许集合交集为空时返回能力缺失。由已核实的 effect、资源依赖与实际回执决定并发和完成。 | 步骤具有结构化派发和返回合同。专业步骤只作为子任务，确定命令使用执行模块，写入/等待/待核实按回执区分。 | AC-EXEC-04 |
| T-EXEC-05 · A2A 跨服务委派 | 在统一委派接口增加 A2A HTTP+JSON v1.0 适配。配置 Agent Card、能力与授权。先实现两个独立进程的 SendMessage、GetTask、CancelTask。落定委派键与远端任务映射的持久化方案后，接入原 Run 回读和恢复。详见 [设计56 §4.13](../design/56-Agent意图识别与工具调用及任务编排架构设计.md#agent-to-agent)。 | 隔离的远端只读审稿服务可运行。一次中断、重复提交或 Worker 重启仍关联同一任务，有可复查的证据、状态与取消结果。 | AC-EXEC-05 |

#### 切换与回退

按 capability 先切只读再切一个非计费写。失败关闭新 Run 准入并核对在途回执。审批中、待核实和已受理步骤保留原操作身份，核对一致后再恢复准入。

| 验证 ID | 对应验收 | 验证步骤 | 实际证据 |
| --- | --- | --- | --- |
| QA-EXEC-01 | AC-EXEC-01 | 在 Go owner 隔离环境验证旧合同、只读重试、版本拒绝、撤权、写结果未知和原回执查询。 | 未运行 |
| QA-EXEC-02 | AC-EXEC-02 | 用现有 Pi fixture 加夹具工具覆盖参数修复、权限变化、预算耗尽和取消，并核对业务调用数。 | 未运行 |
| QA-EXEC-03 | AC-EXEC-03 | 隔离 Temporal、PostgreSQL、Go 和 SSE，以三个故障点重复运行，核对 History、原回执、隔离账本和页面。 | 未运行 |
| QA-EXEC-04 | AC-EXEC-04 | 在隔离场景核对步骤与实际 Pi 角色、允许能力交集、受限并发、等待状态、取消及写入回执。 | 未运行 |
| QA-EXEC-05 | AC-EXEC-05 | 运行两个独立服务，记录协议版本、父 Run、委派 ID、远端 taskId 和 Artifact 引用。覆盖重复提交、回包丢失后重启、撤权、取消及能力版本不匹配，核对原 Run 与远端任务记录。 | 未运行 |
