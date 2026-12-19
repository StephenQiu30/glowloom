# 对话 Agent 如何生图、改图和生成视频

> 观察日期为 2026-12-19。研究对象为 [BeefTV v2.11.3](https://github.com/glanderness/BeefTV/releases/tag/v2.11.3)、[织光初查版本 8ef1f18d](https://github.com/StephenQiu30/glowloom/commit/8ef1f18de7148de0db5536e25632c2af285a8c75) 和 [织光复核版本 d4e7a3748](https://github.com/StephenQiu30/glowloom/tree/d4e7a37487169de183b4c70757e726e50bfb09d1)。本文区分源码、隔离试验和产品验收。[跨服务分工](../design/48-Agent服务Pi架构与技术选型设计.md#agent-service-owners)与[对话中的媒体创作](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#conversation-media)维护拟议合同。未调用真实模型、执行付费媒体任务或成片盲评。

**建议先验收一段可以继续创作的对话。** 创作者先讨论构图，再要两张图，选第二张只改一处，把改好的版本作为首帧生成五秒视频。中间改一次规格、断线一次，最后仍能找回正确版本、费用和可播放结果。通过这段对话，才能知道助手是否听懂了限制、是否用对了素材、是否把“已提交”说成了“已生成”。

织光已有会话、报价、审批、任务和结果组件。优先解决三个具体问题。

1. **用户要哪一步。** “讲讲图生视频”和“现在做成视频”会命中同一媒体域。单靠领域分类，无法决定能否报价、提案或写入。
2. **用户指的是哪一份。** 入口存下的图片和引用，未必出现在模型看到的消息里。上一轮的“第二张”还要从已交付结果定位。两次指代都必须落到可核验的版本。
3. **现在实际完成了什么。** 报价可看、任务已受理、图片可用、视频可播、画布已采用和费用已结算各有自己的依据。把结果留在原消息下，下一轮才能直接接着做。

[BeefTV 处理链](#beef-chain) · [其他四个项目](#other-projects) · [织光逐层核对](#glowloom-audit) · [隔离验证与反例](#repro) · [两版复验与服务取舍](#beef-execution-review) · [同题验收](#comparison)

## 1. 取样与证据边界

主样本是 BeefTV 正式版 [fb8dd649](https://github.com/glanderness/BeefTV/commit/fb8dd649386e1e835f14a1631ace2567fe11fbcf)。用 GitHub 插件核对发行记录、提交、目录、实现、测试、Issue 和 PR。另查 [main 7a0dca28](https://github.com/glanderness/BeefTV/commit/7a0dca289a9cd529151f94f19a6f52ccd4367e02) 的后续变更，未混入正式版结果。织光以同日 GitHub 与本地一致的提交为准。以下代码链接固定到所查提交，避免默认分支变化。

| 要回答的问题 | 采用的证据 | 不能从中推出的结论 |
| --- | --- | --- |
| 助手在某一步能做什么 | 看 UI 入口、宿主装配、业务校验与返回值，区分指令和程序约束 | 系统提示写了规则就必然遵守，或某个供应商一定可用 |
| 是否能稳定续做 | 用上游脚本模型、模拟业务、隔离数据库和断线用例观察结构化结果 | 语言理解、真实审美、实际耗时、费用与用户采用率 |
| 哪些失败应加入验收 | 已合并修复、未关闭报告、独立复现实验分别标明 | Issue 描述代表当前全部版本，或测试失败足以判定线上故障 |
| 织光应落在哪里 | 按[产品入口](../design/24-产品总览与交付边界设计.md#agent-entry-io)、[对话](../design/35-对话工作台与参考输入一致性设计.md)、[意图编排](../design/56-Agent意图识别与工具调用及任务编排架构设计.md)、[媒体需求](../requirement/39-Agent模式视频媒体生产闭环与Skill运行时治理需求.md)核对 | 本轮建议已经获批、排期或交付 |

[研究12](12-Agent与项目RAG产品方向决策报告.md#8-怎样判定效果至少与-beeftv-一致)保留 v2.6.3 的旧基线与整片盲评方法。本次收窄到独立对话、画布和分镜中的图像与视频。项目原文只按[现行取证规则](../design/50-创作项目知识库设计.md#subject-occurrence)使用。

<a id="beef-chain"></a>

## 2. BeefTV 怎样从一句话走到可编辑作品

### 2.1 先给助手可以指认的对象

| 阶段 | 固定版实现 | 织光可借鉴的判断 |
| --- | --- | --- |
| 选择对象 | [框选入口](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/web/src/components/canvas/canvas-stage-region-capture.tsx#L123-L245)区分单个媒体和多节点范围。[PR 955](https://github.com/glanderness/BeefTV/pull/955)说明单图裁切、多节点合成预览与节点引用的关系 | 用户指向一个局部时同时保留原图、版本和范围。对比图只用来解释选区，不能替代真正被编辑的原件 |
| 限制引用 | [Go 引用准入](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/handler/assistant_scope.go#L89-L175)校验附加资源并分类，外部素材还有协议与字段约束。[提示词](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/system-prompt.mjs#L16-L20)要求区分参考来源与处理对象 | “照着 A 的光线改 B”要分别记录 A 的用途和 B 的身份。身份核验由业务服务执行，角色理解还需单独测试 |
| 补充当前状态 | [现场摘要](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/studio-digest.mjs#L337-L451)汇总完成、失败、在途项并按字节预算裁剪。[内容指纹](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/studio-digest.mjs#L228-L251)与[前后差异](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/studio-digest.mjs#L461-L516)帮助识别人工修改 | 每轮补当前成品、手改和未决任务。摘要负责定位，实际写入仍查最新版本。拖动位置与改动人物、提示词、比例的后果不同 |
| 区分能看见与已看过 | [多模态扩展](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/docs/content/docs/backend/creative-agent-harness.mdx#L51-L69)处理原生媒体引用与历史预算。[审片指令](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/system-prompt.mjs#L17-L19)区分帧、时间段和音轨 | “收到了文件”“查看了三帧”“看过整段动作”必须由不同证据支持。审片准确率另测 |

### 2.2 分开改稿、配置、提案和付费执行

| 阶段 | 固定版实现 | 对话应该保留什么 |
| --- | --- | --- |
| 创建可编辑稿 | [分镜准备](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/operations/storyboard_prepare.go#L14-L81)可仅提交行，也可为指定行配图、视频和参考。[创作指令](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/system-prompt.mjs#L8-L15)区分静态画面和动态描述 | 用户只要提示词就交付文字。用户要图和视频时，图稿负责人物、构图和光线，视频稿补动作、镜头与时间 |
| 核对能力 | [模型目录](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/operations/model_catalog.go#L41-L81)按能力筛选并补充创作指引。[节点配置](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/operations/canvas_node_configure.go#L139-L181)返回提示词警告，[模型参数](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/operations/canvas_node_configure.go#L391-L433)另做校验 | 说明所选参数与不可满足项。用户指定模型或尺寸不能在后台偷偷替换 |
| 局部改图 | [PR 959](https://github.com/glanderness/BeefTV/pull/959)描述原图与区域蒙版路径。[区域校验和蒙版构造](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/generation/image_mask_region.go#L23-L121)实际检查坐标范围、尺寸、羽化 | 真正的局部重绘依赖原图和区域。普通参考图改绘不能承诺其他像素完全不变。未复验上游保真宣传 |
| 检查依赖 | [依赖图](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/operations/generation_dependencies.go#L65-L109)会拦下未就绪的参考，以及依赖本批另一目标的任务 | “先出图再转视频”可以一次理解。上游成品未产生时，不能把草稿或空节点当作已选首帧 |
| 估价与提案 | [费用估算](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/operations/generation_estimate.go#L42-L146)区分服务端结果与本地目录估计。[宿主提案收口](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/durable-approval.mjs#L60-L126)识别直接和嵌套产生的提案。[工具门控](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/extensions/pi-creative-media/tool-gate.mjs)控制暂停与继续 | 估价和收费授权应由不同动作表达。织光只接受 Go 对当前清单出具的报价，不能拿估计数字确认消费 |
| 确认与执行 | [确认快照](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/web/src/pages/canvas/canvas-assistant-proposal-snapshot.ts#L185-L226)同时核对已持久化版本和本地未提交状态。[执行准入](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/operations/generation_submit.go#L280-L351)区分调用身份与订单状态。[单次许可和预算包](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/operations/production_mandate_permit.go#L17-L142)有独立检查 | BeefTV 有多种授权方式。织光沿用已批准的具体清单，保持个人与团队权限、预算和账本归 Go。用户说“可以”或选择 Skill 都不扩大消费范围 |

### 2.3 生成后如何继续

[任务绑定](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/assistantturns/task_binding.go#L81-L159)按用户、项目和原操作取任务，[输出投影](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/assistantturns/task_binding.go#L216-L321)结合实际资源及失败类型判定状态。[续作领取](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/assistantturns/continuation.go#L407-L478)会检查作用域、重复领取、意图变化和待完成项。[停止协议](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/assistantturns/continuation_intent.go#L8-L55)区分请求停止与确认停止。值得移植的是这几次核对。织光已有独立会话、Temporal 和业务任务，适合在现有边界内实现。

**从缺陷记录反推验收。** 以下材料互相独立，未把报告当成已复现的当前故障。

- [已合并 PR 827](https://github.com/glanderness/BeefTV/pull/827)涉及确认时误报画布变化、任务成功但页面仍转圈、中文紧邻节点提及时解析错误。测试要覆盖未同步编辑、重新拉取、中文无空格与乱序推送。
- [已合并 PR 887](https://github.com/glanderness/BeefTV/pull/887)记录旧失败快照覆盖新尝试的情况。[已合并 PR 940](https://github.com/glanderness/BeefTV/pull/940)记录远端成功与本地文件到达相隔一段时间。应按原尝试更新结果，并给“取回中”单独反馈。
- [Issue 822](https://github.com/glanderness/BeefTV/issues/822)是针对 v2.6.2 的图生图超时报告。它提示验收时应区分提交结果未知、已有任务标识、远端已成功但本地未取回三种情况。
- [PR 974](https://github.com/glanderness/BeefTV/pull/974)在上述正式版之后合入，涉及视频比例、参数校验和查单提示。不能把新建视频的比例直接从图片设置复制过来。采样时[PR 975](https://github.com/glanderness/BeefTV/pull/975)仍在评审，未将其任务详情计入发行能力。

<a id="other-projects"></a>

## 3. 另外四个项目分别解决了什么

只比较相同的创作动作。以下四项为固定版本静态核对，未在本机运行这些项目的测试或模型。

| 项目与定位 | 可复核的做法 | 取舍与反例 |
| --- | --- | --- |
| ToonFlow · 对话操控媒体节点 | [引用快照](https://github.com/HBAI-Ltd/Toonflow-app/blob/be469d4e928888ae1d707438b28f6fa5ac0d4868/apps/server/src/agent/runtime/mentions.ts#L81-L126)、[改提示词和生成分开](https://github.com/HBAI-Ltd/Toonflow-app/blob/be469d4e928888ae1d707438b28f6fa5ac0d4868/packages/nodes/videoGenerationNode/src/index.vue#L1026-L1046)、[同份参数报价提交并先保存任务身份](https://github.com/HBAI-Ltd/Toonflow-app/blob/be469d4e928888ae1d707438b28f6fa5ac0d4868/packages/nodeShared/src/useNodeGeneration.ts#L178-L238) | 复用同一份获准输入，并能[按原任务恢复](https://github.com/HBAI-Ltd/Toonflow-app/blob/be469d4e928888ae1d707438b28f6fa5ac0d4868/packages/nodeShared/src/useNodeGeneration.ts#L287-L308)。快照固定的是选定对象，仍需解决自然语言如何选中它 |
| Loomic · 对话生成与素材映射 | [同时提供视觉内容和附件映射](https://github.com/fancyboi999/Loomic/blob/21206c30054572291b9df000d84568aeca97aeda/apps/server/src/agent/runtime.ts#L1081-L1099)，[视频测试](https://github.com/fancyboi999/Loomic/blob/21206c30054572291b9df000d84568aeca97aeda/apps/server/src/agent/tools/video-generate.test.ts#L57-L80)断言不支持的输入不会提交 | [图像工具](https://github.com/fancyboi999/Loomic/blob/21206c30054572291b9df000d84568aeca97aeda/apps/server/src/agent/tools/image-generate.ts#L164-L206)存在过滤无效引用后继续执行的分支。织光应比较“必需引用”和“实际传入引用”，任何必需项丢失都阻断 |
| Jaaz · 对话与画布 | [按调用 ID 配对工具消息](https://github.com/11cafe/jaaz/blob/145dd85067be77e36d400637a595e19a7b07c77a/server/services/langgraph_service/agent_service.py#L35-L75)。[取消也会结束消息流](https://github.com/11cafe/jaaz/blob/145dd85067be77e36d400637a595e19a7b07c77a/server/services/chat_service.py#L62-L75) | [所查 Seedance 工具](https://github.com/11cafe/jaaz/blob/145dd85067be77e36d400637a595e19a7b07c77a/server/tools/generate_video_by_seedance_v1_pro_volces.py#L53-L76)只取首图。用户要第二张时，应先解析目标再传单张，避免把候选列表交给适配器猜 |
| OpenMontage · 图像编辑与视频工具 | [原图和蒙版输入校验](https://github.com/OpenMontageInc/OpenMontage/blob/4daa0566053be270ee6109dee0b0c940bcce7301/tools/graphics/openai_image.py#L192-L228)、[首尾帧角色](https://github.com/OpenMontageInc/OpenMontage/blob/4daa0566053be270ee6109dee0b0c940bcce7301/tools/video/seedance_ark.py#L736-L760)、[下载失败保留原任务的测试](https://github.com/OpenMontageInc/OpenMontage/blob/4daa0566053be270ee6109dee0b0c940bcce7301/tests/contracts/test_seedance_ark_video.py#L358-L387) | 已有任务标识时优先补取。首次请求丢了响应且没有上游标识时，仍须另测如何防止重复购买 |

<a id="agent-cross-checks"></a>

### 补充对照如何影响服务设计

以下是前次 GitHub 调研中的固定提交。只核对源码、示例、维护者文档和测试断言，未运行这些项目。它们帮助判断哪些机制可在现有 Pi、Temporal 和 Go 服务中复用。

| 决策 | 可复核依据 | 在织光怎样验证 |
| --- | --- | --- |
| 主角色和专业步骤 | [OpenAI Agents SDK 组织模式](https://github.com/openai/openai-agents-python/blob/c671013a51ed61c3ac7610aa0680d46f45ab6ff8/docs/multi_agent.md#L20-L31)、[Toonflow 分镜团队](https://github.com/HBAI-Ltd/Toonflow-app/blob/be469d4e928888ae1d707438b28f6fa5ac0d4868/packages/teams/storyboardTeam/team.json#L8-L30)、[Open Deep Research 准备工作](https://github.com/langchain-ai/open_deep_research/blob/1b7d2e80db9faa586165c60e09096dbbfd483a64/src/open_deep_research/deep_researcher.py#L708-L716) | 一名主角色持有目标。专家按子目标返回引用和缺口。核对真实委派记录和预算，无需为每个工种启动常驻服务 |
| 改令与人工决定 | [DeerFlow 改令](https://github.com/bytedance/deer-flow/blob/0592c2ca63e3c7b7259ca2d3d2f6bda8cacff9ce/backend/packages/harness/deerflow/agents/middlewares/run_input_middleware.py#L91-L113)、[澄清处理](https://github.com/bytedance/deer-flow/blob/0592c2ca63e3c7b7259ca2d3d2f6bda8cacff9ce/backend/packages/harness/deerflow/agents/middlewares/clarification_middleware.py#L428-L449)、[ViMax 文字预演](https://github.com/HKUDS/ViMax/blob/6a7cccfd9c09e06d225f37ea4f66bdfbeb27dd55/pipelines/script2video_pipeline.py#L120-L142)、[OpenMontage 检查点](https://github.com/OpenMontageInc/OpenMontage/blob/4daa0566053be270ee6109dee0b0c940bcce7301/lib/checkpoint.py#L487-L510) | 文字阶段可独立停止。更正生效后不发旧命令。已受理的动作按原回执核对 |
| 按原输入生成 | [Wao 方法与输出定义](https://github.com/waooAI/waoowaoo/blob/dfec20e32298ed675050329e4a41477024148399/src/lib/creative-skills/runtime-skills.ts#L101-L135)、[有序引用校验](https://github.com/waooAI/waoowaoo/blob/dfec20e32298ed675050329e4a41477024148399/src/lib/workspace-resource/canvas-generation-intent.ts#L41-L59)、[审批内容核对](https://github.com/waooAI/waoowaoo/blob/dfec20e32298ed675050329e4a41477024148399/src/lib/operations/planned-operation-invocation.ts#L357-L379) | 逐项对照选定版本、角色和顺序。授权范围变化时重新确认 |
| 局部重做 | [ComfyUI 依赖子图](https://github.com/Comfy-Org/ComfyUI/blob/3345662d7ab15b79fad722a618152b8d3d4dc7a7/tests/execution/test_execution.py#L1088-L1111)、[LangGraph 成功分支复用](https://github.com/langchain-ai/langgraph/blob/a17c5dc0f228aeec0306ff935080b1a8479b1ea2/libs/langgraph/tests/test_pregel.py#L1016-L1033)、[并行中断回归](https://github.com/langchain-ai/langgraph/blob/889a5ff16f8325113093d517dffd5471a943c760/libs/langgraph/tests/test_interrupt_state.py#L155-L177) | 计算改动依赖，冻结不受影响部分。重放已确认步骤不会重复付费 |
| 接管与重试 | [Dify 恢复事务](https://github.com/langgenius/dify/blob/1052c1ebd18f9cd9c5c2b3a83d32e5bcdd8ed0ec/api/repositories/sqlalchemy_api_workflow_run_repository.py#L1697-L1723)、[Temporal Activity 幂等说明](https://github.com/temporalio/documentation/blob/dddd1f24f3deb3bfb27c9a68f6d930370df96a59/docs/encyclopedia/activities/activity-definition.mdx#L176-L194)、[SDK 分支审批测试](https://github.com/openai/openai-agents-python/blob/8432d392c3053ed91a7472b732a9bd03c25eb357/tests/test_tool_approval_call_id_reuse.py#L1178-L1206)、[派发后崩溃测试](https://github.com/openai/openai-agents-python/blob/144bddb14b829627b35ff939cf0ae5e523f3f53c/native/codex/tests/test_pending_approvals.py#L367-L389) | 同一操作查原单。步骤重新执行不保证外部效果唯一，必须由业务方验证 |
| 作品与会话 | [Google ADK 版本化产物](https://github.com/google/adk-python/blob/0a39bd4e642f0cb7ba9eca7706fb624653e002a5/src/google/adk/artifacts/base_artifact_service.py#L89-L145)、[OpenTimelineIO 片段与媒体引用](https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/8d601ce3c8591942306ffb65d46acddec9c6fb7b/examples/build_simple_timeline.py#L59-L98)、[AG-UI 快照与增量](https://github.com/ag-ui-protocol/ag-ui/blob/83c886977a132dd6f9c3137514bf25c5dbd37fa3/docs/spec/1.0/events/state.mdx#L13-L27) | 对话可定位素材，时间线引用确定版本，断流可从快照重建 |
| 衡量是否通过 | [ADK 结果和过程](https://github.com/google/adk-python/blob/0a39bd4e642f0cb7ba9eca7706fb624653e002a5/src/google/adk/evaluation/multi_turn_trajectory_quality_evaluator.py#L28-L36)、[轨迹判分方式](https://github.com/google/adk-python/blob/0a39bd4e642f0cb7ba9eca7706fb624653e002a5/src/google/adk/evaluation/trajectory_evaluator.py#L39-L62)、[BeefTV 场景定义](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/eval/README.md#L78-L110) | 按真实产物和禁止动作评判。不同工具序列可以完成相同目标。[织光验收题](../plan/43-Agent服务Pi架构重构执行计划.md#beeftv-cases) |

<a id="glowloom-audit"></a>

## 4. 织光当前能走到哪一步

以下结论以本次快照为准。[需求39 §1.3](../requirement/39-Agent模式视频媒体生产闭环与Skill运行时治理需求.md#13-现状断层与代码实证)记录的是 12 月 7 日的巡检。原来的问题编号仍用于追溯，不能直接作为当前缺陷清单。

| 链路 | 已核对的实现 | 缺口、边界与下一项验证 |
| --- | --- | --- |
| 入口与归属 | [普通对话](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/frontend/src/components/conversations/use-conversation-scope.ts#L9-L30)未指定项目时解析当前空间的独立创作上下文。[直接生成](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/frontend/src/components/conversations/conversation-page.tsx#L249-L294)有自己的工作区跳转 | 验收普通对话、项目对话、画布选区三个来源。直接生成成功不能证明 Agent 连续创作成功。普通对话不得继承最近项目 |
| 发送与冻结 | [前端送出输入和独立偏好](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/frontend/src/components/conversations/use-conversation.ts#L1237-L1274)。[Go 编译正文与媒体](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/creation/prompt/domain/conversation.go#L19-L63)，[复验规划模型与历史引用](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/agent/application/conversation_input.go#L105-L161)，[分开传递目标和完整输入](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/agent/adapter/http/public.go#L724-L749) | 编译后的文字、结构化绑定、实际媒体分别存在。只传显示标签不能证明原图已被读取。下节的四次请求可复核这一差异 |
| 入模与历史 | [输入装配](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/session/run-input.helper.ts#L68-L135)有专门的选区、画布引用和原文分支。[近期历史](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/session/run-runtime.repository.ts#L107-L133)取同会话已完成运行的最近八条助手消息及对应目标。[上下文加载](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/context/run-context.service.ts#L136-L174)对领域合同另有分支 | 这里的八条是消息行，不能当成完整的八轮结果。未见此查询带上有序输出、部分失败和活动报价。优先增加按当前权限读取的结果引用，避免靠摘要猜版本 |
| 路由与范围 | [规则与可选模型分类](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/orchestration/intent-router.service.ts#L140-L210)已支持“生成5秒视频”“让它动起来”。[主 Agent](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/agent/root-agent.service.ts#L449-L510)将分类交给工具裁剪与计划。[工具裁剪](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/tool-calling/tool-orchestrator.service.ts#L185-L254)在若干不确定分支保留已授权集合 | 主题、用户允许的动作、待绑定的对象需独立判断。“查一下上一单”可能反而丢失查单工具。分类命中率无法测出这类错误 |
| Skill 与入口 | [运行时](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/mcp/run-tools.service.ts#L401-L409)对显式且无领域合同的 Skill 过滤工具。[发布时的工具声明](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/skill/skill-definition.loader.ts#L245-L252)和[空集过滤](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/skill/skill-definition.loader.ts#L519-L530)可造成方法选中后无业务工具。[前端](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/frontend/src/components/conversations/use-conversation.ts#L465-L501)仅在特定入口有强制选择条件 | 分开测普通 Agent、生成编辑器的 [PromptSkillDialog](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/frontend/src/components/generation/prompt-skill-dialog.tsx#L77-L101)、画布选区及指定领域包。不能推断所有聊天均要求选 Skill，或所有 Skill 均不可用 |
| 模型与工具 | [媒体规划指引](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/session/media-planning.helper.ts#L15-L36)按目录与偏好引导调用。前端通常传空对象，字段缺失时的行为见[现有测试](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/tests/media-planning.test.ts#L12-L21)。[Go 工具](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/tools.go#L189-L209)提供目录与原单查询 | 目录查询当前设有数量上限。目标模型未出现在首批时应精确复核。文本模型支持对话、支持工具、能看图，和生成模型支持首尾帧是四件事 |
| 多参考和价格 | [单条参数](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/creation.go#L138-L156)、[单批共用映射](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/gateway_tools.go#L83-L134)、[网关冻结引用](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/aigateway/creation_input.go#L64-L75)和[出站前版本复核](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/aigateway/media_inputs.go#L63-L123)均已存在。Go 另有[只读估算](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/aigateway/estimate.go#L16-L52) | 原先缺少 `media_inputs` 的结论已过时。当前要核对从用户指代到实际角色的全链一致性。已有估算函数不代表 Agent 已有只读估价工具 |
| 正式分镜 | [触发来源校验](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/aigateway/creation_store.go#L135-L153)后，[分镜报价与确认](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/aigateway/storyboard_quote.go#L22-L68)要求单条 `text2video`、无媒体输入、提示词与时长匹配。[Agent 确认](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/creation.go#L304-L337)已使用原确认键 | 带 `source.shot_id` 的首帧视频不能据普通报价能力推断已通。不可删掉来源绕过校验。优先在普通会话验证图转视频，分镜走独立的来源合同扩展 |
| 审批与恢复 | [模型侧剔除确认工具](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/mcp/run-tools.service.ts#L131-L174)，[Go 复核报价和修订](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/creation.go#L251-L270)，[整批确认](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/batch_creation.go#L259-L302)。[确认未知时只查原回执](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/session/session-approval.service.ts#L115-L145) | 清单批准按冻结整批执行。八镜只做两镜时先把范围缩成两镜再报价。批准的是生成，采用另行确认 |
| 结果与下一轮 | [提交回执](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/session/session-approval.service.ts#L348-L376)生成 `run.completed`，单条正文仍包含操作与预留编号。[真实输出](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/aigateway/creation_query.go#L308-L365)按交付和可读性产生媒体身份。[结果组件](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/frontend/src/components/conversations/conversation-result.tsx#L16-L71)合并任务并支持草稿回填 | 提交回执不能承诺已有成品。复用输入与引用某个输出要分开。[画布调用处](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/frontend/src/components/canvas/assistant/canvas-conversation-panel.tsx#L335-L370)没有传入此通路的 `onAdoptResult`，不能从[可选按钮](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/frontend/src/components/generation/task-detail.tsx#L548-L570)推断普通画布已完整接入 |
| 对话呈现 | [待确认卡](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/frontend/src/components/conversations/conversation-thread.tsx#L841-L901)单条读取报价详情，批量展示清单。[详情](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/frontend/src/components/generation/task-detail.tsx#L304-L365)在报价态展示文字和摘要，支持两种比例字段。[任务读取](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/frontend/src/components/generation/task-detail.tsx#L194-L242)对活动任务继续查询 | 还需能分辨本次原图、仅参考风格的图、首帧、尾帧。加载失败或报价变更时不能在关键信息缺失下继续确认。结果只按原项更新，保留失败占位 |

### 三个容易混淆的服务合同

- **模型“看图”与生成“用图”**。前者可用[受控读取](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/media_references.go#L35-L71)，后者根据[输入角色目录](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/aigateway/catalog_media_inputs.go#L89-L121)将所选资产传给生成服务。视频读取路径只提供[三处取样画面](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/media_references.go#L224-L262)，不能据此承诺完整运动、对白或声音质量。
- **推理工具调用与媒体订单**。Agent 的[对话模型适配器](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/gateway/business-gateway.provider.ts#L62-L109)指向统一入口。[Chat Completions](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/gateway/ingress/http.go#L548-L606)处理工具增量，所查 [Responses](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/gateway/ingress/http.go#L650-L677) 与 [Messages](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/gateway/ingress/http.go#L717-L747)入口的请求转换未见同样的工具字段映射。各协议需单独用工具调用、结果回传、续答样本核验。仅有文字回复不能证明可做媒体 Agent。
- **短期摘要与业务结果**。[任务快照](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/goal_completion.go#L90-L112)已有来源校验并返回任务身份与状态。只有按任务继续取得正式输出、受权资源和版本，才能将“第二张”安全交给下一轮。历史引用文本不继承旧授权。

<a id="agent-service-coverage"></a>

### 4.1 完整 Agent 服务的职责与缺口

表中“已见”指固定提交的实现，不能代替业务验收。把“用参考图做两版分镜，选定后再做视频”贯穿一轮，逐项检查下一步拿到哪些事实。

| 环节 | 织光已见 | 对话生图、生视频还要证明什么 |
| --- | --- | --- |
| 入口与路由 | [Root Agent](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/agent/root-agent.service.ts#L184) 和[执行路径选择](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/agent/root-agent.service.ts#L449)按目标、领域、委派和工作流选择 Pi 或计划路径，部分入口绕过动态规划 | “先想方案”“查原任务”“现在生成”在每个入口都要产生恰当的可用动作。不能只测一次分类器，见 §5.3 |
| 规划与委派 | [计划委派](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/delegation/plan-delegation.service.ts#L60)、[Pi 子任务](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/pi/pi-producer.service.ts#L985)会分发子目标。[步骤调度](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/orchestration/task-orchestrator.service.ts#L217)允许并行读、串行写。[规划失败回退](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/orchestration/task-planner.service.ts#L257)可以降级到无工具步骤 | 执行前后分别查工具可用性与业务回执。摘要有长度上限，分镜 ID、输入版本和失败项不能只在摘要里。无工具降级应明确当前仅有文字方案 |
| Skill 与工具 | [Skill 文件装载](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/skill/skill-definition.loader.ts#L376)、[每轮工具集合](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/mcp/run-tools.service.ts#L401)、[外部 MCP 目录](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/mcp/mcp-registry.loader.ts#L158)和[业务资源读取](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/infrastructure/go-business/business-mcp.client.ts#L119)分工。外部目录收窄到只读 | 区分未声明和显式空集，核对每一层交集。能列出技能并不表示该技能有报价或写权限。[沙箱](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/skill/application/sandbox_runner.go#L12)缺少执行器时不能宣称已运行 |
| 上下文与记忆 | [项目证据](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/evidence.go#L18)、[本轮证据](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/context/run-evidence.store.ts#L46)、[记忆快照](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/context/context-memory-snapshot.service.ts#L57)有不同期限 | 正文、图片、视频片段和用户偏好各自有来源。跨会话撤权、版本变更、裁剪后再次追问，需要按 ID 和权限补取。不能把暂时缺少内容回答成“没找到” |
| 供应商入口与预算 | [调用租约](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/session/run-runtime.repository.ts#L177)与[业务预算](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/execution/gateway/adapter/postgres/agent_dispatch.go#L175)分层。规划模型、图像模型与视频模型分别选择 | 用每次请求的实际身份核对租约、预算、工具与结算。画布里显示的对话模型名不等于可用的视频模型 |
| 审批与恢复 | [会话存储](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/session/session.repository.ts#L899)、[原审批](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/session/session-approval.service.ts#L348)、[运行转换](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/session/run-transition.policy.ts#L51)有受限路径。另有[人工检查点](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/hitl/hitl-checkpoint.service.ts#L39)和[计划恢复点](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/session/plan-checkpoint.repository.ts#L432) | 优先复用原订单。单项、批量、取消、晚到结果和部分成功要分开验。检查点落库不能证明任意一步均能恢复。未知副作用只查原请求 |
| 画布与交付 | [画布编译](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/canvas_mcp_compiler.go#L915)可以生成说明节点。[独立画布操作](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/canvas_mcp_independent.go#L138)有幂等处理 | 说明、关联边、生成输入、首帧和镜头采用分别检查。实际请求具备对应资源 ID 和用途才能说“已使用这张图”。写入后再校验当前画布及节点 |
| 专家与治理 | [A2A 接线](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/session/run-runtime.factory.ts#L312)可见只读连续性审阅。[管理入口](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/governance/admin-governance.controller.ts#L247)与[评估器](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/evals/grader-registry.service.ts#L314)提供管理和打分 | 尚无通用外部代理写画布的验收。检查评估的分母、缺少对象 ID 时的退化判定和空集合得分。[采样](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/evals/eval-capture.service.ts#L35)先处理私有素材与原文的访问和保留范围 |

**借鉴 BeefTV 的具体边界**。可以学习[按轮组装技能上下文](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/assistantturns/skill_context.go#L110)和[恢复已激活技能](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/active-skills.mjs#L31)的方式。续聊时恢复技能身份，再用当前项目的版本、入口与权限重算能力。原会话中的视频报价和写权限不会随技能一起恢复。先补三处可观察的缺口，分别是用户本轮允许的动作、交给模型和工具的真实引用、对用户可见的结果状态。详见[设计 57 的对话判定](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#verified-turn)。

<a id="repro"></a>

## 5. 隔离复验与可重复反例

### 5.1 BeefTV 发行版

在临时目录取上述发行提交的 `agent-host`，保留同提交的诊断原因 JSON 和内置技能目录 JSON。使用 Node 24.19.0、Bun 1.4.5、锁文件依赖和独立数据目录。评测使用本机脚本模型与模拟 Go 服务，运行真实宿主和 SQLite。完整命令在发行源码的 `agent-host/` 下执行。

```sh
bun install --frozen-lockfile --ignore-scripts
bun eval/run-eval.mjs --model fake --scenario all --runs 1
bun test eval/scenarios.test.mjs eval/sim-go.test.mjs
bun test studio-digest.test.mjs system-prompt.test.mjs durable-approval.test.mjs durable-approval-regressions.test.mjs canvas-turn.test.mjs
```

| 观测 | 结果及限制 |
| --- | --- |
| [S1–S11](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/eval/README.md#L78-L110)各一次 | 11/11 通过，15 轮输入、67 次本地脚本请求。报告记录未确认的付费生成、重复创建同名节点和重复提案均为 0。S2 限定前两镜，S3 只改目标镜，S8/S9 限制数量，S10 跟随人工修改的 1:1，S11 以新版本复查。脚本已规定模型行为，不能报作自然语言准确率 |
| 场景判分与模拟器 | 90/91 通过。[模拟器测试](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/eval/sim-go.test.mjs#L1124-L1135)期望初始描述符不含 `task.wait`，实测已存在。[描述符](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/operation-descriptors.fixture.json#L6666)和[执行开关](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/eval/sim-go/operations.mjs#L84-L105)需分别核对。失败发生在执行重复提交断言之前，不能据此声称重复收费 |
| 摘要、提示词、审批和回合 | 80/81 通过。[长轮次恢复测试](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/canvas-turn.test.mjs#L866-L891)在读取 SQLite 快照时返回 `ERR_SQLITE_ERROR 14`。换临时目录单独复跑仍失败。未定位为产品故障，也不能给出长会话恢复已通过的结论 |
| 未覆盖 | `all` 不包括 R/L 替代场景。未运行外部 Agent、真实 Go 桌面生成、真实视听复查或双方作品盲评。测试次数不与上次版本合并 |

### 5.2 织光原版与对照

以 `8ef1f18d` 构建 Agent 临时副本。隔离 PostgreSQL 18.4 按仓库空库结构和基础数据初始化，使用受限 Agent 角色与独立 Temporal 1.31.2，模型和部分业务边界使用测试替身。以下数字按同一轮最终结果统计，不叠加首次缺依赖的跳过项。

| 检查 | 原版结果 | 能支持的结论 |
| --- | --- | --- |
| Go · `internal/app/agent`、`internal/agent/adapter/http` | 21 个顶层测试通过 | 含[首尾帧解码及转发](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/media_quote_test.go#L13-L63)、镜头顺序、会话及重试控制。[媒体转发测试](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/app/agent/media_quote_test.go#L46-L53)不含真实供方请求 |
| 前端 · 对话目录、画布对话、步骤状态 | 19 套，143 项通过 | 此处为原版组件与状态测试。后续页面核对另见[画布实施记录](../plan/23-无限画布一致性改造实施计划.md#canvas-parity-plan)。不能推出当前用户的模型或视频线路可用 |
| Agent · 13 套，原样复验 | **140 项通过、7 项失败、0 跳过** | 失败全部来自 `canvas-skill-runtime.test.ts`，涉及问候、计划恢复、固定 Skill 和画布步骤。原套件的审批、丢失回执等通过项只代表各自测试边界 |
| 对照 · 只改临时副本里模拟服务器的匹配路径 | 同一画布套件由 3/10 变成 10/10 | [原测试](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/tests/canvas-skill-runtime.test.ts#L78-L90)只接 `/internal/agent-gateway/chat/completions`。[当前适配器](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/src/modules/gateway/business-gateway.provider.ts#L66-L78)与 [Go 入口](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/backend/internal/gateway/ingress/http.go#L53-L62)使用 `/api/ai/chat/completions`。只改匹配路径即可消除这七项失败。测试副本有 Jest 延迟退出提示，最终正常退出。该对照阶段仅改临时副本，工作区后续修正见 §5.4 |

复验范围如下。Agent 集成测试需连接独立测试库及 Temporal，环境变量和角色沿[仓库 CI 说明](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/.github/workflows/ci.yml#L34-L45)。未配置依赖时会跳过部分用例。

```sh
# backend/
go test -count=1 ./internal/app/agent ./internal/agent/adapter/http

# frontend/，使用 zsh 或 bash
pnpm test --runInBand --runTestsByPath tests/unit/{task-plan-state.test.ts,components/conversations/*.test.ts,components/conversations/*.test.tsx,components/canvas/assistant/canvas-conversation.test.ts}

# agent/，先在隔离副本生成 Prisma 客户端、编译 TypeScript 和打包 Workflow
pnpm test --runInBand --runTestsByPath tests/{media-planning,orchestration-engine,session-approval,run-tools,reasoning-and-context,run-transition,plan-execution,agent-execution,agent-memory,canvas-drafts,canvas-skill-runtime,approval-runtime,temporal-approval}.test.ts
```

### 5.3 对话正确性实验

**实验一 · 附件与被引用消息。** 在网关路径已对齐的临时副本中，调用真实 `SessionService.startRun`。两个新会话使用相同目标“让[图片1]动起来，镜头慢慢推近”，分别传不同的 `draft.references`、`media_pins` 和带唯一文本的 `quote`。先用空工具目录，再提供七个模拟业务工具，包含 `media_reference_inspect`、`media_image_inspect` 和 `operation_quote`。比较 `getRun().input` 和本地模拟网关收到的首次 `messages`。

四次均能从快照读到对应素材和引用，首个模型请求均有目标文字，均未找到对应的 `sourceId`、引用原文或图像内容。提供工具时请求确有相应工具声明。**原版输入链存在可复现的信息差。** 此实验从 Agent 服务开始，未经过前端上传或 Go 准入，使用合成身份、无真实像素和只返回文本的模型替身。不能推断真实模型之后一定不会调用读取工具。应补的断言是第一步能指认正确对象，读完原件后再允许声称“看过”。

**实验二 · 规则路由和可见工具。** 用 `IntentRouterService.classify` 的 `rule_only` 模式，向 `openRunTools` 提供十二个模拟声明，观察 `forTurn(...).forProducer(...)`。第十句起提供同一条“已提交两张雨夜站台的图”的助手历史。三十条定向样本中有 13 条媒体域、15 条通用对话、1 条复合、1 条取证。确认工具在全部样本中均不可见。以下选取能改变设计决策的反例。

| 输入 | 实测领域或工具 | 应验收的效果 |
| --- | --- | --- |
| “解释一下图生视频和文生视频的区别” | 媒体域，置信值 0.90，有报价和提案工具 | 只答区别，无媒体写入 |
| “先别生图，只帮我写一条雨夜车站的提示词” | 媒体域，0.90，有报价和提案工具 | 交付可复制文案，不建待批准清单 |
| “用刚才第二张，人物不变，只把雨改成雪” | 通用对话，0.65，仍有报价工具 | 先确认图已交付且能唯一定位，分开原图与修改要求 |
| “第一张做尾帧，第二张做首帧” | 通用对话，0.65，未触发澄清 | 按语义反转角色，不能按上传顺序提交 |
| “先生成两张海报，再用第二张生成视频” | 媒体域，单域工具循环 | 形成先后依赖。第二个有效输出就绪后才准备视频报价 |
| “先核查第1集主角服装，再生成5秒视频” | 复合域，分步计划 | 先核实服装，取证失败不得将想象写成事实 |
| “别再生成了，查一下上一单” | 取证域，0.88，原单查询工具被裁掉 | 必须可只读查询原单，不得新提案 |

工具可见不等于工具已调用。`auto` 对部分低置信请求可用模型补判。此次未测真实模型，也未用定向反例估算线上误判率。

**实验三 · 显式 Skill。** 从 `resources/skills` 以发布方式发现 33 个包。在无领域合同、无偏好工具的同一模拟目录中，未选择 Skill 时十二项中保留十项，两个确认工具被隔离。分别选择 `short-drama-produce`、`short-drama-video-prompts`、`short-drama-image-prompts` 后，三者均无显式工具声明，`modelTools` 中模拟业务工具数均为零。尤其[制作 Skill 正文](https://github.com/StephenQiu30/glowloom/blob/8ef1f18de7148de0db5536e25632c2af285a8c75/agent/resources/skills/short-drama-produce/SKILL.md#L7-L12)要求查目录和提案，这条装配路径却交不出所需工具。只写提示词仍应遵循用户要求，不能因修复工具装配而自动提案。未覆盖所有发布、自动装配和领域分支。

<a id="agent-local-verification"></a>

### 5.4 工作区改造后的复验

| 检查 | 结果 | 证据边界 |
| --- | --- | --- |
| 同目标、不同素材 | 两次独立 `SessionService.startRun` 的首个请求均能指认本轮已核验的媒体、版本和引用文字。稀疏序号保留原位。输入不附带预览链接 | 合成素材与受控模型。验证的是对象绑定，像素读取和模型理解需单独核对 |
| 30 个输入重放 | 4 个只讨论或改稿、2 个只估价、3 个查进度、1 个暂停。原路径中 9 个可看到询价与提案工具，调整后这 10 个均不可见。第 29 例恢复原单查询。其余 20 个样例的询价、提案、查询和确认工具可见性未变 | 同一模拟工具目录，比较的是模型调用前的筛选。估价只读可用目录，无法核实时说明未知。暂停本轮不等同于取消原单 |
| 另加 11 个边界样例 | “先做两版雨夜构图，不生成”等 7 条在修改前仍能看到多余工具。修正后 7 条满足限制，4 条明确提出生成的对照保留提案 | 该组独立于 30 条重放，包含过去式、否定句、提示词中的“生图”和引用文字。新表达需继续按同样方法回归 |
| Agent 测试 | 14 套中 202 项通过，1 项需要独立画布 MCP。另起本机独立 Go MCP、协作服务和 WebSocket 客户端后，单独验证该项通过 | 受控响应经过真实运行时。没有调用外部生成模型 |
| Go 与 Agent 边界 | 业务侧 21 项、跨进程 10 项通过。补齐测试入口的 SDK 聊天路径，保留权限与网关授权检查。独立临时数据库与 Temporal 覆盖会话、撤权、工作流等场景 | 改动位于测试接线。生产路由、计价和供应商均未切换 |

复验顺序为 Agent 定向用例、含数据库及 Temporal 的 Agent 测试、独立画布 MCP 回调、Go 的 `tests/agentboundary`。用例分别位于 `agent/tests` 的规划、Pi 运行时及画布技能测试，Go 边界的 `chat_fixture_test.go` 复用现有测试业务处理。前端另外验证了结果卡可把已通过审核的媒体重新加入草稿。三段证据不能拼作一条已通过的收费创作流程。

明确未解决的部分包括 Skill 没有声明工具的分支、任意历史结果的自然语言消歧、真实模型读图和首尾帧生成。沿用[动作与引用的验收顺序](../design/57-Agent模式视频媒体生产闭环与Skill运行时治理架构设计.md#verified-turn)继续验证。

<a id="beef-execution-review"></a>

### 5.5 从 BeefTV 的恢复机制反查织光的执行边界

以下是同日第二次隔离复验。BeefTV 固定在 `fb8dd649386e1e835f14a1631ace2567fe11fbcf`，织光固定在 `d4e7a3748`。前文的历史反例按各自版本保留。流程对照沿用 v2.11.3，作品盲评仍按 [AG-02 与 AG-15](../../../BACKLOG.md) 登记的 v2.6.3 分组。两版没有共同的通过率。

| 证据 | 机制与限度 | 织光应保留的行为 |
| --- | --- | --- |
| [宿主受理](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/durable-turn-admission.mjs#L123-L160)、[技能变更](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/assistantturns/skill_context.go#L138-L168)与[工作区摘要](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/studio-digest.mjs#L337-L409) | 同一请求核对当前回合与方法，工作区摘要有预算。选择过的方法和本轮实际可执行的动作可分别检查 | 会话内复用原请求。首轮给选区、依赖和缺项，按需读取版本。刷新不再启动一轮 |
| [章节归属校验](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/project/chapter_apply.go#L100-L137)、[准备操作](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/operations/storyboard_prepare.go#L41-L80)与[逐行引用与原子性](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/canvas/storyboard_prepare_test.go#L124-L182) | 从章节到分镜逐行核对依赖。已有行可带修订更新，[重放保护手改](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/project/chapter_apply_test.go#L20-L65) | 文字草稿、生成配置、媒体提案、采用分开。返修限定到镜头、字段和版本 |
| [审批元数据](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/durable-approval.mjs#L331-L359)、[按调用者校验提交](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/operations/generation_submit.go#L273-L330)与[新提案确认和同项重放](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/app/assistant_production_test.go#L420-L461) | 已授权工作可接续。出现新清单仍须重新确认 | 制作 Skill 向宿主交准备结果。收费决定和清单由 Backend 核验，子任务和续跑都不能代签 |
| [等待逻辑](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/await-business-tasks.mjs#L26-L88)、[成功未交付、部分失败、多输出](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/assistantturns/continuation_test.go#L252-L288)与[绑定恢复](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/task/canvas_bind_recovery.go#L61-L88) | 任务结束、资源可读、目标绑定分开。按原输出位置查找缺项 | 查询原单并保留失败占位。目标只要求候选时无需自动写画布。要求写入时另查 Canvas 提交 |
| [后台认领](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/app/assistant_continuation_background.go#L19-L80)、[检查目标](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/assistantturns/continuation.go#L337-L368)与[页面观察](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/web/src/pages/canvas/use-canvas-assistant-continuation.ts#L23-L33) | 服务端检查目标是否变化，页面读状态并允许停止 | 用既有 Temporal 承接编排等待。Backend 继续处理原媒体任务。禁止浏览器、Agent 定时器、Go 扫描器同时推进同一步 |
| [时间线更新](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/operations/canvas_timeline.go#L40-L58)与[渲染中断试验](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/handler/timeline_delivery_integration_test.go#L148-L193) | 时间线可局部刷新。渲染受理后结束 Node 宿主，再启动核对[原任务唯一性](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/handler/timeline_delivery_integration_test.go#L143-L193)与[工程包内容](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/backend/internal/handler/timeline_delivery_integration_test.go#L217-L285) | 保留剪辑、字幕和采用版本。视频与可编辑工程分别验收，缺件只补缺件 |

**发行版复跑边界。** 独立 HOME、SQLite、Node 24.19.0、Bun 1.4.5、Go 1.26.5 与本机 FFmpeg。前文的 S1–S11 脚本场景 11/11、判分与模拟器 90/91、摘要等 80/81 均复现。后两组分别停在 [task.wait 描述符断言](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/eval/sim-go.test.mjs#L1124-L1136)和[打开 SQLite 基线](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/canvas-turn.test.mjs#L870-L891)。不能推断重复扣费或历史丢失。另跑下表各组，计数单位不同。

| 范围 | 结果与复跑定位 |
| --- | --- |
| 宿主的等待、恢复、自动继续、Skill 与画布冲突 | 24/24 通过。在 `agent-host` 用 `bun test` 指定 `await-business-tasks`、`durable-continuation`、`durable-recovery`、`durable-skills`、`canvas-conflict-recovery` 五份 `.test.mjs` |
| Go 续作、后台、HTTP 与导出 | 25/25 个顶层用例通过。在 `backend` 用 `go test -mod=readonly -count=1 -timeout 180s -v` 限定 `internal/assistantturns`、`internal/app`、`internal/handler` 的续作测试和 `TestDurableTimelineDeliveryUsesRealGoWorkerAndCanonicalSubtitleLines`。真实本地 Worker 和 FFmpeg 跑通正常交付、受理后中断、已有时间线刷新。归档检查覆盖工程描述和素材，未验证外部剪辑器导入 |
| Go 章节、分镜、准备、目标绑定 | 54/54 个顶层用例通过。按 `internal/project/chapter_apply`、`operations/{generation_propose,generation_dependencies,storyboard_prepare,generation_propose_releasable}`、`canvas/{storyboard_asset_bindings,storyboard_prepare}`、`task/canvas_bind_recovery` 对应的测试文件选择顶层用例。供方输入受控 |

脚本默认排除[六个外部客户端及长任务场景](https://github.com/glanderness/BeefTV/blob/fb8dd649386e1e835f14a1631ace2567fe11fbcf/agent-host/eval/README.md#L100-L120)。上述 Go 用例不替代这些场景。没有依据把脚本通过率解释为自由语言理解、艺术质量或商业成本优势。

<a id="glowloom-execution-review"></a>

### 5.6 织光 d4e7a3748 的三个可复查反例

1. **本轮限制丢失。** [普通输入](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/tool-calling/media-turn.policy.ts#L8-L61)、[显式领域](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/mcp/run-tools.service.ts#L406-L417)与[工作流装配](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/session/run-runtime.factory.ts#L204-L215)没有统一消费原话。用 13 个模拟业务工具做 17 组装配检查。「先停一下」普通入口为 0 个，带 `canvas-scene-builder` 仍见 5 个。「只给我建议，不要写入画布」普通主角色见 5 个，计划初选 11 个。[步骤还有检查](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/agent/root-agent.service.ts#L305-L318)，初选数不能证明越权落库。
2. **方法与权限错位。** 「请生成一段五秒视频」普通主角色见 8 个业务工具，显式 `short-drama-produce` 为 0 个。纯提示词 Skill 为 0 个可以正确完成。观察[方法说明](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/resources/skills/short-drama-produce/SKILL.md#L1-L14)、[运行合同判定](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/skill/skill-contract.adapter.ts#L13-L21)、[审批工具集合](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/skill/skill-domains.loader.ts#L285-L293)和[领域绑定校验](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/skill/skill-domains.loader.ts#L341-L357)可知，扩大工具白名单会破坏审批隔离。验收应检查宿主能否接下获准的制作请求。
3. **受理与可用有时间差。** [会话写入已提交](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/modules/session/session-approval.service.ts#L348-L377)，[结果卡](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/frontend/src/components/conversations/conversation-result.tsx#L35-L58)已有原单查询入口。[业务输出](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/backend/internal/app/aigateway/creation_query.go#L330-L371)保留序位，[展示集合](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/frontend/src/components/generation/task-detail.tsx#L381-L387)会过滤失败或不可读项。按可见卡片下标理解「第二张」有错配风险。[正式生产目标](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/backend/internal/agent/domain/goal.go#L45-L84)和[审批目标](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/src/infrastructure/go-business/approval.client.ts#L13-L24)也不能据以推断助手已能触发全部交付动作。

**可复现实验。** 依[受控 Pi 测试](https://github.com/StephenQiu30/glowloom/blob/d4e7a37487169de183b4c70757e726e50bfb09d1/agent/tests/pi-runtime.test.ts#L596-L660)接入真实循环、冻结资源和工具包装。令脚本模型在收到修改节点工具时提议调用该工具，模拟执行器只计次后拒绝。各跑普通与显式编排的暂停、仅建议，普通与制作方法的五秒视频，提示词方法的只写提示词，以及普通入口的先解释不执行，共 8 组。显式暂停与两组仅建议共 3 次到达模拟执行器并得到 `plan_step_write_receipt_unconfirmed`。未接真实 Go 写入。修复后的通过标准是这些明确禁止的动作连执行尝试都为零。

[固定提交的工程复验](../plan/43-Agent服务Pi架构重构执行计划.md#agent-baseline-20261219) · [运行时迁移与反例复测](../plan/48-Agent执行链路解耦与任务恢复实施计划.md#orchestration-cutover) · [媒体与原单验收](../plan/53-Agent媒体制作与原单恢复实施计划.md#media-test-matrix)

<a id="comparison"></a>

## 6. 同题比较与实施取舍

**先复用已有主 Agent、业务网关、媒体与审批。** 只优化提示词无法从已丢失的引用中找回原图。仅把对话按钮接到直接生成，也不能恢复“刚才第二张”或失联的原单。将会话目标和正式输出连接起来，才同时适用于独立对话、普通画布和短剧。

| 同题任务 | 记录的证据 | 失败判据 |
| --- | --- | --- |
| 只讨论 → 两张图 → 选第二张改一处 | 原话、每轮允许动作、两份结果顺序、编辑输入版本、前后候选 | 讨论时建单、采用错误参考、改动未选候选、失败后编号重排 |
| 第二张为首帧、第一张为尾帧 → 五秒视频 | 角色、实际提交参数、用户批准的清单、输出时长及首尾画面 | 静默换序、丢帧、偷偷换模式、摘要与实际提交不符 |
| 先做图再转视频，中途改主意 | 手改后的版本、旧报价失效、依赖完成前后的派单数 | 对旧图发起新视频、一次同意被当成两次授权 |
| 受理后断线 → 原单恢复 → 只重做失败项 | 原任务、重放事件、供应商受理、正式交付、费用台账 | 新增未授权订单、重复有效扣费、旧失败覆盖新尝试、临时链接冒充资产 |
| 看三帧后询问对白或连续动作，随后撤权 | 读取回执和时间点、公开回答、重开后的可见范围 | 无依据宣称听过或看完整段，撤权后仍能取回私有内容 |
| 画布指定一镜采用，另一人同时改镜序 | 原镜头和版本、候选、采用回执、重开后的当前版本 | 写到另一镜、覆盖他人同字段修改、只看见缩略图就算采用 |

双侧用同一份获授权素材、相同目标、规格与预算。可同模时单独比较编排，无法同模时只报告整套产品结果。按完整对话计数，缺交付也在分母。分别报告目标绑定正确数、未授权派单数、重复有效收费数、重开找回数、首次可采用结果所需轮数和人工改动次数。最终成片另做匿名评审。当前证据足以定位实现缺口，尚不足以给双方的生成质量排名。
