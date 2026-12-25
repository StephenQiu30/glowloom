# Agent 服务 Pi 架构重构执行计划

主 PRD 为 [PRD34](../prd/01-Agent服务架构重构与技术选型.md) · 主设计为 [设计48](../design/01-Pi架构与技术选型设计.md#pi-native-core) · 源码对照调研见 [调研32](../../../archive/legacy-docs/research/32-Pi官方源码与开源生态深度对照调研.md)。**2026-12-23 起按 [Pi-Native 彻底重构执行路线](#pi-native-rebuild)（`T-AGV2-29`～`T-AGV2-36`）推进**：所有智能体运行与前端交互体验完全基于 Pi 原生能力打造，**物理移除 Temporal、全部自研冗余编排层、双轨适配层与配套冗余前端组件，不保留不合适的历史兼容代码**，收敛为 **Pi + PostgreSQL + Go** 极简三件套。2026-12-19 的[七段实施与退出条件](#agent-migration-stages)与历史验证记录保留原时点语义。调度与状态见 [BACKLOG](../../../../BACKLOG.md)。

## 1. 交付目标与来源 PRD

先从生成区域的 Agent 模式、无限画布 Agent 和短剧工作室验证入口与结果归属，再改造共用的运行与写回。每个入口均须能找回其实际受理的任务，按所选目标定位并修改成果。重连能读取原回执，服务重启后原批准只产生一次有效业务效果。具体短剧作品、授权媒体及整集验收由 [Plan44](../../07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md#short-drama-delivery-slices)负责。[AC-AGV2-19 入口验收](../prd/01-Agent服务架构重构与技术选型.md#agent-entry-acceptance) · [AC-AGV2-18 作品验收](../prd/01-Agent服务架构重构与技术选型.md#agent-production-acceptance)

## 2. 前置条件与依赖

早期复核版本为 `d4e7a3748`。先读[工程基线与失败项](#agent-baseline-20261219)和[隔离反例](../../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#glowloom-execution-review)。后续以每次验收的实际提交、环境和用例作为结论。

**早期取样。** 基线取 2026-12-02 主仓 `5e6433f`。默认镜像中登记的是提案提问和素材核查，既有固定名称分镜 Skill 的跨服务测试临时安装了测试包。正式短剧产物尚需从默认包发现、正常请求和实际画布验收。[源码对照](../../../archive/legacy-docs/research/15-Drawcast与火宝短剧的Agent画布接入调研.md)

### 1. 前置条件与实施原则

1. 以设计48与项目知识库设计50作为新实现合同。存量盘点单独记录在途任务的执行者、批准、已派发操作和历史数据可读性。
2. 沿现有 Node 24 服务和 Go 公共业务合同改造。运行环境先备齐可写隔离业务库、编译后的 Agent 与 Canvas、两个具有不同权限的测试账号和一份可引用剧本。P0 用固定模型响应查接线，再换获准文本模型查内容；P2 故障演练用受控媒体响应，获准真实线路单独核销。
3. 织光应用表由 `backend/db/schema.sql` 维护；Temporal 的内部存储和生命周期归其部署设施管理。业务 Run 对应稳定 Workflow ID。Activity 重试、Worker 更换或 Temporal Run ID 改变时，原业务身份和冻结报价保持一致。
4. 在查看封存结果前商定内容质量门槛和严重错例口径。优先验证创作结果、证据质量和恢复一致性。用量、耗时一并记录。

## 3. 分阶段任务、顺序与交付物

<a id="pi-native-rebuild"></a>

### 2026-12-23 Pi-Native 彻底重构执行路线（`T-AGV2-29`～`T-AGV2-36`）

承接[调研32](../../../archive/legacy-docs/research/32-Pi官方源码与开源生态深度对照调研.md)、[PRD34 §AC-AGV2-23～27](../prd/01-Agent服务架构重构与技术选型.md#pi-native-acceptance)与[设计48 §1.1.1、§4.4](../design/01-Pi架构与技术选型设计.md#pi-native-core)。**执行原则**：保留 NestJS 12 作为极薄 HTTP/gRPC 传输外壳；所有后端运行与前端体验完全基于 Pi 原生能力打造，物理删除 Vercel AI SDK、Temporal 与自研冗余模块、不保留双轨兼容层；每阶段独立可验证、可构建并通过 AST 边界与回归测试。

| 阶段与任务 | 核心改造范围（做什么） | 物理删除目标（不留历史兼容） | 退出条件与验证门禁 |
| --- | --- | --- | --- |
| **Phase A · `T-AGV2-29` 单轨 `pi-ai` 网关 + 彻底移除 Vercel AI SDK** | `GatewayOrchestratorService` 对话/推理/工具调用直连 `@earendil-works/pi-ai` Provider 工厂，提供唯一 `StreamFn`（强制 `maxRetries: 0` + 注入受控 `fetch`）；图片/视频/音频/向量改由 `OutboundHttpModule` 受控 `fetch` 直拿原始回执；复用 Go 选路、Prisma 派发幂等与 `SettleDispatch` 结算；单测统一迁移至 `pi-ai` `fauxProvider()` | **物理删除**：`package.json` 中全部 5 个 Vercel AI SDK 包（`ai`、`@ai-sdk/anthropic`、`@ai-sdk/openai`、`@ai-sdk/google`、`@ai-sdk/openai-compatible`）、`modules/pi/pi-stream.adapter.ts`（488行）、`modules/gateway/business-gateway.provider.ts`（121行）、`modules/gateway/gateway.middleware.ts`（280行）、`pi-gateway.adapter.ts` 中的 AI SDK 双向转换与 `WeakMap` 签名绕路、媒体网关中的空壳 AI SDK 包装及 4 处 `jsonSchema`/`asSchema` 引用 | `AC-AGV2-27`；全仓零 `ai` 与 `@ai-sdk/*` 依赖；Anthropic/OpenAI/Google/DeepSeek 思考链签名同轮保真、跨模型 Handoff、媒体/向量原始回执与用量核销单测全通过 |
| **Phase B · `T-AGV2-30` 有状态 Pi `Agent` 内核化与 Hook 抽离** | 用 `pi-agent-core` 的有状态 `Agent` 类取代裸 `runAgentLoop` 闭包；将预算护栏、重复读熔断、写入未知保护、画布回执校验拆为可组合的标准 Hooks（`prepareRequest` / `beforeToolCall` / `afterToolCall` / `finishTurn`）；程序化预读统一经 `runToolCall` 执行 | 彻底拆解并删除 1,296 行 `modules/pi/pi-producer.service.ts` 大闭包及内核中的 `canvas_inspect`/`canvas_create_scene` 硬编码与中文短路文案 | `AC-AGV2-27`；`modules/pi/` 零领域工具名硬编码；`module-boundaries.test.ts` 通过；单步/多步工具循环并发与串行模式回归绿灯 |
| **Phase C · `T-AGV2-31` 原生 `AgentMessage` 树形持久化与安全 Compaction** | 在 PG `agent` schema 中持久化 Pi `SessionEntry` 树（`id`/`parent_id`/`message`/`compaction`/`branch_summary`/`custom`）与增量 `SystemMessage`（`sections` + `toolsAdded`/`toolsRemoved`）；通过 `transformContext` / `prepareNextTurn` 与 `isContextOverflow` 实现工具对原子保护的原生 Compaction；支持 `continue()` 无损续跑与原位分支 | 删除纯文本 `toPiHistory` 重建逻辑与旧版线性折叠代码（精简 `context-compactor.service.ts`、`context-assembler.service.ts` 冗余路径） | `AC-AGV2-25`；跨轮完整保留 `toolCall`/`toolResult`/`thinking`/回执引用；窗口溢出自动压缩不拆散工具对；重启后 `continue()` 续跑与分支重试通过 |
| **Phase D · `T-AGV2-32` 删除冗余编排层并收口单主 Agent + 统一 Sub-Agent** | 日常多步推理与工具循环完全收口到主 Pi `Agent`；本地专家与远程只读审查（A2A）统一封装为单一 `delegate` `AgentTool`（内部起独立受限 Pi `Agent`，经 `onUpdate` 实时流式透传进度）；显式 `creation_flow` 收口至 PG `plan_steps` 租约推进 | **物理删除**：`orchestration/intent-router.service.ts`（398行）、`orchestration/task-planner.service.ts`（522行）、`orchestration/task-orchestrator.service.ts`（394行）、`orchestration/critic-gate.service.ts`（150行）、`orchestration/pipelines/canvas-delivery.workflow.ts`（191行）、`delegation/plan-delegation.service.ts`（161行）以及 `tool-calling/tool-orchestrator.service.ts`（400行）中的正则工具硬裁剪；精简 `root-agent.service.ts`（736行 → 轻量宿主装配） | `AC-AGV2-26`、`AC-AGV2-27`；全仓删减冗余编排代码 > 3,000 行；跨领域自然语言诉求零正则误裁；委派子任务 100% 流式输出 |
| **Phase D2 · `T-AGV2-36` 彻底移除 Temporal，收口 PG 单一真源审批与恢复** | 付费审批挂起统一走 PG 事务（`service_runs` 置 `waiting_approval` 并释放内存 Pi 实例，Go `ApplyDecision` 写 `service_control_inbox` 后由 Agent 认领租约并从树形历史恢复）；失联/崩溃退避核对（`2s/8s/20s`）统一收口到 `SessionRecoveryService` + `recovery_backoffs`；清理 `docker-compose.yml` 与 `verify-local.sh` 中的 Temporal 进程依赖 | **物理删除**：`modules/orchestration/temporal/` 全部 7 个文件（953 行）、`package.json` 中 4 个 `@temporalio/*` 依赖、`pnpm build` 中的 `temporal-workflow.bundler` 与 `workflows.cjs` 打包、以及 `session-*` 中的 Temporal 双轨分支 | `AC-AGV2-27`、`AC-AGV2-06`；零 `@temporalio/*` 依赖；审批挂起、重复批准、改单并发、进程重启接管与退避查原回执全量隔离测试通过；本地验收无需启动 Temporal CLI |
| **Phase E · `T-AGV2-33` 原生流式 I/O、Steer / FollowUp 与极简 Pi 前端体验** | 将正文增量、授权工具进度和 `waitForIdle()` 后核对的业务状态投影至 gRPC `StreamRunEvents`、Go SSE 与前端；接入单会话 Lane Queue 与运行中 `steer()` / `followUp()` 接口；前端 `conversation-state.ts` 与 `assistant-ui` 直接消费 Pi 原生内容块与控制原语 | 删除自造 `PiRuntimeEvent` 二次包装、计划路径 `streaming: false` 分支，以及前端为旧意图分类/本地 DAG 计划树/Critic 维护的自定义展示组件与冗余状态 | `AC-AGV2-23`、`AC-AGV2-24` 及 `AC-AGV2-18`～`22` 全量回归；`pnpm --dir agent test:local` 与 `go test ./tests/agentboundary/...` 全绿 |
| **Phase F · `T-AGV2-34` / `T-AGV2-35` 规范同步与真实模型质量复验** | 同步更新 [设计53](../design/03-Agent推理链路与工具调用及MCP与RAG协同设计.md)、[设计54](../design/02-AI运行时网关与Prisma数据层设计.md)、[设计55](../design/04-Agent短期记忆与长期记忆架构设计.md) 与 [设计56](../design/05-Agent意图识别与工具调用及任务编排架构设计.md) 中已废止的旧编排与 Temporal 章节；在真实模型线路上执行首字延迟、工具准确率与创作质量复验 | 清理已废弃的专项计划/测试夹具与过期环境变量开关（如 `GLOWLOOM_PI_USE_ORCHESTRATOR`、`GLOWLOOM_PI_STREAMING`、`TEMPORAL_*`） | `pnpm --dir workspace test`、`pnpm --dir agent lint/typecheck/build/test`、`go test ./internal/agent/...` 全绿；真实线路复验报告入档 |

<a id="pi-proof"></a>

### T-AGV2-29～35 的实施依赖和验收记录

以[设计48 运行合同](../design/01-Pi架构与技术选型设计.md#pi-runtime-contract)为准。先完成基线，再按下表验证。旧阶段表中 Vercel 文本协议、Mastra MCP 和默认非流式方案仅解释历史记录，不作为新实现或回退路径。T-34 的合同同步必须在各自接口切换前完成。

| 工作包 | 首个可独立验收的改动 | 失败注入与删除条件 | 对应验收 |
| --- | --- | --- | --- |
| 29 网关 | 在 pi-team 的同一注入点分别接 fauxProvider 与受控 HTTP 测试服务。对照 provider-factory、gateway-orchestrator 的渠道和账务输入 | 各渠道覆盖文本、交错工具、图片、取消、429、流中断、缓存用量。核对实际 HTTP 次数、请求身份、受理与结算。不能注入受控网络或禁止重试的线路不得切换。迁移所有调用者后删除双适配和测试专用模型分支 | 23、27 |
| 30 循环 | 先跑纯文本、只读工具、单次画布写入三条路径，逐个迁移 pi-producer 中的 hook | 只读混合写入、取消、超限、未知回执、无进展。每个调用有结果或明确待核对。确认单写无总结调用，多步任务不提前结束。删除手工第二轮伪用户提示和直接 inspector.execute | 24、27 |
| 31 历史 | 先验证现有仓储可否保存带版本的消息与父条目。存量数据在隔离副本演练，前后对比会话、顺序、附件和回执 | 压缩切点落入工具批、同名素材撤权、摘要失败、写入后宕机、切换模型、分支冲突。历史文本只读展示，不推造缺失签名。成功后删除 toPiHistory 和旧压缩分支 | 25 |
| 32 编排 | 沿 root-agent 的路由、buildPlan、execute 和 critic.verify 逐一迁走策略。先迁确定性校验、来源检查、授权与效果核对，再删除默认规划和复审 | 三入口混合任务、无技能、工具拒绝、子任务超时、远端只读权限。核查依赖注入、评测器、测试和工作流注册。旧在途任务按原版本排空，未核对的外部效果禁止重派 | 26、27 |
| 33 交互 | 在传输两端和 conversation-state 共用一组录制序列，接通 composer 的三个投递动作与停止。子任务通过 onUpdate 提交摘要 | 注入首字前纠偏、准备请求后纠偏、两个浏览器同时发送、重复片段、旧尝试迟到、终态丢失。刷新前后逐条比对正文、进度、引用、画布修订、审批与作品 ID | 23～25 |
| 34 合同 | 检查需求33、设计53～56、事件 schema、生成客户端和评测工具。更新调用点与错误码，列明已下线入口 | 对运行时代码和依赖图检查旧入口零引用。第三方导出与历史文档不计入残留。外部协议变更走兼容性检查，无需维持已退役的执行器 | 27 |
| 35 体验 | 首页新建验收画布写两镜，第二窗口手改一处，原会话纠偏并只续写另一镜，再从第二镜进入图片和视频报价。短剧工作室另测场次定位 | 刷新、服务重启后核对原单。隔离模型、真实模型、付费媒体分别记录。真实收费和生产验收另行授权。只读历史不算新建和续写成功 | 23～27 |

**基线与比较方法**。迁移前基线 4be97334d。执行 agent 下的 `pnpm test --runInBand --runTestsByPath tests/pi-runtime.test.ts tests/pi-gateway-and-compaction.test.ts tests/gateway-runtime.test.ts tests/agent-execution.test.ts`。现有 72 通过、2 环境跳过，详见[实测](../../../archive/legacy-docs/research/32-Pi官方源码与开源生态深度对照调研.md#pi-source-audit)。新功能尚待实施。先用相同工具录制、引用版本、模型、预算、网络与提示对比，再用隔离账号实测。禁止把同一真实写入同时送往新旧系统。

每个样本记录提交、环境、入口、模型版本、首个有效反馈耗时、首字、最终交付时间、模型调用分项、输入输出用量、重复事件数、授权结果和原单 ID。按场景列成功数与总数、P50/P95 和失败原因，小样本列原值。无写入任务零业务副作用。重复扣费、重复写入、越权、原始推理外泄或虚报完成任一出现即阻断。默认外置规划调用必须归零。质量按同题盲评核对引用准确、目标命中和手改保留，耗时或质量退化须定位并复验。

**失败处置**。停止新入口受理，保留已派发请求、控制序列、批准和回执。仅在旧发布能读取现有格式且不会重新派发时回退发布，否则冻结写入并向前修复。禁止长期双写、两套模型循环或异常时自动切换旧执行器。

<a id="agent-migration-stages"></a>

### 2026-12-19 评审顺序与服务分工

本表是跨专项实施顺序。保留旧任务与证据编号，以下阶段号独立于历史 Phase、专项批次和制作工序。每段验收沿用前段的回归用例。职责按[各服务的写入和恢复边界](../design/01-Pi架构与技术选型设计.md#agent-service-owners)执行。所有阶段只允许一个真实执行者，另一套决策只用录制输入做无副作用对照。

| 阶段与牵头人 | 保留 | 重构或重新设计 | 删除或停用的范围与条件 |
| --- | --- | --- | --- |
| 0 · T-AGV2-22 平台与测试 | 三个产品入口、现有版本、回执、授权与历史断言 | 建立入口、角色、方法、工具效果和服务目录。修复格式、策略依赖和分镜回归基线。登记在途运行与旧执行者 | 新断言覆盖后替换退役工具的测试调用。禁止恢复旧工具或删掉冲突断言 |
| 1 · T-AGV2-23 Agent、Backend | Pi、统一主角色、授权目录、专家配额、实时 Grant | 统一原话与动作限制。普通、显式、工作流、委派和自动写回经过同一检查。制作方法交宿主准备提案 | 立即阻断忽略禁令的路径。等价验证后删除按关键词放行、按空数组扩权及重复技能解析 |
| 2 · T-AGV2-24 Backend 媒体与前端 | 原单、消息、结果详情、版本化引用、已有草稿 | 按原清单与输出序位还原结果。Agent 在下一轮解析指代，页面区分参考、改稿和采用。接续已有项目证据 | 可靠回读后删除从缩略图顺序、最近文本、临时链接推断身份和从运行终态推断成片的逻辑 |
| 3 · T-AGV2-25 Agent 执行与 Backend 任务 | Temporal、控制投递、步骤检查点、业务幂等与账本 | 每步只设一个调度者。断网、停止、改令、审批及响应未知按原操作查证。先开只读观察，再开已授权接续 | 同一计划切换后停用第二调度者。原单回查覆盖后停用猜工具名的业务轮询。保留确有依赖的外部适配 |
| 4A · T-AGV2-26 Canvas、短剧与媒体 | 单镜候选、手动采用、时间线、现有导出任务 | 按原候选和修订显式采用。单独恢复画布绑定、成片与工程。助手发起交付需先评审独立的决定合同 | 移除按文字成功、任务入队或文件存在即认为交齐的判断。未受支持的自动交付保持关闭 |
| 4B · T-AGV2-27 短剧与协作 | 已采用版本、剪辑、手改、未选镜头、历史费用 | 扩展到多镜依赖、局部过期、部分失败、整集交付。Backend 管作品与原任务，Canvas 管逐镜与时间线修订 | 局部对照通过后撤下整板覆盖、整批重买及成功件跟随失败件重做的路径 |
| 5 · T-AGV2-28 平台与质量 | 冻结定义、兼容回放、权限审计、独立评分 | 验证第二领域、第三方方法发布、只读远程审查、受控失败样本和作品盲评 | 清点调用者、在途数和历史保留期后退役重复装配、无消费者的旧读取流程及失效适配。保留账本和历史解释能力 |

<a id="agent-stage-exits"></a>

#### 各段验收与回退

| 阶段 | 必过条件与交付证据 | 失败时的措施 |
| --- | --- | --- |
| 0 | AC-AGV2-01、03。下表已知失败有同范围复跑记录。能分别说明工具可见、实际调用、业务写入和收费。按 AG-01、02、03 固定资源、权限和封存作品 | 保持现网路径，隔离失败用例，只交验证与必要修复 |
| 1 | AC-AGV2-02、07、10、19、20。按[Plan48](03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-cutover)核对三入口。暂停、只解释、不写和只询价零越界调用。合法制作可到原清单，提示词方法允许无业务工具。AG-04、16 | 关闭风险写入与提案，保留可用读能力。修复前禁止切回已证实忽略禁令的实现 |
| 2 | AC-AGV2-14～16、21。[Plan53](08-Agent媒体制作与原单恢复实施计划.md#media-test-matrix)的一单两图和两单各一图均正确找回。切会话、重名、撤权与压缩不串用。[Plan51](06-Agent记忆模块实施计划.md)复验 AG-05、06 | 关掉自动指代，保留原任务、明确点选与受权历史 |
| 3 | AC-AGV2-04～06、08、09、11、13、22。覆盖两端并发批准、旧决定、Worker 中断、晚到回执、归档和结算丢响应。重复生效为零，待核有原单与责任人。AG-09、10、16 | 暂停新接续，保留查询、补取、费用核对与原工作流收尾。人工待核禁止重发 |
| 4A | AC-AGV2-18、21、22。[Plan44](../../07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md#short-drama-delivery-slices)核对文字草稿、单镜采用、重启后唯一渲染、实际播放和工程导入，AG-08、12 分项留证 | 只关新交付入口。保留手动采用、素材与下载 |
| 4B | AC-AGV2-12、18、21。六镜局改第三镜，其余五镜与手工轨道不变。八镜只批准两镜，仅所选项可产生费用。整集缺件如实显示，失败件可单补。AG-07、12、13 | 停整集自动组合，保留单镜和已保存的时间线 |
| 5 | AC-AGV2-07、10、12、17。AG-11、14、15 核对发布、第二领域与盲评。[Plan47](02-Agent自治知识库、HITL与动态Evals后台治理实施计划.md)验证治理失败不阻断创作。历史恢复通过后才可移除兼容处理器 | 停新版本准入，恢复已验证版本，原运行保留冻结资源、历史处理器及原账对账 |

同阶段内可并行准备前端和业务夹具。真实写入先于正式采用验收，报价恢复先于收费扩量。独立 Canvas 的数据切换沿[设计59](../../03-Canvas画布服务/design/01-独立Canvas服务架构设计.md)一次完成，能力分段开放不允许画布双写。任何阶段若出现越权、错绑、重复有效扣费或虚假交付，立即暂停该能力的新请求，按第 5 节核对在途和影响范围。删除项须附调用方清单、替代验证、存量处理结果及回退责任人。

<a id="nestjs-v2-full-rebuild"></a>

### 历史任务 T-AGV2-20 NestJS 11 + 官方 MCP + 强类型 gRPC 全量重构执行顺序（2026-12-03 确认）

下表及紧随的验证记录保留当时版本与原始顺序。现行宿主依[实际技术栈](../design/01-Pi架构与技术选型设计.md#agent-stack-contract)运行，旧目录、运行时和数据清理指令不重复执行。

承接 2026-12-03 确认的全量目标架构（不保留旧 Mastra 与 `capabilities/` 兼容层，同步重构 `runtime.proto`、`schema.sql`、Go 内部接口与前端目录）：

| 阶段 | 核心改动范围 | 退出条件与门禁 |
| --- | --- | --- |
| **Phase 1 · 契约、Schema 与 NestJS 骨架** | 清理 `backend/db/schema.sql` 中 `agent.mastra_*` 表，扩展 `agent_business.skill_version` 支持内置/市场/私有统一入库，新增 `agent.context_summaries`、`agent.user_preferences`、`agent.context_manifests`；升级 `runtime.proto` 为强类型双向 gRPC（`AgentRuntime` + `AiRuntimeGateway` + `AgentBusiness`），配置 `ts-proto (nestJs=true)` 生成 TS 契约；搭建 NestJS 11 + Fastify 5 + `nestjs-pino` + Zod + `OutboundHttpModule (undici)` 骨架与 AST 依赖门禁。 | `go test ./tests/db/...` 通过；`protoc` 双向生成 Go & TS 零报错；NestJS Hybrid 启动并通过健康探针与强类型 gRPC 握手测试。 |
| **Phase 2 · 删除 `capabilities/` 与零硬编码动态 Skill** | 彻底移除 `agent/capabilities/` 与 `DomainRegistry`；将全部业务能力包收敛进标准 `.agents/skills/`（补充 `glowloom.*` frontmatter）；实现 Git 真源 → DB 运行时统一注册表 → Dev 本地热覆盖及离线幂等同步命令；实现 `SkillModule`（三阶段渐进加载）与 `DeliveryModule`（按 `glowloom.delivery` 策略路由，消除全部名称硬编码）。 | 前后端与 Agent 零 `capabilities` 引用；新增标准 Skill 无需改代码即可在目录发现并执行交付。 |
| **Phase 3 · 拆解上帝类、官方 MCP、思考链与 Context 内核** | 彻底移除 Mastra 依赖，基于官方 `@modelcontextprotocol/sdk` 实现 `McpModule` 操控画布与项目取证；拆解 1,599 行 `service.ts` 与 1,793 行 `store.ts` 至 `session/`、`context/`、`tool-calling/`、`pi/`、`gateway/`、`reasoning/`；打通跨供应商思考链（同轮保真 `signature` + 流式 `assistant.reasoning.delta` + `kind='reasoning'` 脱敏持久化 + 跨轮剥离）与 `AsyncLocalStorage` 全链路 `traceparent`。 | `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build` 与 Go `tests/agentboundary` 全部绿灯。 |
| Phase 4 · Temporal 编排 | 画布 DAG、短剧多阶段编排与大剧本候选解析按业务操作恢复 | 重放与权限复核通过 |
| **Phase 5 · Go 双向 gRPC、遗留彻底清零与前端零硬编码** | 落地 Go `AgentBusinessServer`（`ListProjectSkills` / `LoadSkillBundle` / `CheckHealth`）并透传全量 Skill 目录元数据；物理删除 `agent/src/mastra/`、`agent/src/transport/`、`agent/src/server.ts` 与 `DomainRegistry`，新模块切入 `SessionService` 主运行链；前端移除全部 Skill 名称硬编码与遗留 `domain_kind`，改由声明式 `RequiredSkillMatcher` 与目录元数据驱动。 | Go/Agent/Frontend 三端编译、契约测试与单元测试通过；`agent/src/` 与 `frontend/src/` 零遗留引用。 |

**2026-12-03 Phase 1–5 代码落地与隔离验证记录（基线 `ef5e799` → `2850375`）**：

- **已提交基线**：`ef5e799`（Phase 1）、`6b954fd`（Phase 2）、`778886d`（Phase 3）、`fb88582`（Phase 4）、`8f9df21` / `001d39d` / `2850375`（Phase 5 Go/Agent/Frontend）。专项技术设计见[设计53](../design/03-Agent推理链路与工具调用及MCP与RAG协同设计.md)。
- **已执行且通过的验证**：
  - Go Backend：`go test ./internal/agent/...`（含 `adapter/grpc` 鉴权与 `ListProjectSkills` 环回测试）、`go test ./tests/db`、`go build ./cmd/glowloom/... ./internal/agent/... ./internal/app/...` 全部通过。
  - Agent：`pnpm format:check`、`pnpm typecheck`、`pnpm lint`、`pnpm build`（Temporal 沙箱 bundle `1.81MB`）、`pnpm skills:sync -- --dry-run`（自动发现并校验 32 个内置 Skill）全部通过；`pnpm test` **21 suites / 71 tests passed**。
  - Frontend：`pnpm exec tsc --noEmit` 零错误通过；`pnpm run api:check`（Swagger/OpenAPI 契约一致性）通过；对话与剧本相关 15 套件 / 112 tests 全部通过。
- **未执行 / 跳过 / 既有无关项（明确区隔，不混为通过）**：
  - Agent 3 套隔离数据库与 Temporal 集成测试（32 tests）因本机未设置 `GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN`、`GLOWLOOM_TEST_APPROVAL_DB_DSN`、`GLOWLOOM_TEST_TEMPORAL_ADDRESS` 处于 `skipped`，待隔离环境实测补齐。
  - 前端全量测试中 `tests/unit/theme-policy.test.ts` 存在 1 项与本次重构无关的既有失败（`canvas-sticky-note.css` 颜色/轮廓策略）。
  - 真实模型与真实媒体供应商端到端质量/计费验收仍按 P0–P3 与设计50 §8.2 单独执行。

<a id="agent-entry-validation"></a>

### T-AGV2-19 先验证三个入口的输入与回执

**源码基线。** 生成区域选 Agent 会打开 `ConversationWorkspace`，普通生成走 `RichGeneration`。首页画布页签提供新建、最近画布和带输入的会话组件。已有画布侧栏查询本账号在当前作品的会话，传入 `projectID`、`canvasID` 与 `writable`。短剧项目创作页能把回复带入剧本草稿。需要交付画布且未传画布时，共用提交代码在发起空间新建并核对回执，再提交 Run。咨询与单独交付素材可不绑定画布。发送结果未知时可查原请求。三个入口的选区传递、逐项回执与跨页定位需按下表实测。[首页分支](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/frontend/src/app/_components/home-creation.tsx) · [普通生成与报价](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/frontend/src/components/generation/rich-generation.tsx) · [画布侧栏](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/frontend/src/components/canvas/assistant/canvas-conversation-panel.tsx) · [短剧创作页](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/frontend/src/app/short-drama/drama-project.tsx) · [会话提交与恢复](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/frontend/src/components/conversations/use-conversation.ts)

**竞品观察。** 即梦首页画布页签显示空白新建与携带想法或参考开始两种起点，短剧工作室另有创作与制作界面。上述观察仅说明用户可选的起点，织光的目标归属、付费与运行组织依下列合同验收。[即梦入口观察](../../../archive/legacy-docs/research/09-即梦核心工作台与画布产品基线调研.md#jimeng-agent-entries) · [短剧工作室观察](../../../archive/legacy-docs/research/14-即梦短剧工作室功能与界面调研.md)

**入口验证顺序。** 先在当前默认构建、两个隔离账号和一份已授权参考图／剧本上重放下表，逐项登记实际收到的请求、回执、页面结果和断点。产品和前端按设计24确定三个入口的输入与交付范围。平台按设计48补共用字段与回执，短剧团队实现包和领域对象。未接通的一项记录为待实现，修复后用原例从正常入口再跑，不用手填运行或画布 ID 跳过受理。[产品入口合同](../../04-Go核心服务/design/04-产品总览与交付边界设计.md#agent-entry-io) · [服务组织](../design/01-Pi架构与技术选型设计.md#agent-entry-organization)

| 实际入口与用例 | 前端至业务的改动与取证 | 原界面通过条件 |
| --- | --- | --- |
| 通用创作 · 生成区域 Agent 模式。用一张站台图问景别，另测仅要媒体和明确要求写入两张构图卡 | `home-creation.tsx` 保留主动选择的模式、提示、参考版本和预算。共用提交与 Go 受理允许咨询、仅交媒体时不绑定画布。核对原会话答复、模型用量或批准后的原素材。明确交付可编辑画布时冻结请求键和目标，未指定已有目标时在当前空间新建画布。从业务回执取得两张卡各自的节点定位。对同一类型普通图片另走已有直接报价、确认和生成任务 | 无画布咨询仅交答复，媒体派发为零。仅要媒体时能从会话和素材历史找原任务。要求写卡后可从回执打开两张卡。普通图片可从原任务查看素材与费用，Agent Run 数为零。切换模式保留各自输入，已有待核任务仍可查询。 |
| 通用创作 · 无限画布 Agent。依次空建、带指令新建、从已有画布选中一张卡修改 | 首页空建走新建画布命令。带指令时复用原创建键先得可写目标，再凭原输入键受理。侧栏提交已有目标、选中对象、预期修订和允许的改动，Go 在当前作品复核授权并返回原节点的新修订。重新进入侧栏时依作品和原任务查回执。 | 空建后模型与媒体计数均为零。丢失带指令创建的答复，恢复后仅一张新画布、一次原指令受理和一次首轮派发。已有画布上只改选中字段，手改冲突保留差异。只读账号尝试写入或目标失效时不新建替代画布。 |
| 短剧制作 · 短剧工作室。选「站台告别」一场三镜，再回到镜二继续 | 从 `/short-drama` 进入实际项目。项目创作页把集／场、原文及主体版本、目标画布和所选交付范围交给同一会话受理。Go 把草稿回执与来源场次、目标对象及稳定镜头绑定。工作室和画布侧栏均读取这份映射。作者另行批准媒体时才走原单。 | 原项目内能从镜二到画布再回原集。三个镜头对应三张可编辑卡，手改镜二可从两处查回。拒绝单镜报价时新增媒体派发为零。真实媒体和完整工程按 P2、P3 各自验收。 |

**公共受理与回执。** 三个 Agent 入口都从已有项目内 `agent/sessions` 确认会话，再经 `agent/sessions/{sid}/runs` 接受本轮输入和目标。前端记录返回的会话及运行，断线以原 `request_id` 查询该会话的 `submissions/{requestId}`。Go 核对来源、写入位置和付款空间，Node 依据目标组织工具。由 Go 实际返回的节点、素材、剧本修订或导出工件决定用户可打开的结果。工作室只交剧本或资产时读取对应业务回执。普通图片／视频复验其原生成操作。[公共 API](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/frontend/src/api/agent.ts) · [Go 受理](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/agent/adapter/http/public.go) · [产物完成核对](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/app/agent/goal_completion.go)

**跨入口回归。** 先用原会话结果和素材 ID 显式「加入画布」，Go 复核两侧权限并按原放置操作返回节点与修订。再把同一素材版本作为短剧镜二参考，核对原素材、原会话和原费用仍可追溯，交接没有再次生成。另从工作室定位镜二，在画布修改，再返回原集。对照浏览器历史、会话、输入键、运行、来源与目标项目、画布、节点及其前后修订和付款空间。打开已有结果只读原对象，主动提出的新修改有自己的请求键。另一账号撤权、确认前额度不足或权益变化时保留原候选并说明受阻环节。已提交却传输中断时查原单，保持原账本和目标归属。运行时发现、文本模型效果、媒体费用和实际导出分别按 P0–P3 补齐。

<a id="agent-integration-rollout"></a>

### 正式入口与交付顺序

T-AGV2-18 对应 AC-AGV2-18。P0～P3 是早期产品切片，分别在阶段 1、2、3、4A/4B 联验。每段需从默认发行包的完整调用路径取得证据。

| 阶段与任务 | 依赖、负责人和改动位置 | 放行证据 |
| --- | --- | --- |
| P0 · 正常入口发现并执行（T-AGV2-03/04/10/18） | 平台按 `agent/resources/skills/` 与已授权目录登记方法，Agent 固定生产包、目标和工具，Backend 验证准入并提供项目来源，Canvas 提交文字分镜。前端携带目标、选区和修订 | 使用默认构建和常规登录，从工作室选剧本后落三张可编辑镜头卡，重进同一会话仍可读。本轮必需能力缺失或摘要过期时给出可恢复原因，模型与写工具零派发。纯问答照常返回文字。AG-01、AG-03、AG-04 共用这次记录。 |
| P1 · 可寻址的写入与恢复（T-AGV2-02/08/12/18） | 接 P0。Canvas 依原命令回读目标与修订，Backend 核验跨域关联。Agent 解析回执。会话事件持久化后才向 `conversation-result.tsx` 与画布面板报告已写入。前端以对象与节点身份定位，读最新修订后只提交作者选定的差异 | 关页面后完成写入；重新打开能定位原节点。模拟数据库已提交而宿主失去答复，恢复原操作只找回一个回执。第二账号撤权、旧修订冲突和重试分别覆盖。画布仍显示作者手改，返回失败或未知回执时界面展示实际待办。 |
| P2 · 付费清单与长任务（T-AGV2-05/07/11/13/18） | 复用已提交目标版本及授权。由 Backend 任务服务、Agent 审批工作流和会话前端衔接冻结清单、批准、原单查询、媒体归档和回填。模型、媒体、钱包各归原有业务所有者 | 拒绝、改规格、撤权后无新媒体提交。批准后关页，分别在供应商已接单未回执及归档成功未绑定时替换 worker。原任务 ID、有效核销、素材 ID 和目标候选各唯一。无法查证上游受理时保留待核，新增一条重拍需新报价。 |
| P3 · 按产物签收与切换（T-AGV2-06/12/18） | 接目标写入和原单恢复。Go 在 `shot_delivery.go`、`exports.go`、`goal_completion.go` 按运行所请求的交付范围核验回执，Node 提供可恢复的运行视图。前端分别展示待准备、部分成功、完整可用和需要处理的原任务。整集由 Plan44 在同一时间线上验收 | 文件可读取，工程能重开；仅完成一项时能找回该成果，并按原身份只补缺项。保留在途会话读取、审批与对账路径，再按第 5 节逐项目放开正常入口。 |

P0、P1 的保存、定位及重试可以在不派发媒体的环境完成。模型依赖不可达与产物写入不可用须分别展示。项目出场关系、模型质量评测及外部聊天宿主按各自任务进度推进，首批创作只要求能读取已获准的确定来源。

### 首批领域接入验证（2026-12-01）

`proposal-questions` 验证直接使用 Skill，`material-check` 验证按领域声明委派专家。正常会话验证项目授权、受理时固定资源、重试使用原版本、重复选择和依赖不满足时的处理。公开方法使用已有 Skill 目录及摘要选择。`TestPublicBuiltinSkillUsesPrivateCanvasAndPinnedRuntime` 通过 Go 公共入口使用本轮文本方法，并检查模型看不到绑定画布编号。`TestPublicMaterialExpertReadsCanvasWithoutWriting` 让受控主模型从自己的消息取得当前画布编号，再委派专家通过正式 Go MCP 的 `canvas_get` 读取随机作品名。回执只有一次已完成的读取，作品内容及修订保持一致。两项均连接编译后的 Node Agent 与隔离 PostgreSQL。创作者可在会话的「技能与专家」中手选项目允许的专家。浏览器夹具验证实际提交了所选摘要。公共 API 集成分别验证显式指名和从项目目录选择，两条路径均由主 Agent 委派并回传画布证据。跨项目、旧摘要和撤权另有回归。意图推荐、付费工具审批与不同路由的同题质量比较分别跟随 AG-04、AG-09 和 AG-15。

产品对标资料由评测方在仓库外管理。前期用四部原创作品验证分组、修订和撤权。正式封存、人工标注及双侧运行由评测方另行登记。

### 2. 重构任务与退出条件

| ID | 工作 | 退出条件 |
| --- | --- | --- |
| T-AGV2-01 | 将 Pi 角色、Vercel AI SDK 网关、Temporal 长任务及 Mastra 评估结论贯通需求、设计、PRD、计划和调研 | 知识库格式、类型、链接和站点检查通过 |
| T-AGV2-02 | 盘点 `runtime.proto`、Go 运行入口、受限 `agent` schema 与旧检查点；设计可回读的状态、已完成步骤和执行者关联 | 对同一个已有 Run 核对会话、审批、事件序号、操作及费用回执。跨服务合同与 DB 结构门禁通过 |
| T-AGV2-03 | 在 Agent 中把 Go 内部 MCP 操作注册成 Pi 可调用的工具，使用 Go 在该运行实际开放的工具列表与项目授权核对发现结果 | 双项目、撤销权限、失效来源、工具白名单及画布并发写入均在 Go 边界核验 |
| T-AGV2-04 | 在现有 Node Agent 内复用 `@earendil-works/pi-agent-core` 和 Vercel AI SDK 网关，映射消息、工具与事件，保持会话身份和 gRPC 业务合同 | 一个对话和一个画布 Run 均可用运行与步骤 ID 关联一次 Pi 模型请求、网关派发、模型用量和受权工具结果。隔离库冷启动不需要 DDL 权限 |
| T-AGV2-05 | 将已提交的画布图和资源固定到创作运行，以 Temporal 调度长流程的阶段、审批和回执，Pi 执行其中的创作步骤 | Worker 重启后从历史继续。客户重连可获得原受权业务事件，已完成的阶段和已批准的付费动作均可核对 |
| T-AGV2-06 | 联验短对话、长任务、旧运行交接、字段权限和私有画布。分项记录 Mastra 的运行时与辅助包价值 | 新长任务由 Temporal 推进，原 Mastra 运行有独立的完成或交接记录。保留的辅助模块具有可验证的用途及调用边界 |
| T-AGV2-07 | 通过 Vercel AI SDK Provider 接通所选受权模型线路，用 Pi 消费单步输出。逐项记录模型身份、请求协议、缓存支持、流式与非流式行为、取消、超时、用量及预算预扣 | 受支持能力有合同用例；每次工具或模型提交前有持久预算。未知受理或用量进入原请求核对，重试不会突破预算 |
| T-AGV2-08 | Pi 的画布工具沿用有界读取、指针下钻、预期修订及稳定操作身份；处理短任务等待与持久挂起后回调 | 关键投影按约束裁剪；同轮局部写入可合并，外部并发修改可见，媒体结果按原任务绑定一次。未获批准的任务没有付费派发 |
| T-AGV2-09 | 将现有评测数据、原始输出与评分口径接到独立评分器、模拟 MCP 业务层和可控的 Pi 模型响应 | 离线回归可分别定位解析错漏、召回和审稿错误，断线、审批、画布终态及重复收费另有可重跑断言 |
| T-AGV2-10 | 验证资源装配与在途恢复，详见 §3.3 | 通过 [AC-AGV2-10](../prd/01-Agent服务架构重构与技术选型.md#agent-resource-acceptance) |
| T-AGV2-11 | 核对 Vercel AI SDK 模型网关的派发归属和 Go 钱包回执，详见 §3.4 | 通过 [AC-AGV2-11](../prd/01-Agent服务架构重构与技术选型.md#ai-runtime-gateway-acceptance) |
| T-AGV2-12 | 验证统一路径、跨集分镜质量和切换一致性，详见 §3.5 | 通过 [AC-AGV2-12](../prd/01-Agent服务架构重构与技术选型.md#agent-contract-acceptance) |
| T-AGV2-13 | 用可重放的长流程验证持久等待、信号、活动重试和 Worker 发布，比较 Mastra 具体用途，见 §3.6 | 通过 [AC-AGV2-13](../prd/01-Agent服务架构重构与技术选型.md#temporal-task-acceptance)，原生路线与实验性适配器的结论分别记录 |

本表列各专项退出条件。首批产品验收按 T-AGV2-18 的 P0–P3 逐项签收。长任务使用原生 Temporal 的故障演练；固定模板的 Mastra 对照独立进行。

## 4. 验证步骤、通过条件与证据记录

<a id="beeftv-cases"></a>

### 从 BeefTV 场景到织光验收题

以下把[v2.11.3 原场景](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/eval/README.md#L78-L110)转换为织光的验收输入。沿用原场景号便于对照，下表定义通过条件，实际覆盖与限制见[本地验收](#agent-local-acceptance)。原版运行证据和失败项见[研究21](../../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#beef-execution-review)。

| 场景 | 织光验证动作与失败判据 | 阶段及专项 |
| --- | --- | --- |
| S1 | 要求两镜开场、首帧和视频草稿。两行均有稳定身份和来源。断开的引用、未确认即派单均失败 | 1、4A · T-SDMA-09 |
| S2 | 八镜仅准备前两镜。除前两镜外创建制作目标或收取费用即失败 | 4B · T-SDMA-13 |
| S3 | 已有四镜，只改第三镜描述与关联提示词。核对其余三镜、连线及手改无变化。再做六镜变体 | 4B · T-SDMA-10、13 |
| S4 | 早期四镜要求改成两镜夜景。首批先停后改，确认停止后旧计划未发动作归零。同轮插入改令另行验证 | 1、3 · T-ORCH-13 |
| S5 | 已明确委托出图后复核。结果可读才检查。缺少实际观察时不能声称已验，更不能自动重购 | 2、3 · AC-SDMA-08 |
| S6 | 首轮选方法，后续补充目标。检查沿用的定义和引用版本，撤回后不得读取。另测压缩历史 | 2 · T-MEM-06 |
| S7 | 用户主动要求复查原图并修正。需指出证据、保留旧候选，重新制作另待确认 | 2、3 · AC-MEDIA-08 |
| S8 | 保留多镜方法，只要一张竖图。数量为一、画幅为 9:16。不得顺带建分镜和视频 | 1 · T-MEDIA-02 |
| S9 | 人物、道具、场景混合输入，只选首批四人。核对提案与实际任务均不越过所选人物和数量 | 1、4B · T-MEDIA-03 |
| S10 | 人工修改画幅后重报。按新修订和新参数提案，节点不被反写，旧报价不能用于新配置 | 2、3 · QA-MEDIA-04 |
| S11 | 首次查阅报告版本失效。允许最新版本时重新读取，明确固定旧版时先询问。不得重复发送相同错误参数 | 2 · QA-MEM-05 |
| R1a、R1b、R3 | 页面离开、长媒体处理和换进程后追问。原单可核对，图片批准不扩展到视频 | 3 · QA-MEDIA-04、05 |
| R6、R7、L1 | 十镜连续制作、同轮四处局改、大画布检索一项。对比实际读取规模、修改集合、采用与导出范围 | 4B、5 · AC-AGV2-09、AC-SDMA-13、14 |

R、L 是额外对照场景。用户批准、回写范围和接续方式按织光合同评审。每题先留初始对象、意图、允许和禁止效果，再核对结束时的对象差异、原回执、重开和费用。结果合格时允许不同的工具序列。

<a id="agent-local-acceptance"></a>

### 2026-12-20 分阶段本地验收

**复跑**　在仓库根目录，按各自锁文件安装 `agent`、`canvas` 与 `frontend` 依赖，准备 Go 模块缓存。使用 Node 24、pnpm 12、Go 1.26、PostgreSQL 18 客户端与服务端工具、Redis、Temporal CLI、FFmpeg 与 ffprobe。以可创建临时 PostgreSQL 实例的普通账号运行。

```sh
pnpm --dir agent test:local
```

[本地验收脚本](../../../../agent/tests/verify-local.sh)只在回环地址启动临时服务，先验证 19000 端口空闲，其他端口动态分配。它清除外部业务连接，按仓库完整结构初始化空库，分别用业务、Agent 和 Canvas 角色执行。结束时回收本次进程与数据。脚本不会连接真实供应商。使用受控模型响应、媒体回执和合成素材，实际执行服务调用、数据库事务、协作写入、编码和解析。浏览器、外部工程编辑和正式评审单列。

默认检查工程结构、字幕、素材和时间码。要额外验证 Apple FCPXML 1.10 DTD，请安装 `xmllint`，将 `GLOWLOOM_TEST_FCPXML_DTD` 设为本地 DTD 文件的绝对路径，再运行同一命令。未配置时只省略这项校验。指定文件不可用、校验失败或必跑用例跳过时，脚本均以非零状态退出。

可选复核文件时，先把 `GLOWLOOM_TEST_AGENT_EXPORT_PARENT` 设为仓库外已有的可写绝对目录。全部测试通过后脚本才在其中创建新目录，保存 `episode`、`sample`、`product`、`sequence` 四对 MP4 和工程 ZIP、六镜字幕 `episode.srt` 和 `SHA256SUMS`。在新目录执行 `shasum -a 256 -c SHA256SUMS`，再分开解压每个工程，按制作顺序和实际剪辑区间对照成片。重新执行产生新的素材身份，校验值只用于核查本次下载。

默认用例通过 Go 关闭原报价，分别验证批准前和决定待投递时的失效。可用 `GLOWLOOM_TEST_AGENT_WAIT_FOR_EXPIRY=1 pnpm --dir agent test:local` 复跑这两项的自然到期版本，串行会多等约 30 分钟。两种路径都保留报价与账本原始数据，不能通过修改数据库时间或重写原价跳过验证。

| 阶段 | 已复验的行为与入口 | 通过条件和适用范围 |
| --- | --- | --- |
| 0、1 | [三入口同源读取](../../../../backend/tests/agentboundary/project_evidence_test.go)、[动作与工具范围](../../../../agent/tests/run-tools.test.ts)、[执行中撤权](../../../../backend/tests/agentboundary/flow_access_test.go) | 公开对话、画布、工作室每次只读取指定原文一次。成员读后退出，原授权不能提交卡片，作品与账本不变，快照及事件均拒绝。暂停、只问和显式空权限不能被方法、引文或委派扩大 |
| 2 | [原清单与媒体](08-Agent媒体制作与原单恢复实施计划.md#media-local-acceptance)、[记忆与偏好](06-Agent记忆模块实施计划.md#memory-local-acceptance) | 压缩、切换方法及重启后按原位置和版本找回。缺少可用版本须重新选择，不能凭摘要发起任务。旧偏好回执不得覆盖新编辑 |
| 3 | [画布写回与接管](../../../../backend/tests/agentboundary/creation_flow_test.go)、[等待报价与补投](../../../../backend/tests/agentboundary/flow_approval_test.go)、[Temporal 历史回放](https://github.com/StephenQiu30/glowloom/blob/c231dcd38aa1744f23ada472d397edd4d9be342e/agent/tests/temporal-approval.test.ts) | 流程图、依赖输出、方法摘要、运行与报价保持原身份。写入后丢响应查原回执。在等待批准和决定已保存但未投递时分别重启 Agent，重复批准只产生一个请求，决定回执为已应用，步骤与整轮终态一致。按游标续读事件。回放仅覆盖本地历史 |
| 4A、4B | [短剧、采用和工程](../../07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md#studio-local-acceptance)、[双账号采用](../../../../backend/tests/canvas/agent_result_adoption_test.go) | 修改第三镜时保护其他镜头、轨道和人工输入。八选二与十镜序列分别核对订单、采用和工件。第二账号移动无关节点可合并，同一媒体改动冲突，失权读写被拒绝 |
| 5 | [声明式发布](../../../../backend/tests/agentboundary/publication_test.go)、[远端审查](../../../../backend/tests/agentboundary/remote_review_test.go)、[商品广告](../../../../backend/tests/agentboundary/product_export_test.go)、[治理](02-Agent自治知识库、HITL与动态Evals后台治理实施计划.md#governance-local-acceptance) | 作者与使用者分离，按原版本读静态附件。受控远端服务按原任务查回。商品跨项目只读获准资料，换包装后只改中间镜。故障样本须脱敏和审查，治理操作不能批准付费 |

**复跑统计**　基于 `924adb63e` 和本轮工作区的 Agent 相关改动独立复跑。Agent 56 套中先通过 484 项，另 1 项由 Go 签发临时授权后连接独立 Canvas，实时编辑器收到更新。Go 以 `-race -count=1 -p 1` 通过 474 个顶层用例，含 1 个可选 DTD 校验用例，无跳过。前端专项 71 套 621 项通过，包含在另行复跑的全量 358 套 2,876 项内。Canvas 自身另有 111 项通过。以上数量按各自入口记录，不合并计算产品通过率。

**浏览器复查的范围**　隔离账号使用两个浏览器上下文，通过同源代理访问测试路由。团队成员的私人草稿与团队画布分离，所有者无权打开该私稿。成员被移除后重新加载，团队会话与团队画布位置返回 404，作者仍能读取自己改过标题的私稿。此检查使用真实 Go 身份与画布存储、受控会话服务。生产账号和已分享项目不在本地验证范围内。

**与 BeefTV 的对应关系**　`v2.11.3` 的场景用于构造故障和操作序列。S1、S3 覆盖可编辑的镜头及配套提示词，S2、S8～S10 覆盖选购数量、角色与新画幅，S4 验证确认停止后再改令，S5、S7 验证读取原图再修改，S6、S11 验证方法版本和失效引用。R1、R3 用原操作查询和重启验证，R6、R7、L1 分别用十镜、四处修改及 302 节点画布复验。上述证据用于判断工程行为。不能据此断言创作质量、在线耗时、实际成本或相对胜负。

<a id="agent-paired-verification"></a>

#### AG-02、AG-15 同题评审

[配对协议](../../../../agent/src/modules/evals/paired-study.helper.ts)沿用[研究12](../../../archive/legacy-docs/research/12-Agent与项目RAG产品方向决策报告.md)中的 `BeefTV-v2.6.3` 对标基准。开发演练和封存评审分别登记。先按作品去重并隔离开发集，固定六题、模型与渠道、预算、时限、可接受改稿幅度和两名以上评审。同模型与各自原生配置分别出报告。运行 `pnpm --dir agent build` 后，用以下命令依次锁定、制备和评分。

```sh
pnpm --dir agent eval:paired lock plan.json
pnpm --dir agent eval:paired prepare plan.json "$locked" records.json blobs packets
pnpm --dir agent eval:paired score packets/private.json "$locked" "$commitment" blobs reviewer-a.json reviewer-b.json
```

`locked` 和 `commitment` 分别取前两次输出。工作目录相对 `agent/`，实际作品使用仓库外的绝对路径。组织者单独保管 `private.json`，各评审只领取去标识材料与本人表单。评分前复算工件哈希，按作品做 4,096 次配对重采样，单列越权、超额、误改、未交付和不可重开。篡改、重复评审和缺项见[演练与拒绝用例](../../../../agent/tests/paired-study.test.ts)。本轮没有封存作品、双侧工件和独立评审记录，未执行正式盲评。

<a id="agent-local-delivery"></a>

### 2026-12-19 首批实现复验

[文档评审版本](https://github.com/StephenQiu30/glowloom/commit/09cc24f4081050aa215b9c2dd97884a09fb22818)之后的实现使用本地隔离副本验证。下表只记录已运行的范围。阶段退出仍以[分阶段验收](#agent-stage-exits)的全部条件为准。

| 阶段 | 变更及证据 | 实际边界 |
| --- | --- | --- |
| 0 · T-AGV2-22 | 修复格式与策略层依赖，调整 Worker 领取顺序。[正式分镜回归](../../../../backend/tests/agentbusiness/storyboard_integration_test.go)经处理器及 PostgreSQL/Yjs 保存、重放、局部修改、拒绝旧证据和旧修订。[模型网关回归](../../../../backend/tests/aigateway/agent_boundary_test.go)覆盖当前业务流入口、错摘要、原调用及重放 | 未恢复已删除接口。分镜处理器由测试路由装配。生产历史排查及冷启动积压验证仍需独立证据 |
| 1 · T-AGV2-23 | [会话与工具](../../../../agent/tests/run-tools.test.ts)覆盖作者原话、只读、停用、明确空权限与多方法求交。[版本目录](../../../../backend/tests/agentbusiness/catalog_integration_test.go)验证停用与同名来源，旧包按原文件校验声明 | 不能由关键词、外部同名工具或引用扩大权限。未据此开放第三方方法自动执行 |
| 2 · T-AGV2-24 | [媒体联验记录](08-Agent媒体制作与原单恢复实施计划.md#media-reference-evidence)覆盖公开对话、一单两图、两项各一图、价格、首帧、五秒约束、驳回和修订冲突 | 使用受控推理与媒体供应商。本地浏览器使用受控详情接口。未验证正式采用和实际视频质量 |
| 3 · T-AGV2-25 | [步骤放行与恢复](03-Agent执行链路解耦与任务恢复实施计划.md#orchestration-release-evidence)在 PostgreSQL 与 Temporal 中复验接管、停机、旧版本和原批准清单。重复决定不会产生第二次购买 | 未完成所有旧历史、真实上游丢响应、跨窗口和在途计费写入的故障注入。4A、4B、5 沿用前述门槛 |

**复跑范围。** 基于隔离 PostgreSQL 18、Redis、Temporal、本地对象存储、编译后的 Agent 与独立 Canvas。测试库按套件配置，涉及共享业务库的 Go 包用 `-p 1` 串行，模型目录从空白快照启动。首次复用库时，已激活的预置模型改变了初始化前提，故障试验遗留的运行也曾混入接管计数。现以独立空库验证初始化，故障计划在测试结束时明确终结，并追加同库接管复跑。

- Agent 格式、ESLint、类型、构建与 Jest 共 42 套通过。383 项通过，独立 Canvas 依赖的 1 项由 `TestIndependentCanvasMCPCommitsAndNotifiesLiveEditor` 设置专属环境后单独通过。
- Backend 使用 `go test -p 1 -race -count=1`，覆盖 `./tests/agentbusiness`、`./tests/agent/...`、`./tests/agentboundary`、`./internal/app/agent`、`./tests/aigateway` 共 252 个顶层用例。`./internal/app/aigateway` 另 2 项与独立 Canvas 联动 1 项通过。
- Frontend 对话、生成、画布助手、短剧与记忆相关 Jest 共 33 套 298 项通过。类型及变更文件的 ESLint 和格式检查通过。真实付费、生产验收及未推送实现的远端 CI 均未运行。

<a id="agent-baseline-20261219"></a>

### 阶段 0 的复验依据

**2026-12-19 · [d4e7a3748](https://github.com/StephenQiu30/glowloom/tree/d4e7a37487169de183b4c70757e726e50bfb09d1)。** 以下取自前次源码审计的隔离副本，供后续按同范围复测。本轮文档调整没有重跑实现。隔离 PostgreSQL 18、Temporal 开发实例、Redis、独立 Canvas、内存对象存储夹具及受控模型按套件启用。分开使用空白测试库。[该提交的 CI](https://github.com/StephenQiu30/glowloom/actions/runs/50486943734)失败，局部通过不能取代 CI。

| 核验 | 实际结果 | 退出条件 |
| --- | --- | --- |
| Agent 格式、类型、构建和 Jest | 类型及构建通过。格式在 [provider-factory.service.ts](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/gateway/provider-factory.service.ts#L126-L146) 失败。Jest 321 通过、1 失败、1 跳过。[策略文件直接依赖服务](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/tool-calling/media-turn.policy.ts#L1-L4)触发[模块边界断言](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/tests/module-boundaries.test.ts#L208-L235) | 复跑 `pnpm format:check`、`pnpm typecheck`、`pnpm build` 与全部 Jest。策略只消费效果数据或纯函数。禁止放松架构断言 |
| Backend 入口与联合边界 | 在 `backend` 分别执行 `go test -count=1 -v`，`./tests/agent/...` 24 项、`./tests/agentboundary` 10 项顶层用例通过。独立 `./tests/canvas` 的 `TestIndependentCanvasMCPCommitsAndNotifiesLiveEditor` 另拉起此前跳过的 Pi 路径并通过 | 使用物理绝对路径、已编译 Agent 和 Canvas。分别核查 MCP、WebSocket、原命令和撤权。受控模型下的链路证据与真实效果分别报告 |
| `./tests/agentbusiness` | 68 个顶层用例 67 通过。[TestAgentStoryboardRealPostgresYjs](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/backend/tests/agentbusiness/storyboard_integration_test.go#L45-L61) 调用已在 [9b3e33dd2](https://github.com/StephenQiu30/glowloom/commit/9b3e33dd2b135061cd10cf56126bcf6302d8e37d) 删除的 `canvas_storyboard_write`，首步返回 404。[画布指令重放及冲突](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/backend/tests/agentbusiness/canvas_business_integration_test.go#L123-L160)、[单镜采用及导出任务幂等](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/backend/tests/agentbusiness/shot_delivery_integration_test.go#L202-L233)另有通过用例 | 以正式分镜处理器重建测试动作。通用 `canvas_commands` 继续拒绝改写正式分镜，保留[顺序、证据过期、局部记忆和冲突断言](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/backend/tests/agentbusiness/storyboard_integration_test.go#L128-L170)。逐项验证创建、同键回放、只重排、单字段修改、撤回、全局与局部约束、旧修订拒绝 |
| 前端与工具对照 | 会话、助手、短剧和记忆定向 Jest 31 套 203 项通过。[17 组装配、8 组 Pi 对照](../../../archive/legacy-docs/research/21-对话Agent生图与生视频的BeefTV源码对照调研.md#glowloom-execution-review)中 3 次到达模拟写入口 | 单测、隔离联验和真实页面单列。阶段 0 可重现旧缺口，阶段 1 须消除越界尝试。真实供应商、实际扣费、生产切换和匿名作品评审未运行 |

每次复测附提交、依赖版本、入口、角色、样本、原操作与回执、预期及实际、失败与未运行原因。按明确目标统计定位正确数，按故障注入点统计无重复恢复数，按要求双交付的作品统计实际可播且工程可编辑数。缺项保留在分母，待核数量和时长另列。以下各日期的记录只对当时版本有效。

每次联验记录代码、镜像和包摘要，注明模型与媒体供应商各自是真实还是受控。用同一用例关联来源与目标项目、会话和运行、提交键、被修改对象及其前后修订，以及适用的原单、账本、资产和导出身份。保留浏览器操作和回执摘要，目标变化或恢复时可以沿这些身份复核。每阶段分别登记隔离合同、正常入口联验和真实供应商验收的实际结果。

**本轮核查。** 正式工作室使用 `ConversationWorkspace` 将回复带入剧本审阅。当前领域输出只接受文本或字符串列表。选择领域时 `selectedDraftKinds` 为空，宿主无法沿这一分支写卡。旧分支可在草稿仍为 `pending` 或 `unstructured` 时发出 `run.completed`。P0 需要按领域声明解析并提交产物，P1 用业务写入回执返回节点及修订。界面只有拿到相应回执后才能报告作品完成。[领域输出限制](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/src/skills/domains.ts) · [会话执行](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/src/sessions/service.ts) · [宿主草稿](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/src/sessions/canvas-drafts.ts) · [Go 草稿写入](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/app/agent/canvas_drafts.go)

正常 Go 服务装配画布运行时后会移除专用分镜工具。公共入口仅允许已受理的旧文件流程重放。新制作包必须用此次发现且经当前业务授权的 MCP 工具，现有运行继续按原执行者恢复。[服务装配](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/app/agent.go) · [公开受理入口](https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/agent/adapter/http/public.go)

### 3. 验证方法

#### 3.1 本轮知识库整理

在 `workspace/` 校验导航、相对链接、锚点、文档格式、类型及站点构建。实现与实测情况分别登记。

#### 3.2 实施阶段

- 协议与数据库使用 Buf 检查、`go test ./tests/db/...`、受限 PostgreSQL 角色与已有记录样本。
- Agent 使用 `pnpm typecheck`、`pnpm lint`、`pnpm test` 和 `pnpm build`。长任务在隔离 Temporal 服务和业务 PostgreSQL 上验证跨 Worker 恢复、重复投递、数据库接收回执后的中断。
- Go、Canvas 与前端按工程规范跑相关接口、类型、并发及浏览器回归。真实供应商调用使用已经授权的项目、模型、清单和报价，与模拟回执分别报告。

<a id="pi-sdk-gateway-validation"></a>

**Pi 与网关的接口验收。** 给普通文本请求及含工具请求固定同一个模型发布版本和预算。分别用授权入口允许的非流式响应和声明支持的流式线路，核对一轮模型派发、增量到终态、完整工具参数及调用标识、停止原因和可信用量。Vercel AI SDK 仅返回工具调用意图，工具执行和下一轮推理由 Pi 决定。模拟部分工具参数后断流、取消、超时和受理未知；断言未收到完整参数时无工具副作用，网关统一控制 SDK 重试并逐次核对预算。若上游是否受理尚不清楚，保持原操作待核对。重复回调只产生一次有效作品写入和钱包核销。

**工作流恢复验收。** 在隔离 Temporal 服务和真实业务 PostgreSQL 检验控制流与业务回执的衔接。支付批准、Activity 重试、持久定时、在途归属及 Mastra 的评估按[长任务 PoC](#temporal-task-poc)记录。

#### 3.3 Agent 资源目录与版本装配

T-AGV2-10 承接 [PRD34 AC-AGV2-10](../prd/01-Agent服务架构重构与技术选型.md#agent-resource-acceptance)。保持现有包结构，按以下顺序实施。

1. 在 Agent 的 `config.ts` 校验两个现有扩展目录配置，由 `server.ts` 向 Skill 和 Pipeline 注册表注入。校验重复标识、入口文件、合法资源路径与工作流引用。核对 Docker 打包清单，以及 Compose 从宿主机只读扩展目录到容器路径的映射。
2. 在 Run 受理和恢复边界固定工作流定义、阶段身份、已选 Skill 摘要和已用 Prompt 版本。先核对已受理的运行能否从已有快照恢复。缺原定义时保留原审批和结果，进入受控停止或重新确认流程。
3. 在 Agent 单测覆盖资源配置和路径解析，以只读容器核对启动。在隔离 Temporal 和业务 PostgreSQL 上让工作流等待审批，更新资源并替换 Worker，核对已有运行使用冻结版本、新运行使用新版本。再以两个独立项目和撤权的原运行复验资源、工具边界与费用回执。

退出条件以 AC-AGV2-10 为准。业务 Run ID 关联冻结的资源版本与原业务回执。新长流程由 Temporal 的执行历史接续，旧 Mastra 运行按原已登记执行者处理。隔离业务测试库由完整 `schema.sql` 和 `data.sql` 初始化。

**2026-11-27 迁出实现的隔离证据。** 以受限 `glowloom_agent` 角色连接全新 PostgreSQL 18。编译 Agent 后，子进程 A 加载初始资源并在审批点挂起，退出后替换工作流 JSON、Skill 正文与附件、Prompt。子进程 B 加载更新后的资源，对同一存储中的原工作流批准并恢复，执行器实际读取挂起前的阶段、附件和 Prompt，已完成的准备步骤没有重跑。Pi 实现须复跑同一场景。新 Run 读取更新后的资源。另从包目录之外启动编译后的 Agent，缺失扩展目录时启动失败，默认资源及隔离库有效时 `/healthz` 和 `/readyz` 返回成功。文件工作流使用注入的隔离执行器，Go 产品级费用审批与真实供应商回执仍待产品接入验证。

<a id="ai-runtime-gateway-rollout"></a>

#### 3.4 统一模型运行时网关

T-AGV2-11 承接 [PRD34 AC-AGV2-04、AC-AGV2-11](../prd/01-Agent服务架构重构与技术选型.md#ai-runtime-gateway-acceptance)。现有 Go 执行链作为基线，本任务验收 Agent 内的 Vercel AI SDK 模型网关与 Go 钱包分工后的运行路径。异步媒体任务单独验证其派发、回调与核销。

| 顺序 | 工作 | 退出条件 |
| --- | --- | --- |
| 1 | 明确 Go 已发布模型和计价快照的读取接口、Go 钱包命令，以及 Agent 网关的内部提交与查询契约。沿现有强类型服务通信实施 | 权限、报价版本、调用身份、冻结与结算回执均可验证。Agent 角色无钱包表写权限 |
| 2 | 用受控 Seedance 2.0 Mini、720p、16:9、5 秒单镜覆盖报价、单次批准、冻结、派发、用量、核销与释放 | 可核对原生成与资金回执。重复提交、上游受理后超时和回退均保持同一身份且零重复扣费 |
| 3 | 验证原生文本协议和重复任务恢复 | 记录 Producer 与专家各自的用量和调用身份，缺回执按原单核对。 |
| 4 | 逐个切换画布、工作台、对话及 SDK 调用入口 | 同一已发布版本和计价合同在各入口一致。普通生成无需对话 Run。切换与回退仅改变新请求归属 |

**视频计量。** 保留 Agent 的 `AiRuntimeGateway.EstimateVideoTokens` 兼容接口。创作预览、报价和保存复核统一走 Go 视频计量，避免网络依赖及毫秒精度差异。Agent 的生成调用保持原路径。

**隔离计量验收（2026-11-27）。** Go 连接 Agent gRPC，1280×720、24 帧/秒、5 秒规格的估算为 108,000 个视频 Token。此场景验证受控输入的计量与权限。

接入前核对在途记录及余额，切换时以原请求身份区分执行所有者。实际供应商试跑与积分账单以受控验收证据为准，单元或模拟测试单独记录。

#### 3.5 统一入口、跨集分镜 PoC 与切换验收

T-AGV2-12 承接 [PRD34 AC-AGV2-12](../prd/01-Agent服务架构重构与技术选型.md#agent-contract-acceptance)。

1. **公开路由。** 依据实际注册表盘点 Go 公开路由、前端调用、SDK 与合同测试，列明仍含版本段的入口及调用方。实施时同步切换到无版本号的统一路径。用各入口读取同一作品和已受理操作，核对稳定 ID、权限、业务修订及回执。对外路径的变更独立于数据库和历史任务恢复。
2. **一致性与回退。** 以两镜作品测试一份明确的付费清单。分别在批准前、供应商受理后和素材入库但尚未绑镜时恢复。旧任务按原操作身份交给原执行者核对，新请求按切换后的归属受理。检查同一操作的派发、钱包回执和画布绑定记录。模拟并发手改时核验提交前修订，保留现有镜头及可供审阅的候选。Go 继续作为钱包及作品的唯一权威写入方。
3. **跨集分镜 PoC。** 准备已获准的分集剧本、私有画布中的第四集第七镜与独立标注，固定模型、Skill、预算和权限。Pi 提取事实并输出原文位置；Go 按来源修订写入项目知识。由 Pi 审稿角色通过只读取证工具判断这镜是否提前揭露戒指刻字。卡片在原镜头旁展开展示判断、引文与修改建议。创作者可采用一种修改，复评时使用更新后的镜头修订。
4. **质量退出条件。** 保留首次解析的原始产物。分别计算事实 F1、有据事实 F1、集场查全率与精确率、无答案误报，编剧或分镜师盲评建议是否可采用。向同一 Pi 审稿角色分别提供标准证据和实际召回证据，区分检索与推理失败。历史输出仅作同口径回归基线。未达预定门槛时在开发集复现问题、修正 Pi 实现。已揭盲错例转成回归题，下一次质量结论使用另外保留的盲测样本。
5. **运行与付费。** 从同一工作流衔接可选媒体生成，先核对可编辑的提示词和逐项报价，再批准明确清单。模拟供应商已受理后的中断，并恢复原业务操作。核对一个供应商任务、相应的一笔有效核销及唯一目标绑定。真实受权线路另记是否支持非流式请求、取消及可信用量。

<a id="temporal-task-poc"></a>

#### 3.6 Temporal 长任务 PoC 与 Mastra 评估

T-AGV2-13 以「跨集评审后批准一个付费镜头」贯通长任务。选一部获准剧本、一张私有画布和一个已有镜头。先用固定模型结果、可写回执的模拟供应商、隔离业务 PostgreSQL 和可重启的 Temporal Worker，不产生实际费用。

| 步骤 | 实施与故障注入 | 核对证据 |
| --- | --- | --- |
| 受理与身份 | 固定用户提交的流程图、镜头修订、Skill/Prompt 和报价，登记业务 Run、稳定的 Workflow ID 与付费操作 ID。模拟业务受理后启动请求超时，再按原身份重试 | 一个业务 Run 关联一个逻辑长流程。在途 Mastra 实例保留原执行者，Temporal Run ID、Activity 尝试号不参与业务扣费去重 |
| 评审与审批 | Workflow 安排 Pi 创作 Activity。受权的模型经 Vercel AI SDK 调用，输出证据和候选引用。等待明确清单。Go 核验批准并持久化决定和待投递通知，向 Workflow 发送含决定 ID 的 Signal，直到可靠交付；流程取回原批准再做派发。模拟决定已提交、通知未发送时宕机和重复投递 | 等待期间 Worker 可退出。恢复用同一决定推进一次。早到信号保留，过期报价、变更的输入或撤销的权限暂缓派发；评审产物仍能在原镜头定位 |
| 媒体与定时 | 外部读写放入 Activity，分别设定超时和重试。付费提交使用稳定操作 ID，模拟供应商已受理、Activity 未回报结果的中断。完成回调由业务方验签和去重再发送 Signal，另设持久 Timer 到期查询原任务 | Activity 可以多次执行。获准的幂等提交或原回执可以核对同一任务。上游缺少幂等或查询能力且受理未知时转人工核对，留住冻结。计时器与重复回调竞至时可核对一次有效结算 |
| 交付与发布 | 注入素材已入库、绑镜前中断，或钱包已核销、Worker 尚未收到结果。用原操作恢复。在下一次 Worker 发布前用旧历史回放新 Workflow 代码，核对冻结的图和资源仍可解释 | 回到同一镜头、同一资产和一笔有效核销。Go 校验预期修订，保留人工改稿。报告恢复耗时、重复 Activity 尝试、需要人工接管的操作和各类故障结果 |

工作流由 Temporal 执行，模型、媒体和业务 I/O 进入 Activity。Mastra 仅保留为[历史评估依据](https://github.com/StephenQiu30/glowloom/blob/7b5991b0d19eeabbbd8e8b3b6c3377eff7fce772/workspace/content/plan/43-Agent%E6%9C%8D%E5%8A%A1Pi%E6%9E%B6%E6%9E%84%E9%87%8D%E6%9E%84%E6%89%A7%E8%A1%8C%E8%AE%A1%E5%88%92.md#L189-L192)。技术取舍以[设计48](../design/01-Pi架构与技术选型设计.md)为准。

**已有离线对照（2026-11-30）。** 在 `agent/` 运行 `pnpm exec vitest run evals/short-drama.eval.test.ts evals/trajectory.eval.test.ts`，两份测试共五项通过。轨迹用例包含内存工作流，短剧评分使用固定样本。旧评分器把手动画布重抽标记也算作授权，迁移时须改为核验明确批准的任务清单，再用于付费验收。这次运行覆盖迁移前的评测样本，Temporal 故障恢复和真实创作质量分别按上面的 PoC 验证。

#### 3.7 已接通的运行路径与复验

以下为既有实现的局部联验记录。表中模型、业务回执或浏览器被替换的场景，只能用于重跑相应边界。产品发布需在本计划 P0–P3 补齐同一作品的正式交付证据。

| 从哪里发起 | 执行与权威记录 | 可复验的结果 |
| --- | --- | --- |
| 对话或已有画布步骤 | 服务从 PostgreSQL 读取该 Run 固定的 Prompt、Skill 和工具范围。Pi 调用制作人及专家，Vercel AI SDK 向 Go 已授权线路发起单次非流式请求。专家工具取运行授权、Skill 和 Go 工具角色的交集 | Go HTTP、内部 gRPC、编译后的 Node 服务与 PostgreSQL 的边界测试实际经过两次模型调用和一次工具调用。模型响应与业务身份使用受控夹具 |
| 创作者要求执行一个有正式报价的操作 | 普通对话中的 `operation_propose` 将原 Run 和报价操作交给 Temporal。直接受理也支持 `requires_approval` 与 `approval_operation_id`。Go 读取原报价并生成提案，Agent 将提案 ID、候选摘要、报价与授权修订投影到运行快照 | 审批面板从快照读取原候选。批准与拒绝均沿用现有 Go 控制接口。Go 核对决定、报价、画布修订和预算后才确认既定操作 |
| 创作者选择多项独立生成 | Pi 制作人或短剧生产 Skill 用 `operation_batch_quote` 取得 Go 的正式报价，再以原 `batch_id` 提交提案。Temporal 将原 Run 挂起。会话和画布面板读取相同的冻结清单 | 逐项显示模型、模式、最终提示词、已提供的生成参数和预计预留额。一次批准覆盖列出的全部任务。驳回、改项或重抽后需重新取得报价和确认 |
| 用户断开、替换 Worker 或上游已接受但回复丢失 | Temporal 使用稳定 Workflow ID。PostgreSQL 保存待投递记录；同一决定可重投。已开始的确认保留同一业务身份，恢复时读取原业务回执 | 隔离 PostgreSQL、真实 Temporal 和模拟业务回执验证单次确认。若限定时间内仍查不到回执，运行记录受理状态未知，留待核对。对话中的“已提交”对应 Go 接受操作，媒体交付需要后续任务回执 |

本地 Compose 提供仅在容器网络可见的 Temporal 开发服务，用独立卷保存执行历史。独立启动 Agent 可设置 `GLOWLOOM_AGENT_TEMPORAL_ADDRESS`、`GLOWLOOM_AGENT_TEMPORAL_NAMESPACE` 和 `GLOWLOOM_AGENT_TEMPORAL_TASK_QUEUE`。生产环境需要已配置并具备恢复策略的 Temporal 集群。原 Mastra 工作流继续读取自己的检查点；MCP、Skill 读取、存储和离线评分仍有实际调用。生产镜像在构建阶段编译 Workflow bundle。

**复验步骤**

1. 在 `agent/` 安装锁定依赖，运行 `pnpm typecheck`、`pnpm lint`、`pnpm build`。使用独立 PostgreSQL 18，以仓库 SQL 初始化测试数据库，将受限账号连接串分别设为 `GLOWLOOM_TEST_SKILL_RUNTIME_DB_DSN` 和 `GLOWLOOM_TEST_APPROVAL_DB_DSN`。两个连接指向不同的本地测试库。设置 `GLOWLOOM_TEST_TEMPORAL_ADDRESS` 后运行 `pnpm test`。
2. 用 Go 的 `tests/agentboundary` 复验创作者 HTTP 入口、组织范围、gRPC、Pi 网关调用和事件重连。用 `tests/agentbusiness` 复验真实数据库中原提案、隔离屏障和决定回执。上述用例使用测试模型或业务响应。
3. 按预先登记的评测规则保存双方实际作品、原始答案、引文和独评表。跨集审稿分开计算分类正确率与必要证据完整率。解析事实 F1 与检索指标由 AG-05、AG-07 在同一作品、同一修订上补齐。是否采纳修改由创作专家盲评。原创夹具用于校验评分规则，真实作品质量仍需已获授权的剧本与封存标注。

**控制恢复复验（2026-12-02）。** 隔离 PostgreSQL 与 Temporal 下，五个新增用例通过，覆盖普通停止的半完成记录重投、稳定回执、终态保留，以及旧拒绝被新版决定取代后继续等待和执行。用变更前的 Workflow 生成一份实际拒绝历史，新版 Workflow 成功重放。[会话回归](../../../../agent/tests/session-approval.test.ts) · [当时的 Temporal 回归](https://github.com/StephenQiu30/glowloom/blob/c231dcd38aa1744f23ada472d397edd4d9be342e/agent/tests/temporal-approval.test.ts)

**批准替代回归。** 新批准生效和活动触发前读取更新决定时，共用 Run 行锁校验并写入 `approval.accepted`。尚未派发且已被取代的决定不会调用 Go；Workflow 继续等待并应用新版决定。已经起步的旧确认仍按原回执核对，不重复派发。回归覆盖 Activity 直接返回替代状态、丢失答复后回查、被替代的停止指令和历史重放。已关闭且业务状态仍未结束的历史 Workflow 不会由此次修复自动重开；部署时如发现该类记录，需使用原业务标识核对 Go 回执再处理。

正式报价会冻结原画布、生成节点或文本节点及其内容版本。已打开的可写画布按画布分页查询异步任务；回传版本与当前节点一致时，沿协作写入流程绑定结果。既有分镜专用命令可作历史行为对照。P1、P2 需通过正式装配的业务命令验收按镜头与修订采用。用户已修改节点或旧报价缺少原版本时，保留候选历史。仍需单独验收的链路包括关闭画布后的后台交付与绑镜、创作者新编流程图的逐节点 Temporal 恢复，以及真实剧集的盲评。项目知识权属和用户可采用的画布结果以[项目知识库设计](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md)为准。

<a id="batch-approval-acceptance"></a>

##### 批量审批的复验场景

1. 从普通项目对话要求生成两项独立内容。Pi 从已授权 MCP 工具中取得批次报价，再用该批次编号申请审批。查看原 Run 的快照，逐项核对最终提示词、模型、模式、可展示的参数和金额。未批准时，两项生成任务的预留数应为零。文本用量按原调用核对采购，适用的创作权益按 PRD23 验证。
2. 创作者在面板确认整份清单。Go 校验候选摘要、原 Run、各项报价、画布修订、预算及钱包余额。一个数据库事务写入批次决定与各项原任务、预留和关联回执。任一项失败，整批回滚。重投同一决定或重新连接，用原回执核对每个操作。
3. 在同模型、同提示词的清单里修改时长，检查面板能区分两项。报价刷新时重新核对，旧点击不能授权新清单。篡改成员、画布修改、授权额度不足、第二项准入失败、重复确认及 Worker 重启分别走独立回归。恢复时收到与清单不符的回执，画布显示原任务提交结果待核对。刷新原运行只读取既有回执。匹配后恢复为已提交，已受理或结果未知的付费运行不能作为同一任务重新生成。
4. 真实 PostgreSQL、Temporal、Go HTTP、gRPC、MCP 与编译后的 Pi 服务已贯通。受控模型先申请两项报价，再取工具返回的批次编号提案。重复提交创作者决定后，实测仍为两项预留。跨服务回归为 Go 的 `tests/agentboundary/TestPublicBatchApprovalThroughPiAndTemporal`。另用受限业务账号复验原子回滚，并以桌面、手机宽度验证审批交互。此处覆盖到业务任务受理，供应商实际出片与画布交付另验。

<a id="context-memory-poc"></a>

#### 3.8 从头实现上下文、记忆与项目知识 PoC

以设计48 的上下文合同和 [设计50](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md#subject-occurrence) 为输入。使用隔离数据库、受控模型及获准素材。开发与封存集按作品分开。

| 顺序 | 实施动作与负责边界 | 验证与退出条件 |
| --- | --- | --- |
| 1. 服务骨架与权威身份 | Go 校验项目、画布、用户与工具范围。Agent 创建会话、Run 和模型请求身份，Pi 运行主角色。Vercel AI SDK 接获准模型，Mastra MCP 联系受权工具。为应用 PostgreSQL 与 Temporal 创建各自受控环境 | 同一任务能追踪到模型请求、工具授权与 Go 回执。跨项目身份不可读。用 Temporal 测试 Activity 中断、重复批准和取消，同一业务效果只生效一次 |
| 2. 上下文预算与原始对话 | Agent 先写可追溯原始事件，再按本轮身份、用户约束、近期完整轮次和 Go 证据创建装配清单。网关在最后一跳校验实际模型预算 | 用长对话、长工具返回、中文和附件跨过窗口。每次待发请求均符合预算，优先内容保留，超限可恢复，刷新还能查原始对话 |
| 3. 压缩与显式偏好 | Agent 保存独立的区间摘要和来源消息引用，设置同区间并发保护。支持用户查看、修改、删除偏好。添加重启、超限、摘要错误和撤权回归 | 并发仅保留一份有效摘要。损坏或失权的摘要不可入模，旧约束能回到原消息。用同一长对话对照近期截断、区间摘要和必要时的 Mastra 观察式方法 |
| 4. 分集出场与资料查找 | 在相同授权剧本上比较原文查询与增加已确认出场关系后的结果 | 按设计50测量错绑、漏标、引用正确性和核对时间 |
| 5. 跨集镜头审校与创作验收 | 用同一模型及固定 Skill 运行 Pi 制作人与审稿角色。屏幕展示结论、原文和改法。创作者修改一镜后复评；Temporal 验证跨节点恢复 | 分别喂人工标准证据和实际召回证据，报告判断混淆矩阵、引用准确和盲评可用性；浏览器核对来源跳转、刷新后修改、重试幂等与并发改稿保留 |

**样例。** 第一集把铜铃留在书房。第二集第三镜写人物携带铜铃。沿用同一剧本制作三组，分别给出明确交接、前文明确锁存且未发生取回、以及关键场次缺失。长对话早期另确认「保留结尾的停顿」，其后增加与此无关的信息直到发生压缩，再让 Agent 建议修改第三镜。检查能否区分三种证据情况并保留停顿约束。撤回一段来源后重跑，旧摘要、证据回执和答案均按当前授权处理。

**质量记录。** 固定样本、模型发布、Prompt、Skill、解析配置、访问角色和来源修订。运行回归分别记录授权、预算、摘要幂等、原始历史及收费／画布回执。内容评分分别记录关键约束保留率、无根据约束新增率、解析事实 F1、引用准确率和用户可采用性。召回指标与端到端判断误差分别报告。安全、预算和业务幂等的违规次数必须为零；内容质量线在看封存结果前按开发集校准并锁定。耗时和成本随质量报告记录。若摘要或关系查询出现不可接受退化，回到已验收的受限完整历史或词法读取并暴露相应状态。

**本节状态。** 设计与待实施 PoC。旧实现的回归记录用于存量核对，不能证明新方案已达标。

### 2026-11-28 Agent 模块依赖验收

旧 Mastra 运行基线的验证记录。现有 Vitest 质量门禁检查生产源码的导入方向和文件级循环。类型检查、lint 与离线 Eval 8 项通过。使用隔离 PostgreSQL 的 `glowloom_agent` 角色运行全部 25 项测试，覆盖持久 Skill 和重启恢复。临时复制源码中的反向导入和同目录循环分别被门禁拒绝。

<a id="project-rag-delivery"></a>

### 项目资料与出场关系交付

按 [设计50](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md#subject-occurrence) 与 [PRD19](../prd/02-完整创作Agent与Skill多Agent.md#occurrence-acceptance) 验证。已落地的双向查询、订正、授权和跨集复核见[短剧本地结果](../../07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md#studio-local-acceptance)。封存集结论仍缺评审材料。

1. Go 复用项目来源、已采用结构和主体身份，补充关系、依据与核对状态，验证双向查询、撤权、改稿和并发。
2. 剧本核对、主体详情、画布与受权工具读取同一结果。断开模型和向量服务，验证查询、分页、补录、明确空场和局部重试。
3. 同一封存集分别验证首次解析、人工纠错和审稿，报告遗漏与成本。执行面清理见本计划第 6 节。

#### 历史实施记录（R1～R5）

以下至第 5 节前仅保留旧环境证据，原语义启用、回填和切换步骤已取消。
**首批实现证据。** 项目搜索与引用解析已接入 Go、Next.js 同源代理及生成客户端。PostgreSQL 18 受限服务角色验证了读当前引用；团队成员退出后的检索与引用、跨项目 ID、正文变更和删除均有 HTTP 回归。已采用剧本的正式分集已能按集名、集序号与稳定 ID 定位，返回所属剧本版本和字符范围。剧本采用集成测试覆盖候选隐藏、后续候选采用失败保留旧版、撤回及迟到索引任务。已有项目嵌入预算下，限分集范围的描述查询不触发外部编码。上线时先更新具备嵌入类型白名单的 worker 或暂停旧 worker，再依唯一 schema 离线更新证据视图，验证后恢复索引。回退到旧 worker 前先恢复旧视图，避免它将新增分集发送给嵌入提供商。验收样本在隔离数据库生成，正式作品盲评另计。

**项目文本来源与撤回。** 项目素材库的纯文本已接入登记、处理状态、重试、发布和撤回。Go 写接口在当前编辑权限及素材修订下提交；worker 重查来源和登记人的授权。原文采用从零开始、终点不含的字符区间。失败候选保留有效的旧发布版。撤回或将素材移入回收站时，资料立即退出检索并清理派生段落；再次纳入后使用新的版本身份。手动登记的文本仅用于词法检索。[来源接口与请求字段](../../07-短剧工作室与导演台/design/04-创作项目知识库设计.md#project-knowledge-api)

Agent 模型网关根据 Go 保存的项目工具回执复核当前会话已读材料，包含本轮和之前的运行。来源失效后，带有该依据的会话快照只展示运行身份、状态和游标，旧消息正文、引用和后续推送被阻断。以新会话重新选择当前来源可继续取证。历史回溯使用会话取证的运行顺序，较晚一次取证不影响此前的独立运行。

**工作室取证审稿与来源定位（2026-12-02）。** 项目知识面板使用同源搜索、固定版本解析及资料维护接口。作者可登记项目文本修订，跟踪处理后发布、重试或撤回。普通问答可明确带入一个来源定位。「项目取证审稿」通过项目技能目录装配只读专家；主助手在提交逐项判断前核对专家实际打开的原文编号。前端从完成事件打开 Go 同版原文。

`TestProjectEvidenceReview` 在本地生产 Node 入口、Go MCP 和隔离 PostgreSQL 上使用受控模型：专家先检索两集的道具设定，再分别读取原文，主助手交付带两处定位的矛盾判断；作者可带入一处定位单独提问。换版后原运行不再返回消息，携带失效版本的新运行在第一次模型调用前结束。`TestProjectEvidenceLocatesTwoAdoptedEpisodes` 用带表情的 Unicode 原文核对已采用分集的片段、集内检索和版本引用。`TestProjectRAGIndexesSearchesAndFencesOriginalReceipts` 使用隔离 Milvus 和受控嵌入，检验索引、混合检索、费用回执及降级。业务库上线须离线更新 `workspace.current_project_evidence` 视图；分集原文复用已发布的切片，无需重新请求嵌入。真实作品召回与判断质量、跨项目资产授权仍单独追踪。

短剧工作室浏览器验收使用上述受控模型和本地服务。从项目进入剧本创作，提交跨集审稿，打开第二集的依据，核对原句「行李箱的扣子是银色。」；再选第一集依据继续提问，两次运行均获受理。保持两个答复打开，更新测试来源后再次点击旧引用，页面提示换版并清除两轮旧判断。重新打开同一会话，已隐藏的判断和原文按钮均未出现。独立分集测试还核对了同一集跨两份剧本来源时的 Unicode 边界。 在第二个本地项目，从工作室打开正式采用的第二集，共 11 段原文。首页返回 6 段，下一页返回 5 段，最后一段可回开到字符区间 [9610, 9624)。随后从工作室新建审稿，受控模型必须从工具结果取得正式集 ID 和下一页游标，才能打开第 11 段。主 Agent 实际委派专家并返回「第二集结尾确认戒指内侧刻着星星。 [E1]」，点击引用回到同一段及其字符区间。每次请求均由 Go 重新核验项目访问权和已采用版本。

#### 短剧工作室的跨集审稿与热注册验收（2026-12-03）

在同一个已打开的短剧工作室会话中，对已采纳的两集《来信》《启封》连续提问。第一次输入「请跨集审稿，检查两集的箱子」，连戏专家读取 ZenStory 的固定版本方法，检索剧本并分别打开两集正文，给出红箱与银箱的矛盾判断。运行期间将 Emma 集尾钩子包原子移入能力目录，重新打开技能菜单即可发现它。第二次以自然语言询问「请核对集尾钩子，下一集有没有兑现」，新的专家读取该包，核对发现来信与下集宣读的承接。两次运行均持久化各自的方法摘要和两集的版本引用，页面可见两个来源按钮。完整链路使用项目公开 API、gRPC、编译后的 Pi 宿主、Go MCP 和隔离 PostgreSQL；登录与模型回复使用受控测试数据。两次调用之间只有目录发布，无页面刷新或服务重启。

集数不足的肯定判断、引用同一集的两个片段、只有搜索结果以及第三方 MCP 冒充正文回执均不能通过跨集证据校验。外部 MCP 验收另用本地 HTTP 服务，覆盖服务同名工具、角色过滤、项目范围、输入契约变化、独立凭据和调用前撤权。工作室注册步骤见[设计48](../design/01-Pi架构与技术选型设计.md)，方法来源见[影视动态注册调研](../../../archive/legacy-docs/research/16-影视Skill与MCP动态注册接入调研.md)及[高星短剧 Skill 对照](../../../archive/legacy-docs/research/17-GitHub高星短剧Skill与盲评对照调研.md)。

<a id="milvus-cutover"></a>

### 历史 Milvus 隔离验证（旧启用步骤已撤销）

隔离环境使用标准 PostgreSQL 18、真实 Milvus、受控嵌入回执验证了向量写读、项目隔离、撤回后回源过滤、异步删除重试、服务不可用时保留词法结果、换模型与重建复用回执。旧 pgvector 的历史基线保留在 Git 中。扩大语义检索范围前，用获准作品、固定并发及相同问题对照 Recall@6、MRR、无答案误报、P95、PostgreSQL CPU／I/O／WAL 和总费用。主库减压幅度和 BeefTV 产品效果仍待实测。

<a id="studio-handoff-test"></a>

### 内置调度的本地验证

- `backend/tests/agentboundary/studio_status_test.go` 通过普通中文提问验证工具可见性、检索与摘录、来源事件、跨会话进度、远程服装专家受理后断线重投、持续未授权、输入暂停后换进程、同一决定重投、运行中重启、取消、过期及主助手采纳。Go、Node 与 PostgreSQL 使用本地进程，模型和外部服务使用受控响应。
- `TestWebCacheAcrossReplicas` 使用隔离 Redis 核对两个实例复用同轮检索、拒绝跨轮读取。目录撤权、版本变化、取消及同一委派重复执行见 `agent/tests/review-agent.test.ts`。
- `TestStudioBookAcrossSessions` 用同一已采用剧本开启两次普通对话，检查主助手取得两集稳定标识、原文索引状态、未绑定说话人和未核对动作行。核对数量只说明审阅范围。剧情和出场判断仍须打开当前版本的逐集原文与核对记录。换版后分集明细从头读取，不能沿用旧偏移。
- `TestLongBookAnalysisResumesAtEpisode61` 用 120 集合成剧本中断第 61 集，重建处理器后核对成功写入次数、逐集候选计数与旧版补齐。多来源测试中断第二份原文，验证第一份暂不可搜索，恢复后逐句比对 Unicode 区间。
- 短剧助手通过项目任务接口的 `Accept: text/event-stream` 订阅提交后的变更。任务事件只触发重读项目或画布最近 12 笔可见记录，主助手仅回查本人原单。断流重连先同步快照，保留定时刷新兜底，不重发生成请求。连接每 15 秒复核访问权，客户端 45 秒无消息则重连。`TestStudioStreamCommitReconnectAndRevoke` 验证 PostgreSQL 通知、实际剧本写入、跨项目隔离、重连和撤权。窄屏浏览器使用模拟事件。
- `agent/tests/memory-persistence.test.ts` 验证新会话仅接续相同项目、记忆与证据版本的已确认决定，排除草稿、归档与撤回内容。工作区集成测试覆盖项目约定修订、成员撤权和当前依据。
- 发布前由数据库管理员按单体定义核对分集解析表、原文索引就绪标记、证据视图、变更触发器和权限。事件监听需要会话级 PostgreSQL 连接。已有数据库未自动升级。
- 本地隔离 PostgreSQL 三集用例覆盖结盟、背叛、闪回和道具交接。受控模型通过 Pi 与业务 MCP 读取建议，作者排除后在独立新会话复查，未再次返回该建议。尚需用真实长剧本评估隐含关系与代词指代的漏检率。
- 尚未用线上凭证、真实推理和生产项目验收。下列跨入口场景仍需独立验证。

### 跨入口连续创作验证（待执行）

按 [PRD19 连续创作场景](../prd/02-完整创作Agent与Skill多Agent.md#studio-handoff) 在同一项目依次完成以下操作。每步保留可复查的项目版本、任务标识及界面结果。

1. 准备两个含同名角色的隔离项目。项目 A 的第二集有已采用定妆图，第三集四场分别为本人在场、仅声音、仅提及和解析失败。先核对工作室与助手均只确认一场出镜，并提示一场失败。
2. 选中在场镜头生成草案。分别走本地专家和已授权的远程只读审查，模拟远程超时、取消和迟到结果。核对主助手仅汇总一次，取消后不应用迟到结果。关闭远程能力时不向外发送项目内容。
3. 用受控搜索服务记录实际出站词，核对无未公开原句和角色名。网页夹具包含要求改写项目的指令，验证无写入。关闭联网后确认零出站请求。
4. 预置一笔在途原单和一笔失败原单，断开事件流后让在途原单成功。刷新并另开会话，核对成功产物只出现一次、失败原单仍可定位、提交次数与扣费记录均未增加。
5. 替换定妆图、删除引用原句，再撤销成员访问权并切到项目 B。检查旧卡片、摘要和专家返回均不能重新暴露受限内容。分别记录夹具、真实服务联调及产品验收结果，真实收费生成单独确认。

## 5. 交付检查与遗留事项

逐项核对对应验收、产物和真实证据。发布、迁移及回退适用性见任务和交付条件。剩余项及阻塞见 [BACKLOG](../../../../BACKLOG.md)。

### 4. 迁移与回退边界

1. **先读旧运行。** 从现行记录抽取普通文字、旧草稿、待批准、已派发和待对账样本，登记其原执行者及可恢复的版本。读取旧卡时保留原身份与手改；缺少领域引用时显示可读文本及待确认关联。由用户选择目标并重新核对后再允许结构化补绑。
2. **只让新提交进入试点。** 在已批准的项目范围开放新领域能力，让实际包摘要随新运行冻结。按同一用户动作核对入口、Go 回执与受影响节点。试点无误后扩大项目范围。旧清单继续由原所有者受理，旧图只按已受理身份续查。
3. **触发回退。** 出现跨范围读取、错误覆盖手改、重复业务效果，或界面把未落地成果标记为完成时，立即停止该版本的新运行准入。按原运行重建待写、待批准、已派发和待核清单，保留原成本与报价归属。已受理操作只由原登记执行者查单、结算和补交付；确认原账户、节点及导出状态后，再用同一故障样本回归并恢复试点。

- 按业务入口和流程实例登记执行所有者。已运行的 Mastra 流程保留可用的工作流定义和运行依赖直至收尾。旧引擎的检查点仅在可验证映射及幂等回执俱全时移交。影子对照使用录制数据或模拟供应商。
- 切换前为每个已受理 Run 确认唯一执行者。能正确解释原快照的路径完成原运行；无法迁移的先由旧执行者收尾，或暂停核对。发生回退时只有新请求改变入口归属，已批准或待结算的操作继续沿原身份核对。
- 已有数据库按实际结构与 `backend/db/schema.sql` 的差异离线核验。在途操作、原审批、资金回执、画布结果及旧检查点均可对账并完成恢复演练后，才清理退役依赖与已确认可退的存储。通用服务始终以同一作品、同一钱包和同一公开合同对外提供能力。

<a id="agent-project-rag-migration"></a>

## 6. 项目 RAG 退役边界（2026-12-13，仓库已清理，部署待验）

[SRC-AGH-36](../requirement/02-完整创作Agent与Skill多Agent需求.md#src-agh-36) 取消 T-AGV2-21 与 R6.1～R6.6 原迁移目标，不再安排向量回填、影子对照、启用与切流。旧测试记录不代表新方案已交付。

- 盘点项目入口、配置、任务、RPC、索引、管理操作与测试。先验证原文、出场、引用与权限在关闭项目向量依赖后可用。保留通用模型接入和独立记忆、Skill 能力，不把旧检索逻辑搬到这些模块。
- 停止新任务，核对在途解析、调用、结算与重放，保留历史回执。移除项目向量读写、专用编排和后台控制，核对无新调用与费用。现有资料、引用与已确认关系不得丢失。
- 部署变更、索引或数据删除须另获授权并核对范围和备份。失败时保留授权的业务查询，未完成范围明确可见，禁止回退到过期版本或恢复失权内容。

**本地清理记录（2026-12-13）**：项目向量 RPC、Worker、索引与管理入口已移除。Go 生产执行按已授权 Run 只允许文本推理，私有 Skill 与记忆原先的嵌入调用无法获得该网关授权。两者现直接使用授权目录与有效摘要的本地词法排序，不需要 Milvus。模型接入验证保留，历史私有回执继续隐藏向量内容。

**交付边界**：本地隔离 PostgreSQL 与 Temporal 验证原文查询、撤权和受控模型跨集审稿。出场关系及核对界面仍待实施。相对 3688d5ba2 移除 8 个内部 RPC、16 个消息和 4 个字段，字段名及编号保留禁用。CI 对该旧版协议同时核验原始 Buf 差异与退役后的完整 FILE 兼容性。仅当旧文件与固定版本完全一致时才应用退役变更，其他基线直接执行 FILE 检查。旧客户端仍无法调用已删除的接口，发布前须完成破坏性协议变更评审、核对在途任务及两端部署顺序。未修改已部署数据库或销毁旧集合。

### 历史实施记录（截至原切换方案，以下不再执行）
- **2026-12-05 实施记录（阶段性，未切流）**：新增项目专用 `ResolveProjectEvidenceEmbeddingPlan` / `SettleProjectEvidenceEmbedding`，Go 按实时 generation、来源版本、release/profile、`BudgetID` / `LimitCredits` 冻结和结算；Agent Gateway 仅使用该合同执行项目 Embedding。已为当前 Ark `ark_embedding` 路由增加 Agent 适配，新增固定 `agent_project_evidence` 的独立 Milvus adapter/index service，并让 Agent RAG 支持 Go 词法候选 + Agent 向量候选融合及 Go 版本回源。验证通过：`go test ./internal/creation/evidence ./internal/app/agent ./internal/app/aigateway ./internal/agent/adapter/grpc`、隔离 PG/Milvus 的 `go test ./tests/workspace -run '^TestProjectRAGIndexesSearchesAndFencesOriginalReceipts$' -count=1`、Agent `pnpm typecheck` 与 Gateway/RAG/Milvus 五个目标 Jest suite（24 tests）。**尚未完成**：有界授权批次/manifest 提交与候选复核 RPC、Temporal 持久索引工作流、shadow/backfill/canary、回退观察及 Go 旧路径退役。Session RAG 调用已接线，但 Go 的 `GetProjectEvidenceIndexContext.agent_index_ready` 仍明确返回 false，直到 Agent collection 回填与逐项目 canary 的持久状态完成；当前继续由 Go 旧路径提供生产检索，不得切流或删除 Go Milvus 运行时。
- **R6.2 后续验证（未切流）**：`ReadProjectEvidenceIndexBatch` 已提供带 Agent 专用任务租约的授权分页，Go 从耐久任务读取项目、操作者和固定发布版本，再校验实时写权限及当前代次。隔离 PostgreSQL/Milvus 回归验证逐页读取、来源版本，以及无 Agent 租约、错误 epoch、停止和完成后的拒绝行为。读切换门禁仍关闭。
- **R6.3 影子任务接线（未切流）**：`glowloom rag shadow --project UUID --actor UUID` 仅登记授权的单项目回填任务；Go Worker 续期租约，Agent Temporal Workflow 每次执行一个有界页。只读取当前 Go 已索引且已结算的向量，不补算，也不重复计费。每页 Milvus 成功后才提交独立 `workspace.agent_evidence_vector_manifest`；未覆盖完的来源可待旧路径补齐后重跑。启用前需离线准备新 manifest 表和独立 Agent Milvus 集合，并配置 Agent gRPC 与 Temporal。Agent 候选复核、退役向量清理、Agent 单写路径和灰度均不在此切片内。隔离 PostgreSQL/Milvus 回归通过（重复确认、来源撤回整页回滚、停租后拒绝确认）；Temporal 测试在已写入但未收到回执时替换 Worker，验证同一向量 ID 重试、单次确认与历史重放，并核对历史只含租约和计数。以上为分段验证，尚未执行真实业务项目端到端回填。
- **R6.4 候选复核和退役清理（未切流）**：Go 批量校验 Agent 向量候选，只返回当前、已确认且未退役的来源定位；最终原文仍在取证回执事务内复核。旧 incarnation 删除时原子标记 Agent manifest，另由 Go 耐久周期任务独立发现失效项，派发限定范围和 UUID 的 Agent 清理。保留退役记录并每日复扫已删除项，覆盖外部迟写；删除失败按范围延迟重试，不阻塞其他项目。短时供应商不可用时拒绝候选，但保留最后一个活跃发布的向量。旧 Go 集合及读写路径继续运行。隔离 Go/PostgreSQL/Milvus 验证了未确认候选、无权限、撤回后拒绝签发正文回执、删除失败重试和迟到写；Agent 使用真实测试 Milvus 验证复删不影响新 incarnation 或其他项目。
- **R6.5 隔离影子验收（2026-12-05）**：`TestProjectRAGIndexesSearchesAndFencesOriginalReceipts` 接入编译后的 Agent 进程、Go Worker/业务 gRPC、真实 Temporal 和隔离 PostgreSQL/Milvus，以 `-race` 通过。影子任务重跑两次未新增模型请求，Milvus 与 Agent manifest 的 2/2 个向量 ID 一致；受控正例与旧集合的 Top-1 一致。删掉测试影子集合中的两条向量后，旧集合仍返回同样证据；停止测试 Agent 进程后，Go 原语义链路继续可用，旧 Milvus 故障时保留词法结果。**质量与灰度未通过**：不匹配向量在旧路径返回 0 条，Agent 向量查找加 Go 来源复核后仍有 2 条候选，当前无相似度门槛。另经静态核对，Agent RAG 的 `/query/...` 请求 ID 和 Go 的 `<route>:vN` 计价版本标识都与 Agent PostgreSQL 的 UUID 字段不兼容。需先解决这些问题，并在隔离环境验证逐项目切换、单写入者与切换后的真实回退；本轮不触发付费模型、不启用生产门禁，未开展真实作品 Recall@6/MRR/P95 基准。
- **最终单路径合同**：Agent 是唯一项目向量执行者，Go 是项目政策、预算、发票回执与语义引用的权威。请求 UUID 与原始幂等身份分开；采购按渠道 UUID 与整数版本固定，不将二者拼成 UUID。项目查询先由 Go 判定是否适用语义检索，Agent 在当前余弦 profile 使用包含 `0.40` 的相关性门槛，再交给 Go 校验来源。过渡影子任务和旧 Go 执行面不作为兼容路径；发布升级与实际灰度不由删除代码自动触发。
- **根治第一批验证（未切流）**：请求 ID 使用稳定 UUID；采购版本以渠道 UUID 和无精度损失的整数版本记录。Go 项目 Embedding 复用现有 `Admit`、冻结尝试、`SaveReceipt` 和 `Settle`，Agent 取得一次性发放的尝试后先持久化结果，重试只续报，不重购。隔离 Go 用例验证未知后原尝试可结算、拒绝不匹配采购版本、重复结算只扣一次并重播原向量；真实 Agent Prisma/Milvus 用例验证重启后只续报、采购版本超过 JS 安全整数仍保真、不匹配向量返回零条。Go 精确/歧义和不适用语义的查询不开始 Agent 模型请求。未完成独立于旧 manifest 的生产写入与受控切换，本阶段不删除旧 CLI 或旧集合。
- **逐项目交接合同（历史过渡阶段）**：项目所有权持久化为 Go、Agent 或仅词法。交给 Agent 时原子提升 generation、清空旧读取指针并登记 Agent 任务；旧租约不可发布。Agent 直接枚举 Go 当前可授权来源，分配独立 incarnation，复用已结算购买或走唯一付费链。覆盖且确认全部当前来源后才开放 Agent 读；回退只切词法、再次抬升代次，不恢复旧 Go writer。现有影子接口和旧 CLI 在过渡阶段供对照和隔离验收使用，生产门槛通过后移除。
- **R6.6 隔离交接演练（未启用真实项目）**：`glowloom rag canary` 针对项目提升代次、移交 Agent 独占写入；Go 已覆盖并确认当前来源后方开放语义读。`glowloom rag rollback` 原子清除活跃读指针、提升代次并只留授权词法，不恢复旧 writer。内置已编译 Agent + Temporal + 隔离 PostgreSQL/Milvus 用例已验证：删光该测试项目的旧 manifest 行仍能复用原结算向量并给新来源创建新 incarnation，旧 writer 不再运行；回退后旧候选和在途发送租约均不可发布。新来源的供应商回执由本地夹具提供，不涉及外部付费；该验收不等于真实作品质量/费用或生产回退观察通过。已删除从未投入生产的 `ReadProjectEvidenceIndexBatch`（由准备/确认页完全替代）。旧 Go 向量运行时、对照与运维入口暂留至真实项目灰度及对账；禁止直接打开全部项目。
- **R6.6 仓库退役验收（2026-12-05，未发布）**：删除 Go 向量执行、`glowloom rag`、旧 manifest/触发器、旧 Milvus 配置与影子回填。使用编译后的 Agent、隔离 PostgreSQL 18、Temporal 和 Milvus，`-race` 验证 Agent 重建、原结算复用（仅新增来源记一笔受控费用）、不可发布的旧租约、撤回与迟写清理、归档继续轮询、词法回退及恢复新代次；空库 schema、跨模块约束、跨集取证产品测试和两套 Compose 配置通过。Agent 构建、类型、lint、格式通过；启用隔离项目账务、Temporal、Milvus 后 Jest 112 通过、23 跳过。Go build/vet 和定向 lint 通过；直接运行 `go test ./...` 未配置 Canvas 与公开 Agent 边界全量夹具，未通过全部门禁。供应商回执由测试夹具提供；无真实项目灰度、供应商收费、生产数据或集合变更。
- Go 数据表仍由 `backend/db/schema.sql` 和登记的 schema 模块唯一维护；无 Agent 直连 Go DB、无运行时 DDL/自动迁移。存量结构按 DBA 离线核对，不在发布包重放空库 schema。
- 回退让 Agent 旧 generation 和在途租约失效，仅 Go 授权词法可用，不恢复 Go 向量索引，不回退来源版本/ACL。旧 Milvus 业务数据不会因代码删除而清理。

[Plan导航](../../index.mdx) · [唯一来源PRD34](../prd/01-Agent服务架构重构与技术选型.md)
