# 当前待办

这里只记录尚未完成的工作、阻塞和验收入口。涉及多个领域时，只保留一条待办并链接到对应计划。设计决定和验收证据维护在各自的 Workspace 文档，提交与构建结果见 Git 和 GitHub Actions。

| 待办 | 完成条件 | 来源 |
| --- | --- | --- |
| 管理后台数据与日志中心 | 诊断采集改用统一 Kafka 和 Go 消费端，部署与故障验收见 [Plan46](workspace/content/10-管理后台与可观测/plan/04-管理后台日志服务中心实施计划.md#log-cutover)。数据管理中心提供全景概览、积分分析、接口调用和任务执行，已移除独立数据目录。固定快照、原币对账、导出撤权以及任务到日志的交接已通过隔离联验。生产峰值、渠道实账及运营盲测待验。 | [Plan45](workspace/content/10-管理后台与可观测/plan/03-管理后台数据管理中心实施计划.md) · [Plan46](workspace/content/10-管理后台与可观测/plan/04-管理后台日志服务中心实施计划.md) |
| 供应商账号接入与高可用 | 隔离环境已验证批量接入、加型、轮换、独立主备和原单恢复。待完成共享环境升级、兼容端点自动目录与真实供应商生成及账单核对。 | [Plan10 账号级接入](workspace/archive/legacy-ai-gateway/plan/10-AI平台接入与预设管理实施计划.md#account-delivery) |
| 首条真实云模型接入：方舟 Seedance | 校准运行镜像与数据库目录，验证一个获授权的 720p 文生视频型号。交付可选择的模型、原任务回执、可播放视频及按实际 Token 核对的流水。 | [Plan29 首条真实线路](workspace/archive/legacy-ai-gateway/plan/29-模型与供应商接入扩展实施计划.md#first-live-seedance) |
| 内置模型预设覆盖 | 按型号与账号验证真实渠道，核对图像用量回执和即梦两款视频的采购账单，确认供应商对非整秒时长的计费口径。 | [模型采购计量与对账实施计划](workspace/archive/legacy-ai-gateway/plan/36-模型采购计量与对账实施计划.md) |
| 团队固定身份、共享资源与积分 | 经授权后核对存量所有者、原私有资源与历史账务，完成受控升级、真实收费及生产验收。 | [用户系统计划](workspace/content/05-用户与团队系统/plan/01-用户系统执行总览.md#fixed-roles-plan) · [积分计划](workspace/content/09-积分与会员权益/plan/01-创作积分与会员权益实施计划.md#team-credit-plan) |
| 创作积分与会员权益 | 按即梦同资格账号取证，补齐充值到账、商品期限、消费与异常明细，然后评审数据库与上线范围。 | [积分实施计划](workspace/content/09-积分与会员权益/plan/01-创作积分与会员权益实施计划.md) |
| 资产工作台两级导航与游标续载 | 完成来源和筛选行的桌面与窄屏验收，生成历史按日合组，资产列表按游标滚动续载并取消每页控件。 | [Plan22](workspace/content/06-创作工作台与资产主体/plan/03-资产对齐即梦实施计划.md#两级导航按日历史与游标续载) |
| Go 域边界实施 | 本轮公共 API、Worker 的查询收敛已通过回归，覆盖 Evidence 对 Media／Task Runtime 和 Agent 对 Canvas／Gateway 的依赖。旧 Operation 历史、派单与 Catalog 诊断任务的处置按下方待办核对真实部署和历史回执。 | [工程规范](workspace/PROJECT.md#go-engineering-standards) · [Plan42 整改顺序](workspace/content/04-Go核心服务/plan/01-Go模块化单体架构改造执行计划.md#go-standards-rollout) |
| 模型采购计量与对账 | 比对官方估算、实际渠道用量与账号账单，跟踪未知结果。 | [采购实施计划](workspace/archive/legacy-ai-gateway/plan/36-模型采购计量与对账实施计划.md) |
| 旧 Operation 历史与作品入口 | 项目和个人历史的公开入口仍在使用。核对其他部署的旧作品、公开 ID、存量历史读取与命令回执后，决定旧适配器的退役范围。 | [Plan42 退役核验](workspace/content/04-Go核心服务/plan/01-Go模块化单体架构改造执行计划.md#operation-catalog-retirement) |
| 旧 Operation 派单处置 | 已提供旧单只读取证与对账入口，逐单读取原提交、回执及预留账本，复核原账号证据的匹配和结清条件。本机 7 笔共预留 1,200,000 微单位，均缺可归属的原供应商结果和费用证据，当前 0 笔可结清。取得证据后按授权处置，另核对目标部署队列和旧报价。 | [Plan42 退役核验](workspace/content/04-Go核心服务/plan/01-Go模块化单体架构改造执行计划.md#operation-catalog-retirement) |
| 旧 Catalog 诊断任务处置 | 已清理未装配的旧诊断 HTTP Handler。本机 14 条任务均完成，18 条检查和 590 条候选引用已核对。旧消费者和主题退役须核对目标部署。 | [Plan42 退役核验](workspace/content/04-Go核心服务/plan/01-Go模块化单体架构改造执行计划.md#operation-catalog-retirement) |
| 主体语音存量执行 | P2。`328324cf9` 将公开请求切到 `ai.voice_intent` 并卸下旧 worker。核对生产 `subject.voice_job` 的状态和消费者，确认旧 ID 与永久键的查询、恢复和重复接单语义，再决定存量适配或退役范围。 | [设计25](workspace/content/06-创作工作台与资产主体/design/02-统一主体库与创作引用设计.md#78-豆包智能配音) · [Plan21](workspace/content/06-创作工作台与资产主体/plan/02-统一主体库与创作引用实施计划.md#62-智能配音可用性) |
| 工程架构治理 · 前端与运行状态 | 逐项核查共享 UI、请求与缓存、应用交互状态和协作逻辑的重复实现与调用方。裁剪、拆分和放大共用固定版本来源读取。接续核对其他操作是否仅消费展示地址，以及哪些历史引用需要正式的存量读取合同。 | [架构治理台账](workspace/content/11-运维与治理/03-架构治理台账.md) · [Plan23 §9](workspace/content/03-Canvas画布服务/plan/06-无限画布一致性改造实施计划.md#派生图片的固定版本读取) |
| 画布引用预览的固定版本合同 | 待确认。Go 项目预览返回当前可读素材。媒体状态变更、取消清理均可推进修订。用存量画布文件与富文本绑定核对修订、物理对象身份和恢复入口，确认固定版本授权与旧引用修复规则。 | [设计10 §7.1](workspace/content/03-Canvas画布服务/design/02-画布交互设计.md#71-编辑器与宿主) · [Plan23](workspace/content/03-Canvas画布服务/plan/06-无限画布一致性改造实施计划.md#富文本绑定预览的回执与到期) |
| 撤权后的本机草稿反馈 | 待确认。核对失权页在草稿保护中或保护失败时的提示和可用恢复入口，以及页内导航后未完成保护的归属。当前离开提醒状态由仍挂载的工作区消费。 | [设计27 §7.11.2](workspace/content/03-Canvas画布服务/design/07-无限画布一致性改造设计.md#7112-等待保存未知结果与权限边界) |
| 本机草稿跨版本标签页接管 | 待确认。新版已验证读取旧版草稿。核对升级前仍打开的标签页能否要求刷新后再接管日记，验证同一设备上旧客户端和新版先后写入的发布边界。 | [Plan23 §9](workspace/content/03-Canvas画布服务/plan/06-无限画布一致性改造实施计划.md#慢存储中的画布版本归档) |
| 工程架构治理 · 待确认变更 | Canvas 的 HTTP 兼容接口停用需部署调用方确认。模型调用与计费所有权切换按现有 Plan43 和真实环境验收，涉及存量格式及事务的数据改造先核验生产约束。 | [架构治理台账](workspace/content/11-运维与治理/03-架构治理台账.md) · [Plan43](workspace/content/02-Agent运行时/plan/01-Agent服务Pi架构重构执行计划.md) |

## Agent 服务

同一个通用创作 Agent 承接分镜创作、连续性审稿和批量交付。短剧验证一部作品能否从素材走到成片，商品广告验证接入第二个领域需要改动哪些公共能力。主 Agent 持有用户目标与总预算，按需加载 Skill 或委派领域子 Agent，Go 核验权限、收费和作品采用，Temporal 恢复长任务。[产品边界](workspace/content/04-Go核心服务/design/04-产品总览与交付边界设计.md#creative-agent-product-boundary) · [方向与验收依据](workspace/archive/legacy-docs/research/12-Agent与项目RAG产品方向决策报告.md)

**2026-12-20 本地验收**　[分阶段复跑入口](workspace/content/02-Agent运行时/plan/01-Agent服务Pi架构重构执行计划.md#agent-local-acceptance)记录隔离服务、受控模型和合成媒体的结果。[正式配对评审](workspace/content/02-Agent运行时/plan/01-Agent服务Pi架构重构执行计划.md#agent-paired-verification)暂缺材料。真实收费与生产另行验收。[三入口实施](workspace/content/02-Agent运行时/plan/01-Agent服务Pi架构重构执行计划.md#agent-entry-validation) · [短剧交付顺序](workspace/content/07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md#short-drama-delivery-slices)

短剧工作室已在隔离环境从剧本复验一次提交整集分镜、按缺场续做、两场六镜、跨场角色与道具参考图、整集时间线、MP4 与 FCPXML 下载。付费模型生成效果与原生剪辑器回开仍待验收。[复验记录](workspace/content/07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md#多场整集工作室复验2026-12-02)

表中“前置”列的是该行整体验收所需的直接依赖。P0 交付能编辑、能取证、可安全恢复的创作流程，P1 完成真实作品、首版声明式 Skill 发布与跨领域验收。准备样例、编写适配和做隔离测试可以提前。真实媒体另需验证通过的模型线路及项目消费授权。

### 通用入口与项目知识

| 任务 | 前置 | 交付与通过条件 | 已有证据与剩余工作 |
| --- | --- | --- | --- |
| AG-01 · P0 领域包接入契约 | — | 平台可登记仅含 Skill 的方法或可委派的专家。声明适用任务、输入输出、所需工具、资料范围、读写或收费效果及版本。用正常、歧义、失权、部分失败样例校验，升级后能解释旧任务。 | 内置短剧、商品广告、第三方静态方法均有版本与权限复验。旧包跨部署回放仍需在途清单。[设计48](workspace/content/02-Agent运行时/design/01-Pi架构与技术选型设计.md#domain-extension-contract) · [设计48](workspace/content/02-Agent运行时/design/01-Pi架构与技术选型设计.md#domain-capability-contract) |
| AG-02 · P0 封存作品与对标规则 | — | 准备合法可用的连续剧、跨画布角色和商品包装样本，按作品划分开发集与封存集。登记 BeefTV v2.6.3、相同输入、模型可比性、媒体预算、重抽与人工时间上限。两名评审先独立标注，揭盲前锁定各任务主指标与持平规则。 | 已用演练数据复验登记、去标识、工件校验和独立评分。缺获准封存作品、双侧工件与评审记录。[研究12 §8](workspace/archive/legacy-docs/research/12-Agent与项目RAG产品方向决策报告.md#8-怎样判定效果至少与-beeftv-一致) · [标注口径](workspace/content/07-短剧工作室与导演台/design/04-创作项目知识库设计.md#parse-content-evals) |
| AG-03 · P0 私有画布、作品身份与共享 | — | 从空会话或已有选区复用或创建作者私有画布。以项目、作品、镜头和修订识别目标，重开可定位。两账号验证个人、团队、显式共享与撤权，保留手工修改。 | 团队与个人目标、重开、幂等和撤权已做双账号隔离复验。实际共享项目的浏览器全程回访待验。[Plan44 私有入口](workspace/content/07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md#私有创作入口验收记录) |
| AG-04 · P0 主 Agent、子 Agent 与会话委派 | AG-01、AG-03 | 支持自由提问、手选或接受推荐 Skill、工作室表单和画布选区；冻结实际使用的资源版本。确定动作直接用工具，需要独立判断才委派。子任务受父任务、角色、项目权限与共享预算约束，候选、来源、缺口回到原会话。用同题比较直接使用 Skill、单角色和按需委派。 | 本地覆盖原话限制、直接调用、委派、受控远端审稿与中断接续。不同路径的质量与费用对照待正式样本。[设计48](workspace/content/02-Agent运行时/design/01-Pi架构与技术选型设计.md#creative-agent-composition) · [Plan43](workspace/content/02-Agent运行时/plan/01-Agent服务Pi架构重构执行计划.md) |
| AG-05 · P0 版本化项目证据 | AG-03 | 保存首次解析与原文，记录集、场、镜、人物、事件、来源修订及定位。按权限发布显式资料、替换和撤回版本；新版构建失败保留仍有效的旧版，撤权优先阻断读取。核对绑定资产、缺失来源、跨项目共享和历史引用。 | 版本证据、出场关系、原文定位和失权隐藏已隔离复验。跨项目真实素材授权与长期回收待验。[R1–R5 交付顺序](workspace/content/02-Agent运行时/plan/01-Agent服务Pi架构重构执行计划.md#project-rag-delivery) · [设计50](workspace/content/07-短剧工作室与导演台/design/04-创作项目知识库设计.md#episode-agent-rag) |
| AG-06 · P0 记忆、压缩与撤权 | AG-04、AG-05 | 在长会话装配目标、选区、偏好和受权证据。压缩后可回看来源，重启不重复写摘要；来源撤回后，在主 Agent、子 Agent、摘要和历史引用复用时均不得暴露。与只带近期历史对照约束保留和模型预算。 | 30 轮压缩、双窗口偏好冲突、删除与跨进程结果引用已复验。保留率和实际模型预算对照待封存集。[Plan43 上下文与记忆](workspace/content/02-Agent运行时/plan/01-Agent服务Pi架构重构执行计划.md#context-memory-poc) |
| AG-07 · P0 跨集出场与审稿 | AG-02、AG-05、AG-06 | 按主体和集场双向查询，区分实际出场、声音与提及。按原文查反证，声画事实定位媒体。改稿后复核。 | 双向查询、声音与提及区分、人工纠正及跨集复核已在本地执行。遗漏率、证据召回和改稿采用率待评审。[设计50](workspace/content/07-短剧工作室与导演台/design/04-创作项目知识库设计.md#subject-occurrence) · [Plan44 跨集评审](workspace/content/07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md#跨集分镜-poc-的质量验证) |

### 短剧制作、恢复与 Skill 发布

| 任务 | 前置 | 交付与通过条件 | 已有证据与剩余工作 |
| --- | --- | --- | --- |
| AG-08 · P0 工作室入口、资产与分镜 | AG-04 | 上传剧本、原创、转绘和电商短剧按各自材料进入，也可从已有镜头或素材继续。短剧包登记五项职责与六套 Skill，按当前输入进入适用阶段；文本自动复核最多两轮。按章节展示角色、场景、道具，采用或合并候选、绑定三视图，分镜可逐行编辑。只改第二集第三镜时保留其他镜头、布局和人工修改，文字任务媒体零派发。 | 默认三镜、可变镜数、首帧与视频草稿联动、角色采用及转绘输入已复验。真实入口创作质量待验。[设计38](workspace/content/07-短剧工作室与导演台/design/02-短剧工作室一致性设计.md#drama-studio-entry) · [设计49](workspace/content/07-短剧工作室与导演台/design/03-AI短剧制作三层Agent与六阶段Workflow设计.md#drama-stage-routing) · [Plan44 写回记录](workspace/content/07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md#画布草稿写回验收记录) |
| AG-09 · P0 付费清单、原任务与账本 | AG-01、AG-03 | 用户可编辑参数，按选中的作品修订、参考、规格和报价批准明确清单。双击只生效一次，拒绝或旧报价零派发，新增或变更另确认。供应商受理未知时查询原任务，核对原目标绑定与单次有效核销，部分成功逐项显示。 | 一单与批次、旧决定、丢响应和原账恢复已隔离复验。真实提供方的受理、回调与账单待核。[Plan43 审批](workspace/content/02-Agent运行时/plan/01-Agent服务Pi架构重构执行计划.md#batch-approval-acceptance) · [Plan31 画布与报价](workspace/content/06-创作工作台与资产主体/plan/05-对话工作台与参考输入一致性实施计划.md#canvas-storyboard-plan) |
| AG-10 · P0 可编辑流程与跨天恢复 | AG-04、AG-09 | 校验流程图与连线，运行冻结图、节点、Skill、输入修订及决定。分别在节点写入后、等待批准、供应商受理后、素材已归档未绑镜时重启；重开仍能用原回执只补未完成项。旧 Mastra 运行由原执行者收尾。 | 本地可编辑图支持受限末步和原决定恢复。生产历史、在途旧执行者和跨天断线仍需核验。[Plan43 Temporal PoC](workspace/content/02-Agent运行时/plan/01-Agent服务Pi架构重构执行计划.md#temporal-task-poc) |
| AG-11 · P1 第三方发布声明式 Skill | AG-04、AG-09 | 一名作者发布指令与静态附件，另一账号发现、选择并运行。升级或回退后，新旧运行各读自己的版本；声明工具无权时拒绝，收费媒体遵循同一清单审批。 | 已验证跨账号发布、升级、回退、静态资源与撤回。真实分发范围及外部托管另行验收。[资源验收](workspace/content/02-Agent运行时/prd/01-Agent服务架构重构与技术选型.md#agent-resource-acceptance) · [短剧 Skill 接入](workspace/content/07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md#存量短剧-skill-接入记录) |
| AG-12 · P1 真实媒体、局部重做与工程交付 | AG-08、AG-09 | 八镜只批准两镜，取回原任务、候选、参考版本及实际账单。固定实际媒体与时间码核对服装、动作、对白、字幕和相邻镜；只重做一镜。导出可播放成片和可编辑工程，回开复查音轨、未选镜头及手改。单项导出失败只补该项。 | 隔离环境验证六镜、八选二、十镜、单项补交、浏览器播放和工程解析回开。真实影音与原生剪辑软件复验仍缺。[首条 Seedance 线路](workspace/archive/legacy-ai-gateway/plan/29-模型与供应商接入扩展实施计划.md#first-live-seedance) · [模型采购计量与对账实施计划](workspace/archive/legacy-ai-gateway/plan/36-模型采购计量与对账实施计划.md) · [T-CONV-24](workspace/content/06-创作工作台与资产主体/plan/05-对话工作台与参考输入一致性实施计划.md#t-conv-24) |

### 产品验收与下一领域接入

| 任务 | 前置 | 交付与通过条件 | 已有证据与剩余工作 |
| --- | --- | --- | --- |
| AG-13 · P1 同一部短剧贯通三类任务 | AG-07、AG-10、AG-12 | 首章交付可编辑分镜和两镜样片，对一镜进行跨集复核、定向改写与复评，再将已确认的流程用于下一章并回开工程。记录分镜采用、审稿改文采用、第二章配置工时和单位采用成本。 | 同一作品两章的样片、审稿、局部修正与复评已复跑。人工采用、配置工时和实际单位成本待采集。[产品总览](workspace/content/04-Go核心服务/design/04-产品总览与交付边界设计.md#creative-agent-product-boundary) · [短剧制作计划](workspace/content/07-短剧工作室与导演台/plan/03-AI短剧制作多Agent编排执行计划.md#agent-service-delivery) |
| AG-14 · P1 商品广告接入复验 | AG-05、AG-10、AG-12 | 登记 SKU、包装及卖点资料，接入广告专家、Skill、表单和商品工具。两个项目只共享明确授权的资产。三镜新品片只换第二镜包装，保留首尾镜、音轨和手改，原任务重试只产生一次有效收费，私有售价暴露为零。记录通用调度是否被迫新增领域分支。 | 两个项目的授权资料、三镜换包装、原单重试和导出已在本地核验。真实广告创作质量待验。[第二领域验收](workspace/archive/legacy-docs/research/12-Agent与项目RAG产品方向决策报告.md#用第二个领域检验通用是否成立) |
| AG-15 · P1 BeefTV 同题盲评与效果判定 | AG-02、AG-13 | 执行两镜文字改向、八镜只做两镜、跨画布设定局改、断线恢复、真实影音审片与交付、跨集审稿六题。双方交付去品牌工件，分别报告可编辑稿采用、判断与证据找齐、可采用镜头和成片、人工时间及失败重做成本。未授权收费、越权和破坏手改须逐项过线。 | 已跑六题规则与拒绝用例。正式双侧盲评未运行，暂不判定相对胜负。[研究12 §8–9](workspace/archive/legacy-docs/research/12-Agent与项目RAG产品方向决策报告.md#8-怎样判定效果至少与-beeftv-一致) |
| AG-16 · Agent 四模块、工具委派与恢复（优先级待确认） | AG-01、AG-04、AG-09 | 建立感知、决策、记忆、执行四个模块。各入口的用户 Run 只有一个通用主 Agent，工具调用和其他专业角色均在父 Run 中以子 Agent 执行。新增领域能力通过 owner 合同注册，不需修改 Agent 通用执行内核；Go owner 唯一执行授权、业务规则、幂等、账务和副作用；planned_dag 在 Worker 重启后从同一 Run 恢复，已完成写入和计费不重复。 | 已隔离复跑输入、决策、记忆、工具委派、跨进程恢复和受控远端审稿。三方真实服务、长期历史和生产负载待验证。[Plan48](workspace/content/02-Agent运行时/plan/03-Agent执行链路解耦与任务恢复实施计划.md) · [需求38](workspace/content/02-Agent运行时/requirement/05-Agent意图识别与工具调用及任务编排需求.md) · [设计56](workspace/content/02-Agent运行时/design/05-Agent意图识别与工具调用及任务编排架构设计.md) · [感知 Plan49](workspace/content/02-Agent运行时/plan/04-Agent感知模块实施计划.md) · [决策 Plan50](workspace/content/02-Agent运行时/plan/05-Agent决策模块与运行循环实施计划.md) · [记忆 Plan51](workspace/content/02-Agent运行时/plan/06-Agent记忆模块实施计划.md) · [执行 Plan52](workspace/content/02-Agent运行时/plan/07-Agent执行模块与工具委派实施计划.md) |

**需要产品负责人另行决定的事项。** 工作室私有 Skill 的发布治理、第三方独立专家托管、专家直接接手对话，以及即梦企业多租户代调用分别评审。前两项先看 AG-11 与 AG-14 的接入和授权结果，对话交接先看 AG-04 的用户验证。若评估企业代调用，先核对账号授权、覆盖的制作阶段、报价、配额、原单回执、交付与账单归属。上述决定可以独立推进。现有媒体派单沿用用户批准的具体清单。[设计48](workspace/content/02-Agent运行时/design/01-Pi架构与技术选型设计.md#domain-capability-contract) · [即梦接入边界](workspace/archive/legacy-docs/research/12-Agent与项目RAG产品方向决策报告.md#接入自己的领域和接入即梦服务)


### 验收标注

- **证据类型**用 `离线回归`、`隔离集成`、`双账号浏览器`、`真实模型/媒体` 或 `人工盲评`。按任务实际覆盖记录多类证据。隔离集成注明采用的 PostgreSQL、Temporal 和受控供应商。
- **场景结果**标记 `通过`、`失败`、`阻塞` 或 `未运行`。在对应 Plan 记录验收编号、提交、环境、样本或复现步骤、预期和实际。按场景补 Run、原任务、回执或评测报告链接。阻塞写清依赖及解除条件。所有必需场景达标后关闭待办。
- **质量样本**标注集/场/镜头、原文位置、涉及主体或道具、预期证据、判断和严重度。判断标签为 `冲突`、`未见冲突`、`证据不足`，建议另标 `可采用`、`需修改` 或 `不可采用` 并写原因。按作品切分开发集与封存集，两位标注者独立判断、复核分歧；根据开发集基线，在看封存结果前锁定各项质量通过线。耗时和费用随质量报告记录。[设计50 标注 SOP](workspace/content/07-短剧工作室与导演台/design/04-创作项目知识库设计.md#parse-content-evals)
