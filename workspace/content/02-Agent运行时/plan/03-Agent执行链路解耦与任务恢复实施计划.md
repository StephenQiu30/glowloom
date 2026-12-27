# Agent 执行链路解耦与任务恢复实施计划

> 2026-12-11 · 实施计划草案，待评审与容量排序。主 PRD 为 [PRD39](../prd/04-Agent意图识别与工具调用及任务编排.md#orch-ac)，主设计为 [设计56](../design/05-Agent意图识别与工具调用及任务编排架构设计.md)，需求来源为 [需求38](../requirement/05-Agent意图识别与工具调用及任务编排需求.md)。既有 Agent Runtime 与项目检索退役见 [Plan43](01-Agent服务Pi架构重构执行计划.md)；Go 模块边界基线见 [Plan42](../../04-Go核心服务/plan/01-Go模块化单体架构改造执行计划.md)。本计划承接四个运行模块、主子 Agent 协作、业务能力与持久恢复的集成。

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
- **AC-ORCH-13～15**　[主角色、动作限制与停止](../prd/04-Agent意图识别与工具调用及任务编排.md#action-acceptance)。既有角色联验补齐三入口、显式方法和工作流对照。

范围边界：

- Backend 在本服务内按领域组合。独立 Go Canvas 负责文档及操作回执。各服务只提交本域数据，跨域读取经授权接口。
- Go 是用户/项目授权、业务规则、数据、事务、幂等、计价与账务的权威方。
- MCP 继续承接 Agent 可调用的业务能力，gRPC 继续承接 Runtime 控制及既有 Gateway/账务合同，SSE 继续承接用户可见进度。
- 不新增业务数据库表或列；长 DAG 的持久步骤推进由 Temporal History 承接，Run Event 和 context manifest 继续承担回读与审计视图。
- 真实供应商调用、生产流量切换、生产数据迁移和任何真实扣费不属于本文档整理授权。

模块计划承接实现和独立验收。Plan48 承接现状基线、共享合同、跨模块串接、同一 Run 的端到端验证与渐进切换。同一项工作以模块计划为实现记录。

| 模块 | 主 PRD | 模块实施计划 |
| --- | --- | --- |
| 感知 | [PRD42](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-42) | [Plan49](#plan-49) |
| 决策 | [PRD43](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-43) | [Plan50](#plan-50) |
| 记忆 | [PRD38](../prd/03-Agent短期记忆与长期记忆.md) | [Plan51](06-Agent记忆模块实施计划.md) |
| 执行 | [PRD44](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-44) | [Plan52](#plan-52) |

<a id="agent-implementation-gaps"></a>

### 1.1 当前源码与目标设计的差距

本节保留前次源码审查的起点。后续实测按[执行顺序](01-Agent服务Pi架构重构执行计划.md#agent-local-acceptance)复跑，各项结果记在第 6 节的 QA 行。

2026-12-12 实施前基线 `3fd173a77`。首批修复后的结果见[验收记录](#orchestration-verification)。依据 [PRD19](../prd/02-完整创作Agent与Skill多Agent.md) 与 [PRD39](../prd/04-Agent意图识别与工具调用及任务编排.md)。下表优先级为本轮风险判断。源码证据说明可达分支，隔离实验验证特定行为，产品接受仍需原会话、业务回执和交付物相互印证。

**当前调用链**

[对话](../../../../frontend/src/components/conversations/use-conversation.ts) → [Go 准入与控制](../../../../backend/internal/agent/adapter/http/public.go) → AgentRuntime gRPC → [Session](../../../../agent/src/modules/session/session.service.ts#L1331) → 意图、现场、记忆与工具装配 → [Pi](../../../../agent/src/modules/pi/pi-producer.service.ts#L866) 直答或委派、按配置启用 Temporal 的 DAG、画布节点或分镜场次 → MCP / Go 业务 owner → Run 事件与 Go SSE → 原对话。审批和项目证据索引各有 Temporal 入口。一个 Run 能调用多个 Pi 角色，独立远端 Agent、跨进程可恢复分支和本地角色调用需分别验收。

**优先处理的故障与缺口**

| 优先级与验收 | 当前行为与依据 | 用户影响与判定通过的条件 |
| --- | --- | --- |
| P0 · 持久恢复 · ORCH-05/10，EXEC-03 | [会话调度](../../../../agent/src/modules/session/session-plan.service.ts)通过 Temporal 放行，[检查点](../../../../agent/src/modules/session/plan-checkpoint.repository.ts)记录原步骤、操作与输出。普通执行中断只对账，不自动重跑。 | 跨步骤接管已联验。在途模型与业务写入需分别核对终态及费用。 |
| P0 · 交付状态 · AH-34/42/46 | [调度器](../../../../agent/src/modules/orchestration/task-orchestrator.service.ts#L284)区分 failed、partial 与 completed。[会话汇总](../../../../agent/src/modules/session/session.service.ts#L2774)单独处理等待审批，其余结果经 Critic 转成文本，可进入 [run.completed](../../../../agent/src/modules/session/session.service.ts#L3182)。Go 另有[作品目标](../../../../backend/internal/agent/domain/goal.go)。 | 有回复不代表必需成果齐备。分别注入必需步骤失败、可选缺项和作品未注册，核对 Run、计划、作品状态及界面提示。尚无证据表明 Go 已将失败作品记为交付。 |
| P0 · 人工编辑重放 · AGOV-01，AH-39 | [HITL 存储](../../../../agent/src/modules/hitl/hitl.repository.ts#L407)按 decisionId 返回原记录，[恢复指令](../../../../agent/src/modules/hitl/hitl-checkpoint.service.ts#L97)却读取当前请求内容。[管理入口](../../../../agent/src/modules/governance/admin-governance.controller.ts#L438)返回这份指令。 | 同一决定可能返回与持久记录不符的修改。已复现实验见下。按原记录重建指令，显式换参报冲突，无参数查询可回放，重复调用不触发第二次恢复。 |
| P0 · 控制与接管 · AH-15/32，ORCH-05 | [Go 控制](../../../../backend/internal/agent/adapter/http/public.go#L848)只对 Temporal 审批限制暂停。Agent [策略](../../../../agent/src/modules/session/run-transition.policy.ts)对其他 pause/resume 返回 pending，仅入箱时[回执读取](../../../../agent/src/modules/session/session.repository.ts#L1375)返回待确认错误。 | 可能反复投递，用户无法确认是否停住。运行时未支持的操作应在准入前明确拒绝。支持后验证暂停禁止新副作用、在途操作对账、唯一续执行、停止覆盖恢复。 |
| P0 · 统一主角色 · ORCH-13，DEC-04 | [普通首跑](../../../../agent/src/modules/session/session.service.ts#L2555)无领域时传空专家列表，重试传 undefined，触发 [Pi 默认专家](../../../../agent/src/modules/pi/pi-producer.service.ts#L868)。单专家直接执行，DAG 把 producer 步映射为 tool_operator，画布和分镜有单独入口。 | 同目标重试可能改变可委派角色。应冻结获准专家目录与版本，恢复时复核实时权限。首页、画布、短剧各验一次原主角色接收任务、派发、校验结果并在原会话汇总。 |
| P0 · Skill 归因与权限 · AH-09/25/45/51 | [选择](../../../../agent/src/modules/session/session.service.ts#L604)可冻结多个包。显式非领域路径合并包的工具声明，[生成前](../../../../agent/src/modules/session/session.service.ts#L2563)逐包记 applied，按需展开另记 activated。[记录失败](../../../../agent/src/modules/session/session.service.ts#L1986)仅告警。 | 仅凭 applied 无法证明成功调用或交付。分开验证推荐、选中、注入、展开、工具调用、正式结果。用两个权限不同的包检查每步最小工具集、同名来源、撤权、版本更新与重放。未证实存在越权调用。 |
| P1 · 专家与远端服务 · EXEC-02/04/05，AH-03/48 | [领域定义](../../../../agent/src/modules/skill/skill-domains.loader.ts#L10)限定四种专家角色。[本地委派](../../../../agent/src/modules/pi/pi-producer.service.ts#L786)有独立循环、受限工具、取消和禁止递归。[事件](../../../../agent/src/modules/session/delegation-recorder.helper.ts)含身份、配置摘要和状态，结果主要作为文本回到父调用。[只读审稿适配](../../../../agent/src/modules/delegation/review-agent.client.ts)已接入受信静态流程，默认关闭。 | 同角色可配置多个专家，新增角色仍需改内核。需能按委派 ID 取回产物与 owner 回执，单分支失败不重做兄弟任务。先验证本地两专家，再用独立只读审稿服务验证远端任务查询、撤权、取消与丢包恢复。 |
| P1 · 扩展与预算 · ORCH-09/11/12，AH-07/41 | Session 仍直接装配路由、计划、Critic 和短剧分支。[Pi 预算](../../../../agent/src/modules/session/session.service.ts#L2165)在本轮共享，角色和工具仍依赖枚举及名称规则。 | 新领域接入需改公共路径。用新增测试专家验证只变更注册与领域适配。核对辅助模型、主模型、子任务、重规划和恢复累计消耗，分别记录步数、资源槽和资金，不能用 Pi 剩余轮次推断账务。 |
| P1 · 回放与审计 · ORCH-08，AH-12/33 | [计划更新](../../../../agent/src/modules/session/session.service.ts#L2615)已持久化，部分工具进度走临时事件，委派事件写库，完成时可附计划摘要。[前端](../../../../frontend/src/components/conversations/conversation-state.ts)维护活动委派。 | 运行途中断线可能丢失过程。分别在并行中、待审批、部分失败时刷新，由持久快照与游标恢复计划版本、分支、缺项、结果引用和允许动作。 |

**其他需求的证据边界**

| 验收 | 已有能力 | 未完成的验证 |
| --- | --- | --- |
| ORCH-01/02 · 意图与澄清 | 分类、显式选择、推荐排序与缺项询问均有路径。推荐名称可进入上下文。 | 同一请求对照自动选择、手动指定、模糊指代。核对实际展开版本和澄清前零写入。 |
| ORCH-03/04 · 授权与工具监督 | [显式空列表保持为空](../../../../agent/src/modules/tool-calling/tool-orchestrator.service.ts#L199)，[写步骤检查回执](../../../../agent/src/modules/tool-calling/step-execution.service.ts)。 | 用只读账号和中途撤权验证直调、委派、Skill、外部 MCP 一致拒绝。工具协议返回成功仍需匹配原操作与产物。 |
| ORCH-06/07 · 局部恢复与复核 | 只读步骤可降级重规划一次，证据不足时跳过依赖写入。Critic 清理无依据引用并披露缺项。 | 验证并行多失败、审批后续接、禁止将降级摘要当原始证据，重试只重做必要步骤。 |
| PER-01～03、记忆与知识 | 已有现场取证、记忆快照、压缩、项目索引与引用校验。 | 验证跨会话纠正与删除、撤权后旧摘要、索引不可用和多模态原件缺失。未读取原件时不得声称已核查。 |
| AH-10/26～31 · 外部连接与脚本 | 标准方法包提供指令和参考材料，领域合同提供业务能力。[Skill 来源](../../../../agent/src/modules/skill/skill-registry.service.ts#L32)按名称合并，开发覆盖会改变优先顺序。 | 验证脚本隔离或明确拒绝、外部连接授权与健康、重名包来源可追踪、安装缺依赖时给出原因。 |
| AH-11/47 · 网关与计费 | [网关测试](../../../../agent/tests/gateway-runtime.test.ts)覆盖分类超时、发送前切换和结果未知时停止重发。此前 Luna 对话出现过辅助请求缺回执、主请求无可用通道的反馈。 | 历史反馈未在本轮重新核对。按原 Run 区分分类与主回复的请求身份、通道、供应商回执、冻结及结算。缺少对应证据时保留未知，不据本地夹具推断真实通道已恢复。 |
| [PRD40](../prd/05-Agent模式视频媒体生产闭环与Skill运行时治理.md) · 视频与 Skill | 直答路径跳过完整 Skill 清单，审批恢复已有单次及批量夹具。 | 用同一镜头核对模型、原报价、确认、原任务句柄、作品落库与对话预览。对照纯文本包、带工具的工作室包和空目录回退，检查实际暴露工具及索引范围。 |
| [PRD41](../prd/06-Agent自治知识库、HITL交互与动态Evals后台治理.md) · 知识、人工干预与评估 | 澄清分支直接返回问题文本。已存在独立中断、知识入库与评估模块。 | 验证澄清、计划审阅、动作审批和人工接管能否从同一等待点恢复。验证无效输入零嵌入、来源偏移可追溯、后台配置评估后能查到运行与失败证据。 |

**本轮隔离证据与复现条件**

- 以 HitlRepository 的内存实现打开 plan_review，连续两次用同一 decisionId 提交 edit，目标依次为 A 和 B。第二次返回 deduplicated=true，存储仍为 A，resumeDirective.editedArgs 却为 B。复现的是响应不一致，未观察到重复执行或扣费。此路径与 Go 控制收件箱分别验收。
- 对编译后的 TaskOrchestratorService 注入两步计划，第二步依赖第一步，使用记录调用的替身。将第一步置为 completed 并提供 outputSummary，第二步收到 0 条上游摘要，仍被调用且计划返回 completed。改为 running 后无步骤执行，计划返回 failed。改为 pending 并让首次只读执行失败，进入 R2 降级，依赖写步骤跳过，返回 partial。前两项是直接传入快照的恢复实验，未产生实际业务写入。
- 前期基线。本地 PostgreSQL、Temporal、Milvus 下 Agent 44 个套件通过，244 项通过，独立 Canvas 用例另由 Go 启动 Pi → MCP → Yjs 验证通过。Go agentbusiness 竞态检查 79 项通过，另 1 项使用本地 COS 协议夹具通过。覆盖审批恢复、租约接管、迟到回写、乱序回执和工具调用，未覆盖真实供应商收费或三入口完整产品接受。
- 修复顺序建议先固定任务、委派、版本、原操作与结果引用，再打通恢复、控制与终态，随后统一主角色和 Skill 调用，最后验证独立服务和界面回放。排期与阻塞继续归 [BACKLOG](../../../../BACKLOG.md)。

### 本次实施与验收顺序

| 顺序 | 对应任务 | 交付及通过条件 |
| --- | --- | --- |
| 先修复已复现的不一致 | T-ORCH-06、07 与 AGOV-01 | 人工决定换参拒绝，同参重放还原原内容。DAG 首次执行正常，恢复缺原结果时下游零调用。 |
| 再统一执行语义 | T-ORCH-09、10、11 | 首跑和重试专家范围一致。必需步骤失败不能报成功。核对 Skill 注入和实际使用证据。 |
| 接通持久执行并联验 | T-EXEC-03、04、05 | 保留原操作身份，按 QA-ORCH-04～11 分别核验重启、审批、回读及多入口。远端委派按 QA-EXEC-05 另验。 |

## 2. 前置条件与依赖

| 前置项 | 准备和判定方式 | 阻塞处理 |
| --- | --- | --- |
| 计划与领域边界协调 | 对照 [Plan42](../../04-Go核心服务/plan/01-Go模块化单体架构改造执行计划.md) 核实每个领域 owner 已公开的应用接口、依赖规则和现有 Agent 集成边界。重复能力直接复用，不另建一套 domain port。 | 若领域仍没有稳定 owner 接口，先由对应领域设计补全接口和所有权，再迁移调用点。 |
| Agent Runtime 合同与 Temporal 环境 | 对照 [Plan43](01-Agent服务Pi架构重构执行计划.md) 核实 gRPC 消息版本、现有 Run 生命周期、Temporal namespace/task queue、worker 注册、History 保留与取消语义。 | 不假定 stageDagWorkflow 已在生产执行；先用隔离环境证实从 StartRun 到 Workflow 的完整路径。 |
| 领域幂等与回执合同 | 每个写/计费能力明确稳定 operation identity、原结果读取、未知结果对账、并发重复提交和撤权语义。 | 缺少 owner 回执或幂等保障的写能力不得接入可自动恢复的 Activity；暂时保持现有人工核查/不可自动重试边界。 |
| 合同与生成代码 | 明确 runtime.proto/MCP descriptor 的兼容窗口、生成文件更新方式及老客户端双读策略。 | 先锁定版本迁移与兼容清单，禁止一次性删除旧 JSON 输入字段。 |
| 隔离验证环境 | 提供隔离 PostgreSQL、Temporal、Go/Agent worker、SSE 前端测试夹具及受控的 Canvas/Script 域 adapter。 | 若环境不具备重启与网络断响应故障注入能力，AC-ORCH-10 保持阻塞，不用单元模拟替代恢复验收。 |
| 状态与容量 | 本计划没有负责人、估算或承诺日期；实施优先级与状态由 BACKLOG 维护。 | 评审通过并安排容量后再开始 T-ORCH-02 之后的实现工作。 |

## 3. 分阶段任务、顺序与交付物

<a id="orchestration-cutover"></a>

### 运行模块的切换顺序

对应[总计划阶段 0、1、3、5](01-Agent服务Pi架构重构执行计划.md#agent-migration-stages)。下表明确旧任务的新增验证范围。框架内的专业角色与确定性工具分开处理。无须独立判断的已知业务命令沿受控执行器直接办理，需要选择工具或修复参数时才委派子 Agent。

| 任务与负责方 | 保留与重构 | 何时停用旧逻辑 | 验收及回退 |
| --- | --- | --- | --- |
| T-ORCH-01、02、04 · Agent 装配 | 保留 Nest 模块与现有客户连接。统一资源解析、Policy 输入和启动顺序，依赖齐备后领取任务。停机先停领再释放 | 冷启动带积压任务验证通过后，删除会话自行装配及后挂载依赖。[启动顺序](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/main.ts#L283-L295)是需验证的风险 | 注入目录缺失、重复登记、冷启动、优雅退出。未就绪零领取。失败停新任务，不清空队列 |
| T-ORCH-12 · Agent 感知、决策、执行 | 复用工具发现与现行权限检查，将[动作限制](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#action-boundary)送入普通、领域、计划、自动交付和重启。Backend 与 Canvas 保留最终校验 | 新旧决策只读对照后移除跳过限制的分支。已知误写立即禁用。保留合法直接编辑 | AC-ORCH-14。按下表验收。失败关闭对应写能力，保留只读路径 |
| T-ORCH-13 · Agent 运行与 Go 控制投递 | 保留条件写、租约和原始决定。让 Workflow 选择就绪步骤，Activity 与 Session 只处理已放行步骤。统一逐场分镜、图执行、普通对话及审批移交的状态与证据 | 接管、重入及旧历史回放后停用相同计划的第二调度者。移除各分支自判完成，保留领域验收器 | AC-ORCH-10、15。停新运行并按旧版本排空。未知写入查原回执 |
| T-ORCH-08 · 平台 | 复用冻结定义、MCP、受限 A2A。按实际调用方收敛多来源目录与旧等待适配 | [startReadPlan](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/orchestration/temporal/temporal-worker.runtime.ts#L129-L135)仍有[恢复测试](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/tests/temporal-approval.test.ts#L91-L128)。核对部署历史、外部调用与保留期，证明无在途再退役 | 回放新旧版本，验证第二领域无需改主循环。切换失败停止新准入，兼容处理器继续查旧单 |

先完成 T-ORCH-01、02、04 的共用合同。模块按各计划可并行实现，决策与执行先用受控接口验证。T-ORCH-05 冻结兼容版本后，由 T-ORCH-09 联通直答和只读，按 T-ORCH-11 核对通用主 Agent 与子 Agent。随后联验 T-ORCH-10 的委派和非计费写、T-ORCH-06 的长任务恢复、T-ORCH-07 的进度回读，最后执行 T-ORCH-08。

<a id="orchestration-release-evidence"></a>

#### T-ORCH-12、13 首批本地联验

- **动作限制。** [运行时测试](../../../../agent/tests/canvas-skill-runtime.test.ts)固定作者原话、方法与派生指令，暂停的工作流不调用模型。普通制作报价与公开审批联验见[媒体计划](08-Agent媒体制作与原单恢复实施计划.md#media-reference-evidence)。
- **领取与接管。** 在[同一计划](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#session-release-contract)上，[调度用例](../../../../agent/tests/plan-execution.test.ts)按次只放行一项读取，观察顺序跟随原放行。重复、未知、空放行、依赖未完成及读写混发均未启动步骤。中断后没有启动第二项。[隔离库用例](../../../../agent/tests/session-approval.test.ts)验证失效租约、旧计划版本和已失败工作流均不能领取残留步骤。
- **复验方法。** 使用同一隔离运行库依次执行 `pnpm test --runInBand --runTestsByPath tests/session-approval.test.ts` 和 `pnpm test --runInBand --runTestsByPath tests/canvas-skill-runtime.test.ts`，启用独立 Temporal。原 Worker 完成第一项后停止，替代 Session 复用原结果及剩余额度。一份计划、两次模型请求、两对开始与完成事件。测试自行终结故障计划，防止下一次接管把其他样例当成未完任务。
- **保留限制。** 未改 Workflow 命令与历史载荷。部署中所有旧版本的历史批量回放、在途写入断响应对账和跨入口事件恢复仍需单列。不得以只读接管证据开放未知写入重试。

<a id="orchestration-tasks"></a>

| 任务 ID | 前置与实施动作 | 交付物与退出条件 | 对应 PRD 验收 |
| --- | --- | --- | --- |
| T-ORCH-01 · 现状基线 | 盘点需求38/设计56/PRD39和源码；为 AC-ORCH-01～08逐项记录已实现、部分实现、未接线或未验证；绘制 Go HTTP → gRPC → Session → MCP/gRPC → Go owner → SSE 的实际调用图，并标记纯组合根依赖与业务规则泄漏。与 Plan42/43/44 去重。 | 当前代码事实、模块依赖表、待迁移 capability 清单和验收差距表；不把历史计划中的设计目标误记为当前实现。 | AC-ORCH-01～13 的基线证据 |
| T-ORCH-02 · 合同与依赖门禁 | 先确定能力 descriptor、版本化输入输出、effect、授权上下文、结构化错误、operation identity 和结果引用；增加 Agent/Go 依赖方向检查。runtime.proto 与 MCP 先做兼容增量，不改变现有调用者的语义。 | 旧调用仍可工作；新增合同拒绝未知版本/字段；静态检查能拦截 Agent 内核导入具体领域包、业务域反向依赖 Agent 或越层访问存储。 | AC-ORCH-09 |
| T-ORCH-03 · 领域能力接入联验 | 按 [Plan52 T-EXEC-01](#plan-52) 获取首个 owner 读写能力与权限证据。 | 核对能力注册、回执和兼容接口，再将第二领域接到相同合同。 | AC-ORCH-03、04、09 |
| T-ORCH-04 · 四模块合同 | 在现有 NestJS Agent 宿主内定义感知、决策、记忆、执行各自的接口、状态归属与调用方向。Session 保留生命周期和事件。识别可直接复用的 IntentRouter、记忆仓储、工具策略、MCP、Pi 和调度实现。 | 合同测试可分别替换各模块。新增领域通过能力注册，现有入口继续可用。 | AC-ORCH-01～07、AC-ORCH-09、AC-ORCH-11 |
| T-ORCH-05 · 能力版本与上下文类型化 | 将 StartRun、能力调用、owner snapshot 和错误响应逐步从开放 map/无版本 JSON 迁到类型化、版本化 DTO；能力快照在 Run 启动时冻结。过渡层仅负责旧合同转换，不承载新的领域判断。 | 双版本读写兼容条件清晰；旧 Run 可读旧合同，新 Run 使用明确版本；未授权能力不会因 Agent manifest 中的角色/Skill 值被放行。 | AC-ORCH-08、AC-ORCH-09 |
| T-ORCH-09 · 四模块接入与 Loop 联验 | 汇总 [Plan49](#plan-49)、[Plan50](#plan-50)、[Plan51](06-Agent记忆模块实施计划.md)、[Plan52](#plan-52) 的接口与验收证据。 | 用两个入口验证感知与记忆快照进入决策，检查 Pi ReAct 工具观察回注与预算，最后核对执行结果及停止原因。 | AC-ORCH-11 |
| T-ORCH-11 · 唯一通用主角色联验 | 先用三入口的获准取证对照同一主 Agent。依次接显式 Skill、画布节点、短剧场次和动态 DAG 的子任务，落实 [Plan50 T-DEC-04](#plan-50) 与 [Plan52 T-EXEC-04](#plan-52)。 | Run 直属主角色及其子任务的父 Run、步骤、角色、结果可核对。注册第二专家无需修改核心。旧入口的选区、进度、真实产物和回执语义通过回归。 | AC-ORCH-13 |
| T-ORCH-10 · 工具调用 Agent 联验 | 按 [Plan52 T-EXEC-02](#plan-52) 的委派合同串接跨集取证与画布写入。 | 同一 Run 中记录子任务、权限、取消、证据和 owner 回执，并对照主 Agent 汇总。 | AC-ORCH-09、12 |
| T-ORCH-06 · 持久恢复联验 | 按 [Plan52 T-EXEC-03](#plan-52) 运行 planned_dag 的实际 Runtime 到 Temporal 路径。 | 将相同 Run 的步骤、审批、账务和 owner 回执交叉核对。 | AC-ORCH-05、06、10 |
| T-ORCH-07 · Run 状态回读 | 让 plan/step 状态和精炼结果引用进入既有 Run Event/context manifest 读模型；前端断线/刷新后按 run_id 回读正在运行、等待审批、待核实、部分完成或终态。恢复事件要与 Temporal/owner receipt 一致，避免仅重放临时 SSE 帧。 | 断线重连与页面刷新不丢同一 Run 状态；敏感业务正文仍按 Go 实时授权读取；临时事件序号不冒充持久状态。 | AC-ORCH-08、AC-ORCH-10 |
| T-ORCH-08 · 跨层验收与渐进切换 | 对单一能力域先做影子/隔离对照，再按 capability 逐项切换；逐条运行 AC-ORCH-01～15，包含只读越权、旧合同兼容、写结果未知、Worker 重启、HITL、撤权和部分失败。只有该能力的回执/计费/状态一致后，才扩大适用范围。 | AC 全部达到后记录提交、环境、样例、实际结果和限制；发现双写、越权、重复扣费或状态虚报立即停止新路径并按原 owner receipt 对账。生产发布和真实付费仍单独授权。 | AC-ORCH-01～13 |

同进程角色、能力合同和 Run 回读稳定后，接入 [Plan52 T-EXEC-05](#plan-52) 的只读远端子 Agent。在隔离环境通过 AC-EXEC-05 后再评估远端写入。

### 切换与回退顺序

1. 以能力 ID 为边界逐个启用新 adapter，不全局切换所有 MCP 工具。
2. 读能力先核对新旧输出及授权范围；随后迁移低风险非计费写能力；计费能力最后接入并沿用既有 Go 审批和账务流程。
3. 一旦出现权限扩大、已完成步骤重复生效、重复扣费或界面显示状态与 owner receipt 不一致，关闭新 capability 版本的准入。
4. 对每个在途 Run 查询其冻结的合同版本、Temporal History、operation receipt、审批结果和账务回执；已受理操作由原 owner 对账/续接，不创建替代操作。
5. 恢复准入前，对触发问题的故障样本重放并验证新旧状态、写入结果和计费记录一致。

<a id="orchestration-verification"></a>

## 4. 验证步骤、通过条件与证据记录

**2026-12-19 补充验证**　[当前工程基线](01-Agent服务Pi架构重构执行计划.md#agent-baseline-20261219)优先于下方按旧提交记录的通过结论。QA-ORCH-01 需先修复模块依赖失败。以下两项待实现后重新取证。

| 用例 | 执行方法 | 通过条件 |
| --- | --- | --- |
| QA-ORCH-12 · T-ORCH-12 | 先复现[17 组装配与 8 组受控 Pi](../../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#glowloom-execution-review)。以有写权限账号分别在主角色、显式方法、子任务、计划和宿主写回注入被禁止调用。再用只读和中途撤权账号对照 | 明确禁令下，模型可见写工具、越界执行尝试、业务变更三项均为零。有效草稿有可查修订。合法提案与纯提示词分别按[媒体矩阵](08-Agent媒体制作与原单恢复实施计划.md#media-test-matrix)核对 |
| QA-ORCH-13 · T-ORCH-13 | 依次在放行后未执行、Go 提交后未回执、回执已存未发事件、审批等待时停止并更换 Worker。并发投递新旧命令。对四种收尾路径记录状态、实际回执、公开摘要与记忆资格 | 同一步没有双发，晚到执行者不能继续写。成功项不重做。取消后仅允许原单核查，未知项保留。摘要或评测失败不阻断查回。三入口按原游标重开均可解释同一状态 |


| 任务或验证 ID | 对应验收 | 验证方法与通过条件 | 实际结果、证据与边界 |
| --- | --- | --- | --- |
| QA-ORCH-01 · 依赖方向 | AC-ORCH-09 | Go module/static dependency checks 与 Agent module boundary checks；Agent 通用内核不导入具体 Go 业务模块或领域包，业务域不依赖 Agent；组合根仅依赖 owner 公布的接口。 | 早期记录。Go 包依赖方向与 Agent 模块边界通过，尚未完成全部领域注册迁移。 |
| QA-ORCH-02 · 合同兼容 | AC-ORCH-08、AC-ORCH-09 | 生成 gRPC/MCP DTO；旧版本 StartRun 和新版本 descriptor 并行运行；未知版本被结构化拒绝，过渡字段可按计划移除前须确认所有调用方。 | 部分通过。MCP 兼容与拒绝用例见 QA-EXEC-01，StartRun 版本迁移仍未验收。 |
| QA-ORCH-03 · 域接入 | AC-ORCH-03、AC-ORCH-09 | 用一个独立 fixture domain 注册读/写能力；覆盖有权、只读、撤权、未知参数和版本不兼容；能力进入 Agent 内核不需要领域专属分支。 | 未运行。 |
| QA-ORCH-04 · Temporal 恢复 | AC-ORCH-05、AC-ORCH-06、AC-ORCH-10 | 隔离 PostgreSQL/Temporal 环境中，分别在步骤开始前、owner 副作用成功后但响应丢失、步骤回执持久后杀停 Worker；重启后按原 Run 恢复。 | 部分通过。调度器恢复时拒绝只含展示摘要的输入，可信结果夹具可跳过已完成步。隔离 PostgreSQL、Temporal 和受控模型下替换 Session，后继步骤成功读取原结果，两步共两次模型调用。三处联合故障注入仍待验收。 |
| QA-ORCH-05 · 幂等与账务 | AC-ORCH-04、AC-ORCH-10 | 同一 operation identity 并发提交与重放；核对唯一业务结果、原回执和唯一账务记录；未知状态先对账而非创建新 operation。 | 部分通过。独立 PostgreSQL 验证控制决定竞争、旧租约、丢失确认、未知调用不重复预留。未验完整复合任务的资金流水。 |
| QA-ORCH-06 · UI/SSE 状态回放 | AC-ORCH-08、AC-ORCH-10 | 执行中断线、刷新、重新订阅；前端按 run_id 恢复同一计划、步骤状态、等待审批和部分结果，且每项与持久 Run/Temporal/owner 结果一致。 | 部分通过。PostgreSQL 留存计划及步骤事件。Chrome 隔离对话夹具在 1366 和 390 像素宽度回放待确认步骤，旧版本更新被忽略。尚未以同一真实 Run 验证跨服务 SSE 断线续接。 |
| QA-ORCH-07 · 原功能回归 | AC-ORCH-01～08 | 对规则/LLM 降级、权限收窄、Skill、只读重试、写入禁止盲重、Critic、计划卡片和模型/账务路径执行针对性回归。 | 局部回归通过。见下方套件和环境。真实模型账务未验。 |
| QA-ORCH-08 · 业务接受 | AC-ORCH-01～15 | 用获准的项目与创作样例完成复合查询→写入→恢复任务；确认结果可编辑、证据可追溯、审批仍生效、失败边界明确。 | 未运行；正式业务与真实供应商验收需各自授权。 |
| QA-ORCH-09 · 模块合同与多入口 | AC-ORCH-11 | 分别用缺参、不可见项目记忆、授权证据和业务回执验证四个模块。至少两个入口以同一目标对照授权、结果与澄清。 | 未运行。 |
| QA-ORCH-10 · 受限委派 | AC-ORCH-12 | 对比已知工具直接调用和需要选择工具的子任务。注入参数校验失败、预算耗尽、撤权、取消及计费待批。核对子任务无递归调用、调用量受限、完成结果有回执并回到同一 Run。 | 部分通过。Pi 限制递归与共享预算，隔离 Canvas 的 Pi → MCP → Yjs 更新通过。待补任务中途撤权联验。 |
| QA-ORCH-11 · 主子智能体 | AC-ORCH-13 | 用受控模型从三个入口以及静态图、短剧阶段和动态 DAG 发起任务。核对实际运行角色、父 Run、步骤、预算用量、授权范围以及最终交付。换入第二个专家并检查通用模块依赖。 | 部分通过。普通首跑和重试均按领域合同选择专家，固定流程步骤注入受理时的 Skill。未完成三入口同目标对照。 |

**2026-12-11 首批本地实现证据**。Agent Runtime 将画布节点、短剧专业步骤与动态 DAG 步接到真实 Pi 子角色，并将角色与步骤关联回原 Run。感知取证与记忆读快照已从会话主体中提取。当前 Pi 循环共享轮次和工具额度，显式步骤权限保持交集，写入按回执确认。Agent 类型检查通过，Jest 173 项通过、36 项跳过。A2A 双进程、Temporal Worker 重启、三入口产品联验以及真实供应商验收仍按本计划分别执行。

### 2026-12-12 本地验收

Agent 本地 lint、格式、类型、构建通过。隔离 PostgreSQL、Temporal、Milvus 下 46 个套件、264 项通过。跳过的独立 Canvas 场景由 Go 的 TestIndependentCanvasMCPCommitsAndNotifiesLiveEditor 另行拉起并通过，验证 Pi、MCP、Redis 和在线编辑器更新。Go 竞态检测覆盖包依赖与 5 项控制投递、回执和预算回归。

- [业务 MCP 互操作](../../../../backend/tests/agent/adapter/http/mcp_interop_test.go)使用构建后的 Agent 和 Go HTTP 测试服务。两个独立 Node 进程恢复相同步骤，协商 MCP 2025-11-25 后取得相同调用标识。首次丢弃 Go 响应，Agent 通过原 GET 路径查回回执。第二次直接收到回执，合计仅查询一次。复跑时先在 agent 执行 `pnpm build`，再在 backend 执行 `GLOWLOOM_TEST_AGENT_MCP_INTEROP=1 go test -race -count=1 ./tests/agent/adapter/http`。此处 Go 使用内存回执，数据库去重另测。
- [会话恢复](../../../../agent/tests/canvas-skill-runtime.test.ts)在隔离 Temporal 和 PostgreSQL 中完成首步后停止 Session，替换实例从原计划继续，受控网关记录两次 Pi 请求，第二次包含首步原输出。另用受限数据库角色验证中断写入只回查一次已确认回执，不能据此重跑或完成 Pi 步骤。空库加载完整 schema 后可读取私有步骤表。
- [跨进程审稿](../../../../agent/tests/review-agent.test.ts)用独立 HTTP 子进程验证丢包、取消、回查与拒绝条件。[检查点接管](../../../../agent/tests/session-approval.test.ts)验证只读审稿独占新租约，保留原任务与证据，拒绝改绑。两组隔离测试分别取证，未接入真实远端审核服务。
- [当时的只读计划测试](https://github.com/StephenQiu30/glowloom/blob/c231dcd38aa1744f23ada472d397edd4d9be342e/agent/tests/temporal-approval.test.ts)连接隔离 Temporal，读取函数使用受控结果引用。首个 Worker 完成取证、复核时报错，替换后复核复用原引用，两步分别执行一次和两次。相同身份替换项目或节点被拒绝，已完成计划重连保持原执行 ID。非引用结果直接失败，取消传到 Activity。待接入可按 Run 查验权限和结果的业务读取函数。
- [Worker 重启](../../../../agent/tests/resource-restart.test.ts)在审批等待时替换进程和资源版本，原任务继续读取 v1 Skill、附件和提示，新任务读取 v2。受控 Activity 验证环、重复节点、缺失依赖和错误版本均零派发，错误节点结果被拒绝，安全读取失败后重试一次成功，未知写入仅调用一次且未启动后续写入。
- [人工决定](../../../../agent/tests/session-approval.test.ts)在受限 PostgreSQL 角色下并发提交不同编辑，只有一个决定生效。重复提交返回首次决定，协调器重建后读取原内容。内存仓储的同键换参和迟到订阅也已回归。
- [调度用例](../../../../agent/tests/orchestration-engine.test.ts)验证缺结果不写、加载原结果只执行剩余步骤、进度保存异常不触发重复执行。[会话集成](../../../../agent/tests/canvas-skill-runtime.test.ts)验证缺报价能力不报成功、Skill 指令注入和文件读取分开记账。Skill 使用事件不代表计费或作品交付。
- [前端计划回放](../../../../frontend/tests/unit/task-plan-state.test.ts)与对话状态、消息线程共 42 项通过。浏览器通过本地 Vite 模拟接口注入已提交事件，未连接生产环境。页面回放依赖快照携带的事件，长历史截断后仍需验证游标补读。
- 未启用新远端服务或真实收费生成。普通任务暂停与恢复、原业务回执接入动态 DAG、三入口主角色联验与 A2A 独立验收仍未完成。

### 2026-12-16 本地回归

- [执行回归](../../../../agent/tests/agent-execution.test.ts)覆盖委派请求身份、截断时禁止派发、同轮签名、无进展停止、Skill 收窄、公开进度及质检缺口。普通 Pi 写入复用步骤日志与原回执查询。意图、规划和质检接入 Run 的模型预算。超过 2,000 字符的交付保留全文，只做确定性校验。
- 依赖以 [Agent 锁文件](../../../../agent/pnpm-lock.yaml) 为准。NestJS 12.6.3、Pi 1.10.0、AI SDK 7.1.5、Temporal 1.28.0 完成构建与本地回归。保留 Node 24 类型、TypeScript 6.0.3 和 Prisma 7.10.1。
- 隔离 PostgreSQL、Temporal 下 41 个 Jest 套件通过，238 项通过，1 项独立画布用例在隔离 Redis 和画布夹具下由 Go 的 TestIndependentCanvasMCPCommitsAndNotifiesLiveEditor 联验通过。TestBusinessMCPAgentInterop 启用竞态检查通过。外部 MCP 使用本地模拟服务，模型使用夹具，未做真实收费调用、线上 A2A 或生产验收。

### 2026-12-16 执行链路解耦

- [准入](../../../../agent/src/modules/skill/skill-admission.service.ts)统一选择显式、工作室和普通 Skill。短语未匹配时沿用本次目录，下一次受理和执行时重新核验。[准入测试](../../../../agent/tests/studio-skills.test.ts)覆盖不同项目隔离。
- [计划执行](../../../../agent/src/modules/orchestration/plan-execution.service.ts)连接调度、[委派](../../../../agent/src/modules/delegation/plan-delegation.service.ts)和[会话进度](../../../../agent/src/modules/session/session-plan.service.ts)。[步骤测试](../../../../agent/tests/plan-execution.test.ts)覆盖能力缺失、重规划、观测故障和已执行写入的进度保存失败。[远端审稿测试](../../../../agent/tests/remote-review.test.ts)用模拟客户端验证调用前后复核原文，版本变化时禁止交付。
- 本地对照 `8458abc5b`。六个只读步骤从 48 个候选工具中各选一个，模拟冻结、并发判定、执行与缺失检查。工具范围筛选从 42 次降至 6 次，工具集合、只读判定与用于冻结的能力信息一致。该对照未测线上模型和网络耗时。

### 2026-12-16 主智能体、上下文与工具执行拆分

- [会话入口](../../../../agent/src/modules/session/session.service.ts)准备本轮租约、审批交接、事件和检查点。[主智能体](../../../../agent/src/modules/agent/root-agent.service.ts)负责澄清、直答、计划执行和审查，并处理画布节点与逐场分镜的生成。调用方向见[设计48 §4.8](../design/01-Pi架构与技术选型设计.md#48-agent-服务目录结构与运行资源隔离)。
- [上下文测试](../../../../agent/tests/reasoning-and-context.test.ts)验证主角色专属交付指令与共享约束的隔离。[会话回归](../../../../agent/tests/canvas-skill-runtime.test.ts)使用模拟模型对照 `1101d3e71`，普通问候的装配次数从两次降至一次。规则澄清用例没有触发上下文装配或模型请求。该结果仅衡量调用次数。
- [运行工具测试](../../../../agent/tests/run-tools.test.ts)覆盖准入连接释放、部分发现失败清理、授权撤销、预算预留期间取消和审批交接。工具确认仍由审批流程执行。

### 2026-12-16 交付、恢复与审批拆分

- [交付回归](../../../../agent/tests/canvas-drafts.test.ts)覆盖生成后权限撤销、卡片数量不符、画布回执不完整和原操作重试。画布写回复用交付校验已解析的卡片。
- [恢复与审批回归](../../../../agent/tests/session-approval.test.ts)用延迟返回和单条写入故障分别复现三种情况。原实现会让 Temporal 重试阻塞租约扫描、让首条失败中断整批处理，并在停机后继续处理晚到的扫描结果。拆分后两项扫描独立推进，失败按 Run 隔离，停机后丢弃尚未处理的扫描结果。
- 原有审批 Activity 入口、租约条件、Go 回执和事件合同保持兼容。[审批联测](../../../../agent/tests/approval-runtime.test.ts)使用隔离的 PostgreSQL、Temporal 和模拟业务端验证进程替换后的恢复。

### 2026-12-17 运行装配与会话读写拆分

- [运行恢复回归](../../../../agent/tests/canvas-skill-runtime.test.ts)模拟第一步结束后更换执行进程。库内剩余 5 次模型请求和 6 次工具调用时，第二步委派曾显示默认的 24 和 32。改为读取运行快照后显示 5 和 6，第一步未重复执行。输入装配失败时只关闭一次已获得的 MCP 会话。
- [会话仓储回归](../../../../agent/tests/session-approval.test.ts)在重试授权期间通过另一连接取得同一会话行锁并提交新请求。原重试在复核时返回版本冲突。已受理的请求重放不重复授权或发现资源。
- 同一组 PostgreSQL 用例用连接池 `acquire` 事件计数。消息分页、单条消息和事件回放各从 4 次降至 2 次。改变用户、组织、作用域或项目均无法读取原 Run。该对照未测线上时延。

### 2026-12-17 工具回放与部分交付

- [调研基线](../../../archive/legacy-docs/research/03-短剧制作平台源码与发行包对照调研.md#agent-runtime-parity)中的持续超时夹具使用相同输入复测。编译后的工具监督器中，外部命名只读工具未声明回放许可或显式禁止回放时，调用次数均由 3 次降为 1 次。内部安全读保持 3 次，写和未知各 1 次。以上为本地模拟，未测供应商性能。
- [MCP 注册](../../../../agent/tests/mcp-registry.test.ts)、[重试监督](../../../../agent/tests/orchestration-engine.test.ts)及[运行装配](../../../../agent/tests/run-tools.test.ts)验证本地授权、远端提示、退避取消、重发前撤权、预算复核和遥测异常。原实现会在首次超时时将必需工具标为失败。调整后仅在重试结束后处理领域结果。
- [隔离 PostgreSQL 回归](../../../../agent/tests/session-approval.test.ts)覆盖相同回执重复到达、不同回执冲突、三条操作中一条待核实、查询期间取消、两个执行者竞争收尾和已发布摘要恢复。仅在原步骤输入与授权可验证时续跑。整步缺少可信输出时保留失败终态，展示有证据的部分结果。未增加写入重放或自动补扣。
- [会话操作](../../../../frontend/tests/unit/components/conversations/conversation-thread.test.tsx)与本地 Chrome 夹具覆盖 1280、390 像素两种宽度。含已确认或待核实写入的失败任务隐藏整轮重新生成，普通失败可通过键盘重试。浏览器使用模拟快照，未连接真实供应商。

### 2026-12-17 自动技能与恢复

- [上下文](../../../../agent/src/modules/context/run-context.service.ts)按名称和内容摘要核对当前项目可发现的技能。意图路由、主智能体和计划步骤共用这份候选清单，按准入时固定的包执行。发现失败时关闭自动候选。显式选择仍走原合同和授权检查。
- [Pi 执行循环](../../../../agent/src/modules/pi/pi-producer.service.ts)按本次委派核对工具结果。工具子智能体缺少有效读取或写入回执时，委派不能标为完成。编排技能可由模型主动激活。模型直接请求创建场景时，若仅有一个具备检查和创建权限的匹配技能，工具说明携带该技能的操作要求，派发前记录激活并收紧权限。多个候选须由模型选择。禁止重放已经派发的写入。
- [画布适配器](../../../../agent/src/modules/tool-calling/canvas-tool-harness.adapter.ts)核对目标、修订和新增节点内容。读回成功后按 Run 租约记录画布事件，再确认本次交付。失败或取消后，[会话](../../../../frontend/src/components/conversations/conversation-state.ts)可从事件恢复画布入口。部分交付按操作所属服务和调用 ID 统计写入，只展示已发布的完成步骤摘要。
- 复现步骤和限制见[画布执行与中断恢复实测](../../../archive/legacy-docs/research/03-短剧制作平台源码与发行包对照调研.md#scene-activation)。

## 5. 交付检查与遗留事项

- 生成区、画布和工作室复用主角色与租约。已用可控响应验证三入口、跨进程审稿和付费清单恢复。真实远端接入、用户作品采用及付费生成需要独立证据。
- 实施状态、优先级、估算、负责人和阻塞归 BACKLOG；本计划不填入未确认的排期或承诺。
- 先评审 T-ORCH-01 的差距清单和 T-ORCH-02 的 capability contract，再按边界/写入风险拆分可合并工作；T-ORCH-03/04 可在合同冻结后并行。T-ORCH-06 依赖首条委派路径通过及 owner operation receipt。模块内失败在对应模块计划记录，跨模块问题在 Plan48 记录。
- 如果 Temporal History 无法在当前保留周期内满足单 Run 恢复，或 Activity payload 必须保存大体量数据，应先更新需求/设计再决定存储扩展；不在执行阶段自行绕开零 DDL 约束。
- 检查导航、引用、模板必备章节及实际证据。发布、切生产或真实计费需要独立验收与授权。

[Plan 导航](../../index.mdx) · [主 PRD39](../prd/04-Agent意图识别与工具调用及任务编排.md) · [设计56](../design/05-Agent意图识别与工具调用及任务编排架构设计.md) · [需求38](../requirement/05-Agent意图识别与工具调用及任务编排需求.md)

## 6. 模块任务与验收

感知、决策、执行共用本计划的切换顺序。先核对当前实现，复用已满足条件的能力并取得当前版本证据。各模块记录版本、环境、样例、Run、结果和限制，再按第 4 节联验。记忆有独立的存储与迁移边界，见 [Plan51](06-Agent记忆模块实施计划.md)。

<a id="plan-49"></a>

### Plan49 · 感知

> 2026-12-11 · 实施计划草案。主 PRD 为 [PRD42](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-42)，主设计为[设计56](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#agent-module-design)。

交付可独立验收的 Agent 感知模块，落实 AC-PER-01～03。让创作者在首页 Agent 模式、画布 Agent 和短剧工作室提交同一目标时，系统能识别其当前选区、附件与项目事实，并在证据或目标不足时给出准确反馈。

复用 Go 准入提供的资源范围、项目版本与回源 ACL。隔离样本包括两个项目、两个成员、有效与撤回的资料、已删除画布节点和不完整附件。用相同目标通过两个现有产品入口采样。

会话与取证入口见 [SessionService](../../../../agent/src/modules/session/session.service.ts)、[引用核验](../../../../agent/src/modules/context/citation-verifier.service.ts)。

| 任务 ID | 前置与实施动作 | 交付与退出条件 | 对应验收 |
| --- | --- | --- | --- |
| T-PER-01 · 统一输入与目标引用 | 在 SessionService 的 Run 装配处提取输入投影，校验身份、选区、附件引用和版本，输出观察结果或缺项，由两个入口对照同一夹具。 | 可独立调用的感知接口及入口适配。目标引用、输入降级和缺项均有结构化结果。 | AC-PER-01 |
| T-PER-02 · 当前项目的授权证据 | 组合 Go 授权原文与出场查询、当前版本复核和引用校验。观察仅携带已核验的来源标识、版本、引用以及不可用原因，保持数据与指令分离。 | 可复用的授权证据适配与输入标记。证据重新进入模型前复核当前授权。 | AC-PER-02 |
| T-PER-03 · 缺项与故障反馈 | 将解析、证据为空、超时、冲突与权限阻断收口为感知结果类别，映射到澄清和部分结果，复用现有获准降级路径。 | 不会把超时当作事实为空的结构化状态，日志按 Run 关联。 | AC-PER-03 |

#### 切换与回退

先对比两入口的旧输入投影与新观察结果，再切只读取证。链路可以回退到原输入装配。任一版本出现证据泄露时，该来源停止进入模型上下文。

| 验证 ID | 对应验收 | 验证步骤 | 实际证据 |
| --- | --- | --- | --- |
| QA-PER-01 | AC-PER-01 | 隔离 Go 与 Agent 从两个入口发起四类请求，核对传给决策的目标和实际写入数。 | [三入口](../../../../backend/tests/agentboundary/project_evidence_test.go)按同一来源定位，逐轮核对控制输入、原文读取和重开。[选区](../../../../backend/tests/agentboundary/canvas_references_test.go)核对未选文字隔离、空引用、失效及越界。只读请求不写画布。 |
| QA-PER-02 | AC-PER-02 | 隔离真实 Go ACL，受控检索返回混合候选。比较获准、撤权和跨项目的上下文证据与用户输出。 | [读后撤权](../../../../backend/tests/agentboundary/flow_access_test.go)在 Pi 读到获准选段后移除团队成员。仅保留一次已发生的选区读取，不写入，不下单，历史和 SSE 返回 404。改版的项目证据隐藏旧消息与事件。 |
| QA-PER-03 | AC-PER-03 | 故障注入比较日志、模型输入、引用 UI 与用户反馈，核对无未授权降级。 | [故障分类](../../../../agent/tests/input-observation.test.ts)覆盖缺项、变更、权限、超时、无匹配和暂时不可用。[提示](../../../../frontend/tests/unit/components/conversations/input-issue.test.ts)只允许临时故障重试。外部错误原文不进入进度。 |

<a id="plan-50"></a>

### Plan50 · 决策

> 2026-12-11 · 实施计划草案。主 PRD 为 [PRD43](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-43)，主设计为[设计56](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#agent-loop)。

交付可独立验收的 Agent 决策模块，落实 AC-DEC-01～04。让创作者在同一入口获得与目标匹配的答复、澄清或复合任务交付。任务推进可以使用已获得的结果修正下一步，并在达到条件时结束。

与感知、记忆、执行先对齐观察、快照、决策与回执结构。使用受控 Pi 模型、假执行接口、可预置时钟和预算，联合验收依赖 Plan49、51 和 52 的相关分支。

现有迁移入口见 [主 Agent](../../../../agent/src/modules/agent/root-agent.service.ts)、[计划执行](../../../../agent/src/modules/orchestration/plan-execution.service.ts)、[Pi Producer](../../../../agent/src/modules/pi/pi-producer.service.ts)、[Pi 回归](../../../../agent/tests/pi-runtime.test.ts)。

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
| QA-DEC-01 | AC-DEC-01 | 使用受控分类响应和故障模拟，核对分流、Skill、SSE 与执行接口调用次数。 | [执行入口](../../../../agent/tests/agent-execution.test.ts)覆盖受控路由、工具调用、暂停与失败。显式空清单和受限方法按[工具交集](../../../../agent/tests/run-tools.test.ts)复核。推荐方法不能扩大本轮授权。 |
| QA-DEC-02 | AC-DEC-02 | 用 Pi fixture 验证提案、观察回注与再选择，注入截断参数、重复失败、预算耗尽和用户中止。 | 同一轮相同参数的失败读取只调用一次，改正参数可继续。按原单查询进度不受这项限制。参数截断、共享预算、中止和原始回执分别按 [Pi](../../../../agent/tests/agent-execution.test.ts) 与[计划](../../../../agent/tests/plan-execution.test.ts)复跑。 |
| QA-DEC-03 | AC-DEC-03 | 受控模型输出有效、成环、越权、超预算计划。核对节点派发、重规划次数和最终输出。 | [流程图](../../../../agent/tests/creation-flow.test.ts)拒绝环、伪造工具、缺前置、悬空交付和越权方法。已冻结的图不自动重排。动态计划的重规划与预算按[运行循环](../../../../agent/tests/orchestration-engine.test.ts)验证。 |
| QA-DEC-04 | AC-DEC-04 | 用相同受控目标跑三个入口，核对实际主角色、显式选择、计划快照和最终交付。验证第二领域通过注册接入。 | 同一原文经三入口复核，显式审稿由主角色接收专家证据。[商品领域](../../../../backend/tests/agentboundary/product_storyboard_test.go)通过资料读取和方法注册交付分镜、卖点复核。未测不同模型的主观创作效果。 |

<a id="plan-52"></a>

### Plan52 · 执行与工具委派

> 2026-12-11 · 实施计划草案。主 PRD 为 [PRD44](../prd/04-Agent意图识别与工具调用及任务编排.md#prd-44)，主设计为[设计56](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#agent-delegation-design)。

交付可独立验收的 Agent 执行模块，落实 AC-EXEC-01～06。让 Agent 工具调用、专家任务与长任务按授权行动，创作者能核对结果、审批、失败以及恢复状态。重试或重启后已完成写入和扣费只生效一次。

实施前按[项目 Agent 协作与协议规范](../../../PROJECT.md#agent-protocol-standards)记录规范版本、SDK、传输绑定与项目扩展。验证时在 QA-EXEC-01 和 QA-EXEC-05 分别记录双端握手与能力协商、协议错误和业务错误、与规范匹配的授权和结果。

消费 Plan50 的模式、行动、计划输出，同时以稳定能力合同与领域 owner 开发隔离测试。长 DAG 依赖已具备原操作查询和幂等写的 owner、隔离 Temporal 和 Go 回执接口。

现有迁移入口见 [工具监督](../../../../agent/src/modules/tool-calling/tool-orchestrator.service.ts)、[Go 组合入口](../../../../backend/internal/app/agent/wiring.go)、[会话计划](../../../../agent/src/modules/session/session-plan.service.ts)、[检查点仓储](../../../../agent/src/modules/session/plan-checkpoint.repository.ts)、[会话恢复测试](../../../../agent/tests/canvas-skill-runtime.test.ts)、[DAG 回归](../../../../agent/tests/orchestration-engine.test.ts)。

| 任务 ID | 前置与实施动作 | 交付与退出条件 | 对应验收 |
| --- | --- | --- | --- |
| T-EXEC-01 · 统一受权执行 | 将 Pi 钩子、ToolPolicy、ToolOrchestrator 和 MCP 调用接入同一执行入口。Go 组合根逐域绑定 owner 查询和命令端口，执行时复核实时 ACL。 | 有效果分类、版本、超时、重试和 operation identity 的调用接口，支持旧 MCP 名称兼容。 | AC-EXEC-01 |
| T-EXEC-02 · 工具调用 Agent 与领域专家 | 复用 Pi delegate 角色装配，增加工具调用角色和委派请求、结果合同。限定单层委派、父预算、有效工具集合和取消传播。统一回传依据、缺口与回执。 | 工具调用与专家委派共用监督路径，按 Run 与步骤有可核对的结果记录。 | AC-EXEC-02 |
| T-EXEC-03 · 持久执行、回执和恢复 | 让实际 planned_dag 主路径启动 stageDagWorkflow，将 I/O 移至 Activity。按现有 HITL 合同等待，按 operation identity 对账，投影持久状态与回执到现有 Run 读模型。 | Runtime 到 Temporal 的真实接线，持久步骤与回读路径，通过版本保留旧 Run 的恢复能力。 | AC-EXEC-03 |
| T-EXEC-04 · 真实子角色与步骤执行 | 用角色 ID 和能力版本驱动子 Agent 调度，替换按节点生成 stage-only Producer、按提示词模拟 DAG 专家两条路径。显式允许集合交集为空时返回能力缺失。由已核实的 effect、资源依赖与实际回执决定并发和完成。 | 步骤具有结构化派发和返回合同。专业步骤只作为子任务，确定命令使用执行模块，写入/等待/待核实按回执区分。 | AC-EXEC-04 |
| T-EXEC-05 · A2A 跨服务委派 | 在统一委派接口增加 A2A HTTP+JSON v1.0 适配。配置 Agent Card、能力与授权。先实现两个独立进程的 SendMessage、GetTask、CancelTask。落定委派键与远端任务映射的持久化方案后，接入原 Run 回读和恢复。详见 [设计56 §4.13](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#agent-to-agent)。 | 隔离的远端只读审稿服务可运行。一次中断、重复提交或 Worker 重启仍关联同一任务，有可复查的证据、状态与取消结果。 | AC-EXEC-05 |
| T-EXEC-06 · 对话生图与画布 | [设计56 §4.14](../design/05-Agent意图识别与工具调用及任务编排架构设计.md#canvas-image-agent)约束自动调用、原文复用、核对目标和报价。覆盖桌面、窄屏、改稿、拒绝和重连。 | 同一份审批绑定实际节点。停用联动时保留原回执及在途任务，不以新报价恢复旧单。 | AC-EXEC-06 |

#### 切换与回退

按 capability 先切只读再切一个非计费写。失败关闭新 Run 准入并核对在途回执。审批中、待核实和已受理步骤保留原操作身份，核对一致后再恢复准入。

| 验证 ID | 对应验收 | 验证步骤 | 实际证据 |
| --- | --- | --- | --- |
| QA-EXEC-01 | AC-EXEC-01 | 在 Go owner 隔离环境验证旧合同、只读重试、版本拒绝、撤权、写结果未知和原回执查询。 | [Go MCP](../../../../agent/tests/business-mcp.test.ts)验证错版、操作键与写回断响应。失权时原授权被拒绝，缺回执先查询原操作。对不支持查回的远端写入保留待核。 |
| QA-EXEC-02 | AC-EXEC-02 | 用现有 Pi fixture 加夹具工具覆盖参数修复、权限变化、预算耗尽和取消，并核对业务调用数。 | [权限边界](../../../../backend/tests/agentboundary/flow_access_test.go)验证执行中撤权，工具端返回明确拒绝后不再写入。Pi 的角色、参数和预算检查见 QA-DEC-02。 |
| QA-EXEC-03 | AC-EXEC-03 | 隔离 Temporal、PostgreSQL、Go 和 SSE，以三个故障点重复运行，核对 History、原回执、隔离账本和页面。 | [重启和写后丢响应](../../../../backend/tests/agentboundary/creation_flow_test.go)、[同一决定补投](../../../../backend/tests/agentboundary/flow_approval_test.go)分别复跑原步骤、原报价、Go 决定和事件游标。重复动作只产生一个有效结果。公网断网和跨版本生产历史未验。 |
| QA-EXEC-04 | AC-EXEC-04 | 在隔离场景核对步骤与实际 Pi 角色、允许能力交集、受限并发、等待状态、取消及写入回执。 | [计划执行](../../../../agent/tests/plan-execution.test.ts)核对角色交集、并发、失败依赖与恢复。已交接的审批步骤随原运行一起完成、跳过或失败。迟到回执只修复对应的未决步骤。 |
| QA-EXEC-05 | AC-EXEC-05 | 运行两个独立服务，记录协议版本、父 Run、委派 ID、远端 taskId 和 Artifact 引用。覆盖重复提交、回包丢失后重启、撤权、取消及能力版本不匹配，核对原 Run 与远端任务记录。 | [跨进程审稿](../../../../backend/tests/agentboundary/remote_review_test.go)在父运行中恢复受控远端任务。身份授权后按原任务查回，补充材料沿用任务身份。撤权、取消、版本变更和交付前复核由[协议测试](../../../../agent/tests/review-agent.test.ts)与[来源复核](../../../../agent/tests/remote-review.test.ts)覆盖。未接真实第三方。 |
| QA-EXEC-06 | AC-EXEC-06 | 在隔离项目检查浏览器、两个数据库的回执及生成调用数。 | 2026-12-26 [跨服务测试](../../../../backend/tests/agentboundary/canvas_image_test.go)覆盖确认、驳回、报价后更新、手动引用、两轮接续、超过 160 字的原文及接续前变更。按网关冻结的完整提示词逐字核对。[前端测试](../../../../frontend/tests/unit/components/conversations/canvas-approval.test.tsx)覆盖单一确认入口和修订失效。在 Chrome 的两个隔离工作室中，本地 Qwen3 1.7B 分别写了 180 字和 217 字，两次最终提示词都与正文逐字相同。确认前均为零订单，每次确认后仅一笔隔离订单、一次派发、一次预置样图回填。驳回与失效均未派发。故障注入使用固定工具回复，提交与查单先后中断，按原请求重试仅写一次。未做收费生图或生产验收。 |

#### QA-EXEC-06 补充验证 · 2026-12-27

- **本地 1122，真实模型**。在 Chrome 中只输入故事和创作要求，未指定技能、节点或参考图。纯对话模型生成了可选择的造型、道具和性格选项，回复多给了选项。助手按用户选择生成定妆稿，通过 Canvas MCP 写入文本与相连的图片草稿。A2A 核对目标节点，报价冻结的正文与画布 130 字原稿逐字相同。报价未获受理时，经用户再次提出同一要求重新报价，沿用了原图文节点，旧授权未复用。
- **交付边界**。实际出站的图片请求只有一次，未取得可验证的供应商结果。原单待核对，未收到图片。不能据此认定真实生图通过。另一次旧版本订单在出站前缺少请求标识，仅有业务预占。重新查询不增加订单或派发次数。新增的[跨服务验证](../../../../backend/tests/aigateway/media_release_cross_test.go)检查派发标识、受控错误分类与防重。未访问生产数据。
- **隔离工作室**。独立 PostgreSQL、Redis 和本地对象存储，使用固定文本回包与仓库已有的样图。确认前两次画布写入、两个节点、一条连线、零订单绑定。确认后一次派发、一个媒体产物，重复交付和刷新均未产生新节点。Chrome 中画布和任务卡均能预览并定位原节点。另将取单延后 35 秒，验证授权过期后未派发、未扣费且仅释放一次。
- **断线与查单**。Chrome 在本地服务重启时出现过查单提示不清、原节点状态暂时消失。[画布测试](../../../../frontend/tests/unit/components/canvas/nodes/canvas-operation-status.test.tsx)与[任务卡测试](../../../../frontend/tests/unit/components/generation/generation-dialog.test.tsx)覆盖已知待核对任务的临时断线。两个视图各限一次延时只读查询，保留原订单，不补发生成操作。移除节点或手动查到结果会撤销待执行的查询。权限失效、任务不存在和限流不触发补查。
