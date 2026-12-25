# Drawcast 与火宝短剧的 Agent 画布接入调研

> **观察日期**　2026-12-02（北京时间）
>
> **研究对象**　Drawcast `main@f7ac505`（服务自报 2.0.0）、火宝短剧 `master@7ee640c`（根包版本 5.0.1）、Glowloom `main@5e6433f`。版本锚点见[白板源码][d-root]、[火宝源码][h-root]、[织光源码][g-root]。
>
> **关联文档**　[生成区、无限画布与短剧工作室的输入输出](../design/24-产品总览与交付边界设计.md#agent-entry-io)、[按入口组织同一 Agent 服务](../design/48-Agent服务Pi架构与技术选型设计.md#agent-entry-organization)、[短剧制作平台历史对照](03-短剧制作平台源码与发行包对照调研.md)、[Agent 服务设计](../design/48-Agent服务Pi架构与技术选型设计.md)、[短剧六阶段设计](../design/49-AI短剧制作三层Agent与六阶段Workflow设计.md)、[短剧工作室设计](../design/38-短剧工作室一致性设计.md)。
>
> **适用边界**　本文记录外部实现、协议实测、织光接入建议和待验收项。火宝依据固定提交分析，未对其云模型下单。织光验证覆盖现有隔离测试，部署环境的 Skill 目录、多人协作与真实成片仍需单独验收。

## 从当前主线验证三个入口

外部项目的源码分析仍按页首所列提交复查。以下步骤适用于织光完成三镜时间线接入后的主线；下文的「最小初始化与调用顺序」保留为旧版对照。[三入口接入](https://github.com/StephenQiu30/glowloom/commit/e367d83755efaea37f289a7eb3712b2b103d8dfe) · [三镜时间线](https://github.com/StephenQiu30/glowloom/commit/182b4af9240e24682d24043fdbc271d8a1cb94fb)

1. **初始化服务。** 在配置好的开发环境按仓库 README 启动 Compose，执行 `docker compose ps` 核对 `frontend`、`backend`、`agent`、`canvas` 和 `temporal`。Agent 使用受限 PostgreSQL 角色，Go 与 Agent 使用两个方向独立的令牌。工作台经 Go 校验登录态与项目权限；Agent 通过内部 MCP 调用业务工具，Go 通过 CanvasRuntime 写入同一张 Yjs 画布。部署所需配置及启动命令见仓库说明。[开发环境](https://github.com/StephenQiu30/glowloom/blob/182b4af9240e24682d24043fdbc271d8a1cb94fb/README.md)
2. **选择入口和第一份产物。** 在生成区提交创意或问题，文字结果回到当前会话；媒体任务通过报价和确认进入生成服务。在无限画布提交指令时绑定当前画布，要改哪张卡就选中哪张。在短剧工作室选择正式剧本的一个选段，核对项目及目标画布，生成三张带原文定位的可编辑分镜。三个入口复用同一个 Agent 服务，分别传入会话、选区或剧本来源；领域 Skill 负责约束产物，业务写入由 Go 校验。[入口输入输出](../design/24-产品总览与交付边界设计.md#agent-entry-io) · [服务组织](../design/48-Agent服务Pi架构与技术选型设计.md#agent-entry-organization)
3. **把分镜做成可编辑交付件。** 从三镜回执选择一镜并准备视频草稿，在生成器中确认模型、费用和时长。作者采用视频后，在同一回执核对三镜素材；齐备后创建本场时间线。每个片段引用采用的源文件，保留原镜序和实际时长。作者可在画布中调整剪辑，再从同一时间线导出成片和工程包。[分镜视频接入](https://github.com/StephenQiu30/glowloom/commit/7cb7cfcbdd2d5d55436634092ec38ef0ef4550b7) · [使用路径和验收记录](../plan/44-AI短剧制作多Agent编排执行计划.md)
4. **复查交付。** `TestPublicShippedSceneCards` 使用编译后的 Node Agent、公开 Go 接口、隔离 PostgreSQL 和 Yjs 画布。文本模型和视频报价受控，三份源视频由本机 FFmpeg 生成。用例检查过期采用版本、重复确认、重开保留剪辑，实际渲染 MP4 并逐帧抽查，还解析 FCPXML 包中的镜序和媒体文件。实际供应商出片、多场整集编排与剪辑软件中的人工操作分别取证。[业务链路用例](https://github.com/StephenQiu30/glowloom/blob/182b4af9240e24682d24043fdbc271d8a1cb94fb/backend/tests/agentboundary/drama_cards_test.go) · [导出验证](https://github.com/StephenQiu30/glowloom/blob/182b4af9240e24682d24043fdbc271d8a1cb94fb/backend/tests/agentboundary/scene_exports_test.go)

## 1. 建议先打通一场戏的三张分镜卡

这一场戏用于验收短剧领域的首轮写回。整个平台的首轮还要分别验证生成区交付对话或素材、首页带指令起画布和已有画布内续作。[三入口实施与验收](../plan/43-Agent服务Pi架构重构执行计划.md#agent-entry-validation)

让作者在短剧工作室选一场已有剧本，得到三张可以修改、刷新后还能找回的分镜卡。作者改第二镜的台词，只让 Agent 重做这一镜，第一、三镜及其引用保持原样。验收时观察四件事，包括会话绑定的画布、模型返回的结构、写入回执，以及后续指令能否定位作者选中的镜头。它可以在购买图片或视频之前验证。

| 决策                     | 依据                                                                                                                                                                   | 对织光的具体影响                                                                                                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 立即复用内部 MCP         | Drawcast 用两个工具把编写、校验、观看串起来。织光已具备独立 Agent、Go MCP 和 Yjs 写入路径。[Drawcast 服务][d-server] · [织光装配][g-assembly]                          | 先让现有会话绑定私有画布，宿主根据 Go 回执显示结果。首轮随镜像发布声明分镜产物的短剧领域包，验收正常工作室入口的三张可定位卡。[生产接入设计](../design/48-Agent服务Pi架构与技术选型设计.md#agent-production-contract) |
| 短剧按产物推进           | 火宝把剧本文字、角色造型、分镜段落、生成任务、采用的视频和导出件分别保存。[数据模型][h-schema] · [镜头版本界面][h-takes]                                               | Agent 负责拆解和提案，作者在画布上决定采用什么。媒体生成和导出沿用现有网关、账本和时间线。                                                                                                                            |
| 外部聊天预览放在后面     | Drawcast 的 UI 资源播放一次调用的结果。织光要处理作品归属、版本、协同编辑和费用。[播放器][d-player] · [MCP Apps 规范][apps]                                            | 先在织光现有面板给出摘要和定位入口。需要支持外部 Agent 时再提供用户授权的入口、只读预览和打开原画布的链接。                                                                                                           |
| 火宝作为产品参照独立实现 | Drawcast 标注 MIT。火宝标注 CC BY-NC-SA 4.0，中文 README 明示商业使用须取得作者书面许可。[Drawcast 许可][d-license] · [火宝许可][h-license] · [火宝作者说明][h-readme] | 本方案借鉴入口、数据关系和验收行为。商业产品若要引入火宝源码、Skill 原文或其他受许可材料，应先取得相应授权。                                                                                                          |

## 2. Drawcast 如何从一句请求到聊天内白板

| 一次调用中的参与者 | 实际交互与返回                                                                                                                                                                                                                                                                     |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 宿主连接服务       | 远程地址是 `https://drawcast.me/mcp`，站点将其重写到服务函数。源码按请求构造 MCP Server，公共指南和播放器可复用。服务支持多种协议版本，本次实际协商的是 `2025-06-18`。[站点路由][d-route] · [版本协商][d-server]                                                                   |
| 模型取得创作约定   | `read_drawcast_guide` 无参数时给出起步规则，传 `topics` 可以单取布局、图元、动作等章节。模型写出 `drawcast: 1` 与 `steps[].say/do`，动作按元素 ID 和语句中的提示点组织。[MCP 指南][d-guide] · [官方示例][d-example]                                                                |
| 服务校验并准备预览 | `show_drawcast({script})` 接受脚本对象或 JSON 字符串。服务检查脚本、布局和引用。错误通过 `isError` 返给模型修正，警告可随成功结果返回。成功时简短文本给宿主，播放所需数据在 `_meta.drawcast`。MCP 预览限制文件型图片输入，支持内联 SVG。[预处理][d-prepare] · [返回结构][d-server] |
| 宿主显示，用户播放 | 工具元数据指向 `ui://drawcast/player.html`，另有 ChatGPT 模板。支持 MCP Apps 的宿主读取资源，在沙箱视图中传入工具结果。Drawcast 的浏览器播放器处理播放、字幕、拖动和可选语音。普通 MCP 客户端仍能消费文本结果。[播放器][d-player] · [MCP Apps 资源发现][apps]                      |
| 要求视频文件时     | CLI 另有分步预览、导出旁白录制请求、用录音渲染 MP4 的流程。聊天预览的字幕时长来自估算，浏览器朗读是可选项。本次线上响应返回的是播放数据。[CLI 用法][d-readme] · [两条路径的官方说明][d-guide]                                                                                      |

**公开端点复核。** 使用项目自带 DNS JSON，按 `initialize → notifications/initialized → tools/list → resources/list → tools/call(show_drawcast)` 调用。初始化 HTTP 200，初始化通知 202。查询返回上述两个工具和两个 UI 资源。展示调用 HTTP 200，返回 5 步、1280 × 720 的预览数据。该试验使用公开示例，验证到协议响应。宿主内真实播放与 CLI 视频渲染不在此次实测范围。[公共端点][d-endpoint] · [同一路径的上游测试][d-test]

**值得引入的是调用约定。** 给模型一份短指南和一个可验证的结果格式，有错误就返回具体位置。对织光，可让模型描述“第几镜、画面、台词、来源和引用”，由受信宿主生成节点操作。Drawcast 的两个工具都标记为只读，源码没有项目画布写回合同。织光需要另行验证身份、目标画布、参照版本和业务回执。外部播放器可以省掉，Go 的写入确认必须保留。[Drawcast 工具注册][d-server] · [织光画布命令][g-commands]

## 3. 火宝从剧本到成片的实际流程

火宝当前后端由 Hono、Mastra、Drizzle 和 SQLite 组成，前端用 Nuxt/Vue，另有 Electron 打包。单集页面提供剧本、资产、视频制作和导出入口。用户可分别改写、提取、拆镜、生成和选择版本。四个文本 Agent 在同一个 Mastra 实例注册，客户端按任务选择角色。聊天路由注入剧和集的上下文，单次最多 20 个模型步骤。流式入口用 SSE 告知工具进度和刷新时机，连接中止会取消该流式执行。尚缺从一句创意开始、跨所有制作阶段无人值守且重启可恢复的整集实测。[根包][h-package] · [制作界面][h-ui] · [角色注册][h-agents] · [运行入口][h-agent-route] · [Mastra 实例][h-mastra]

| 制作环节                 | 火宝的输入、处理与产物                                                                                                                                                                                                                                                                                                                                    | 织光 Agent 与画布的对应关系（建议）                                                                                                                                    |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ① 建剧集、改编剧本       | 为作品和集建立身份。编剧读取原文，生成带场景、动作和对白的剧本。保存前捕获上一版快照，原文和改写正文分字段。已有剧本可直接用于后续步骤。[剧本工具][h-script] · [快照][h-snap]                                                                                                                                                                             | 一句话先交付可改的大纲或分集稿。已有原文固定来源版本与选区，直接拆一场。画布按场展示文本稿，采用后进入正式剧本。                                                       |
| ② 抽取角色、场景、道具   | 提取器读取本集和项目已有实体，角色、道具按名字及归一化名称匹配，场景按地点与时段匹配。角色基础外观与多套妆造分开保存，关联到本集。分镜还可指定该镜使用的妆造。[抽取工具][h-extract] · [模型关系][h-schema]                                                                                                                                                | 项目主体有稳定 ID。本集画布放引用卡，显示出处、候选和已采用版本。同名但身份不明时请作者确认合并。换造型只影响引用相应版本的镜头。                                      |
| ③ 拆分镜与编写提示词     | 分镜师读取剧本和已有资产。其方法以一个视频生成段落容纳 2–4 个子镜头，建议 8–15 秒。保存镜号、景别、机位、运动、描述、时长、视频提示及角色／场景／道具引用。首批可先备份并替换整集，后续按镜号更新或新增，另有定点修改工具。独立提示词 Agent 也可为角色、场景、道具等补生成指令。[角色规则][h-agents] · [保存与修改分镜][h-board] · [提示词工具][h-prompt] | 区分故事里的镜头、供应商一次生成的片段和时间线剪辑片段。稳定镜头 ID 与展示顺序分开。整集重拆先生成可比较的候选，单镜重写沿原卡提交差异。时长按目标和所选模型能力决定。 |
| ④ 生成参考图与镜头视频   | 角色、造型、场景和道具可带参考图。任务入口组织文本、首尾帧或参考图／视频／声音，按模型限制校验组合。任务服务记本地任务与上游任务。按供应商通道和配置控制并发，生成物下载后回填资产或镜头。[任务入口][h-tasks] · [队列][h-queue] · [生成与回填][h-gen]                                                                                                     | 首帧、视频和音频各自引用已采用的素材版本。只对选中的镜头出报价。画布显示每个任务的排队、制作、失败和待核状态。关闭页面后按原任务追踪。                                 |
| ⑤ 审片、采用、重做       | Takes 面板区分预览、当前和选用，支持查看历史。视频完成时，若该镜没有更新的任务，后端会把该结果设为镜头视频。用户也可以从历史版本另选主片。恢复时优先使用已有 URL 或原供应商任务 ID。[Takes 面板][h-takes] · [视频回填与恢复][h-gen]                                                                                                                       | 候选视频附在原镜头旁。生成完成、用户采用、进入时间线分别记录。迟到的候选不得替换作者已经选用的版本。“恢复原单”和“重拍一条”分别展示。                                   |
| ⑥ 声音、字幕、剪辑与导出 | 角色可以引用声音样本，由支持声音的模型随视频生成。字幕服务从描述提取台词，按片长和文字权重分配时间，支持 SRT、ASS 和烧录。FFmpeg 按镜号拼接，可选镜头子集，跳过没有视频地址的镜头。文件引用丢失会报错。剪映工程另打包视频资源、轨道及 SRT。[声音引用][h-voice] · [字幕][h-sub] · [合成][h-ff] · [工程包][h-jy]                                            | 声音沿用模型能力与独立音轨。字幕允许校时。“选段预览”列出缺镜。“整集交付”核对要求的所有片段、顺序和素材。分别检查 MP4 播放和工程重新打开。                              |

**三处影响产品设计的实现细节**

- **并发重拆会碰到人工编辑。** 火宝的首批 `replace_existing` 在快照后删除该集原分镜及关联，再逐批写入。“每批最多 8 段”写在工具说明里，该处数组 schema 没有对应的长度上限。按镜号 upsert 能处理后续批次重叠，但首批重放有替换语义。织光应先验证完整候选，再按作者选择和原修订采用。重排、删除和新增都在差异中可见。[保存实现][h-board]
- **恢复要识别请求是否已经发出。** 火宝启动时执行恢复扫描。尚未发出的排队任务可重新入队，已有上游编号或结果链接的视频继续取原单，提交结果不明则标记待核。提取任务状态和通道队列有进程内存实现。织光可沿用“查原单优先”的规则，用 Temporal 持久等待及 Go 回执跨进程恢复。[启动入口][h-boot] · [恢复分支][h-gen] · [提取状态][h-extraction] · [队列][h-queue]
- **字幕和声音是两份证据。** 本次在火宝字幕模块输入两镜、两句对白，片长 4 秒和 3 秒，实际生成两条 SRT，区间为 0.150–3.850 秒和 4.150–6.850 秒。该算法使用描述与时长。逐字音画对齐、独立 TTS、口型匹配要另外验证。火宝当前仓库还有移除独立 TTS 路由的结构测试。[字幕算法][h-sub] · [声音功能边界][h-no-tts]

## 4. Glowloom 应该把调用接在哪里

Pi 决定本轮工作及可用角色，Agent 通过 `@mastra/mcp` 发现 Go 工具，Go 核验授权并提交正式变更。Canvas 服务计算 Yjs 变更。Go 持有业务事务和回执。模型调用复用 Vercel AI SDK 对接的网关，Temporal 承接长时间审批与恢复，Mastra 已有工作流能力可按现有入口使用。[运行服务][g-run] · [Pi 工具分配][g-pi] · [模型适配][g-gateway] · [业务 MCP][g-mcp] · [Yjs 命令][g-commands] · [持久审批][g-temporal]

```mermaid
sequenceDiagram
    actor U as 创作者
    participant F as 短剧工作室与画布
    participant G as Go 业务服务
    participant A as Pi Agent 宿主
    participant C as Canvas 计算服务
    U->>F: 选定一场戏和本轮目标
    F->>G: 创建或复用私有会话、提交运行
    G->>A: 授权范围、目标画布、运行身份
    A->>G: MCP 发现工具并读取现场
    A->>A: 分镜 Skill 输出文字与候选卡
    A->>G: 宿主提交经校验的草稿
    G->>C: 按当前修订准备 Yjs 操作
    C-->>G: 返回待提交变更
    G->>G: 在事务内保存变更与业务回执
    G-->>F: 通知画布协作订阅者
    G-->>A: 已写入、已复用或错误
    A-->>F: 对话事件与本轮结果
    U->>F: 修改、采用或只重做选中的镜头
```

| 能力           | 当前源码能确认的行为                                                                                                                                                                                                                                                                                                                       | 接入时需补齐或验证                                                                                                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 工作室与会话   | 项目页已有剧本、创作、资产、视频入口，“使用回复”可将文本带回剧本审阅。创建会话接受 `canvas_id` 或 `create_private_canvas`，Go 检查授权并可建立个人目标。[工作室][g-studio] · [会话入口][g-public]                                                                                                                                          | 把选中的来源、集、目标画布和本次意图传入同一运行。从已有画布进入时保留选区，从团队来源创作时显示实际写入目标。                                                                                                                                  |
| MCP 初始化     | Node 使用服务端 `GLOWLOOM_AGENT_BUSINESS_ORIGIN`、业务凭据和运行身份连接 `/internal/agent-mcp`。Go 使用无状态 Streamable HTTP，校验服务身份、audience 和运行 grant。Pi 再按角色和工具效果筛选能力。[客户端][g-client] · [Go 服务][g-mcp] · [Pi 权限][g-pi]                                                                                 | 用正式装配环境的发现结果建立基线。专用目录 `ShortDramaMCPTools` 只有声明和测试调用。正式装配在启用 CanvasRuntime 后移除专用 `canvas_storyboard_read/write`。集成应使用实际返回的工具名与 schema。[专用目录][g-catalog] · [正式装配][g-assembly] |
| 文本落图       | 既有宿主路径识别三个固定 Skill 名称和 digest。它在普通运行、无画布工作流图、有会话画布时处理结构化结果。设置了领域合同的运行走另一条分支。`canvas_append_drafts` 仅供宿主，Go 将候选写为普通文本节点，返回 `written/reused` 与 `canvas_id`。节点按原命令与序号派生 ID。[触发条件][g-run] · [草稿格式][g-drafts] · [正式写入][g-draftwrite] | 镜像内置的两个领域包是素材核查和提案提问。生产接入要扩充领域包的产物合同，用同一个宿主执行器交付分镜，Go 回执补齐逐卡定位。旧内置分支用于复查历史行为。[配置][g-config] · [默认领域目录][g-domains]                                             |
| 正式编辑与资产 | `canvas_snapshot` 提供文档及提交序号，`canvas_commands` 接受 `canvas_id/expected_revision/operations`，可加 `expected_commit_seq`，成功返回修订、提交序号等。剧本采用、分集确认、设定变更有各自业务命令。[画布命令][g-commands] · [剧本与主体命令][g-creation]                                                                             | 普通文本卡足以验证首轮写入。定点改镜须补上卡片到镜头、来源、主体及采用版本的绑定。收到冲突先重读，并向作者展示仍可采用的差异。                                                                                                                  |
| 生成和交付     | 已有 `operation_quote/propose/confirm/task`、批量报价和确认。`shot_delivery_propose/create` 的具体交付路径以单镜为单位。另有 `media_export_create/get` 用于已保存时间线和正式导出。[报价与确认][g-creation] · [批量提案][g-batch] · [单镜交付][g-shot] · [通用导出][g-export]                                                              | 从同一镜头版本冻结输入、报价和任务。取回独立媒体 ID，再按采用版本装配多镜时间线。已有单镜路径、导出受理或任务成功，都需进一步用整集和工程回开验证。                                                                                             |

### 最小初始化与调用顺序

以下三步用于复查现有内置草稿链路。正式实施时，默认短剧领域包须能声明分镜结构、宿主业务动作及逐卡回执，用户从工作室提交即可进入。[平台改造批次](../plan/43-Agent服务Pi架构重构执行计划.md#agent-integration-rollout) · [工作室验收](../plan/44-AI短剧制作多Agent编排执行计划.md#short-drama-delivery-slices)

1. **核对历史入口。** 在配置了业务网关和 CanvasRuntime 的环境，用登录态请求 `GET /api/projects/{pid}/agent/skills`。如果目录中已部署 `short-drama-storyboard`，核对其准确 digest 和来源。固定提交中的草稿识别只接受特定内置选择，同名私有 Skill 或单独的领域 manifest 无法触发这条分支。[Skill 目录][g-skills] · [选择与摘要校验][g-drafts] · [运行分支][g-run]
2. **确定要写的画布。** 通过 `POST /api/projects/{pid}/agent/sessions` 携带请求 UUID、标题及已有 `canvas_id`。独立创作可传 `create_private_canvas: true`。保存会话返回的真实身份，再通过 `POST /api/projects/{pid}/agent/sessions/{sid}/runs` 提交来源、目标、`manifest.builtin_skills`、运行版本与预算。服务凭据由 Node 和 Go 持有。首轮可用固定文本响应在隔离环境验证，真实文本模型仍按模型网关计量。[会话与运行合同][g-public] · [服务配置][g-config]
3. **校验候选，再写入。** 模型按下例返回。宿主按已选择 Skill 验证种类及字段，再调用宿主专用工具，传 `operation_id`、`source_run_id` 和 `cards`。相同来源的重试复用原草稿。空卡保留澄清问题。写入未确认时显示待核，允许从原运行恢复。现在的分类落图后是文本节点，原句出处仍写在正文。[宿主协议][g-drafts] · [失败与重试][g-run] · [落图实现][g-draftwrite]

```json
{
  "reply": "已拆出站台告别的第一镜，请确认道具和景别。",
  "cards": [
    {
      "kind": "shot",
      "title": "站台交接",
      "text": "出处：第1集第2场「她把票递给阿禾」。中近景，手从画面右侧递出票，阿禾没有接。待确认：票的颜色。"
    }
  ]
}
```

4. **从卡片进入正式修改。** 建议扩充宿主回执，带回受影响的节点 ID、来源镜头 ID 和提交修订。面板的“查看第二镜”据此定位。采用或修改已有卡时，先 `canvas_snapshot`，再以现场版本调用 `canvas_commands`。Go 验证画布归属、字段、修订和引用，成功后客户端才展示“已写入”。一次冲突后若作者已修改同一字段，保留其版本并给出候选差异。[现有草稿回执][g-draftwrite] · [快照与正式回执][g-commands]
5. **最后进入有成本的制作。** 用户选择镜头与参考素材 → Go 冻结逐项报价及清单 → 创作者批准 → 按原单提交和查询 → 回填候选 → 用户采用 → 写入时间线并导出。Temporal 使用审批信号。现有执行 Activity 的 `maximumAttempts` 是 1，失去响应后走对账。重复点击和恢复都应绑定同一批准与操作，不能用一次信号证明外部调用恰好执行一次。[批量业务实现][g-batch] · [审批与对账][g-temporal] · [Temporal Activity 重试语义][temporal]

## 5. 在同一张画布上完成一集

以原创的一场“站台告别”为例。作者要求三镜，第二镜中的车票必须沿用已确认的红色道具。这一约束贯穿文字、参考图、视频和剪辑，也是一个适合比较不同方案的验收样例。

| 创作者看到什么                             | Agent 使用和交付什么                                                                           | 业务系统保留什么                                                          |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 左侧是原文，下面有角色、场景和红车票候选卡 | 编剧按原句拆事件。资产负责人从项目主体库匹配阿禾与车票。同名不同造型则出示候选                 | 项目、集、场、来源版本与原文位置。主体 ID、造型版本和采用人               |
| 中间是按叙事顺序排列的三张镜头卡           | 镜一建立站台，镜二递票，镜三列车离站。作者选镜二，要求改为手部特写。审校只读相邻镜和已采用道具 | 镜头稳定 ID、顺序、修订、引用关系。作者可核对的逐字段差异                 |
| 镜二旁边是首帧和两个视频候选               | 制作角色根据已采用的红车票报价。作者只批准镜二，返回两次拍摄时可对比预览并选用一个             | 报价范围、每次明确批准的操作 ID、上游任务 ID、真实素材 ID、候选与采用关系 |
| 下方时间线展示实际采用的片段、声音和字幕   | 剪辑按片段实际时长组装。字幕沿用对白并可手动校时。缺一镜时指明缺项，允许用户选择片段预览       | 时间线修订、素材版本、入出点和轨道。成片及可编辑工程各自的导出 ID 与状态  |

**协作和权限。** 项目设定与正式素材由 Go 按作品和权限查询。画布节点保留这些对象的引用。相同角色在三集出现可复用同一主体，不必从名称推断身份。Agent 预览只读当前授权选区和必要邻镜。用户点击采用时，重新验证来源、目标版本和写权限。若需面向第三方宿主开放预览，另建按用户和作品授权的对外适配层，组件仅返回读取权限范围内的数据，文字客户端使用摘要和原画布入口。内部业务令牌始终留在服务端。[私有画布归属][g-private] · [画布协作设计](../design/17-画布Yjs协作编辑设计.md) · [协议工具发现与调用][mcp-tools]

## 6. 实施顺序与验收

下表是按依赖排列的建议，验收条件用于后续产品与工程评审。

| 阶段                | 最小交付                                                             | 通过条件与应保留的证据                                                                                                                                                            |
| ------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0 · 一场戏落图     | 默认镜像中的短剧领域包、工作室绑定的私有画布、三张独立分镜和逐卡回执 | 使用固定回复跑一轮，三张卡刷新后仍在。重放同一提交仍是三张。另一个账号不能读取私有卡。记录选用的 digest、会话、原运行、画布 ID 和写入回执。再以真实文本模型检验原文到分镜的质量。 |
| P1 · 编辑与单镜返工 | 来源与主体版本、卡到镜头的映射、查看定位和局部更新                   | 两个浏览器打开同一画布，作者先改镜二台词，另一端 Agent 按旧版本改同一字段应提示冲突。采用新景别后，台词及镜一、三保持原样。保存前后节点 ID、修订及差异。                          |
| P2 · 一镜真实媒体   | 只给镜二报价，批准后生成、取回并选用一条候选                         | 拒绝生成产生零次媒体提交。批准后模拟断线重开，仍取回原订单与账本。迟到结果不改变当前采用版本。检查上游提交次数、结算、素材可读性，并由创作者核查红色车票与角色造型。              |
| P3 · 整集与工程     | 三镜按采用顺序剪辑，生成成片及可编辑工程                             | 缺镜时明确标注部分预览。完整时验证文件可播、时长与音轨吻合、字幕可校正。重新打开工程能定位三镜，单项导出失败只补该项。分别记录时间线修订、导出回执与回开结果。                    |

**P0 有可复用的跨服务验收入口。** 仓库已有 `TestPublicBuiltinSkillUsesPrivateCanvasAndPinnedRuntime`。它临时提供三个 Skill 包和固定模型响应，通过公开路由创建私有会话，启动独立 Node Agent，并检查画布节点。后续在已初始化的专用测试库、Node Agent 构建产物及 Canvas 测试运行时就绪后，从 `backend/` 执行 `go test ./tests/agentboundary -run '^TestPublicBuiltinSkillUsesPrivateCanvasAndPinnedRuntime$' -count=1 -v`。检查用例确实执行，另用默认镜像和正常工作室入口验收新领域包，记录逐卡回执及刷新后的定位。本次仅审阅该跨服务用例。[端到端夹具][g-boundary]

**尚待验证的决策。** 先用一场三镜验证“文本卡 → 稳定镜头引用”，再决定哪些字段值得成为专门的画布交互。先验收织光自己的宿主，再依据第三方 Agent 的使用需求决定是否提供 MCP App。跟踪首次落图时间、采用每镜所需修改次数、单个采用镜头的费用、原单恢复率与完整交付率。当前没有可用基线，本文未设性能或成本承诺。

**证据与复查。** GitHub 用于核对固定提交、源码与许可证，Firecrawl 抓取 Drawcast 站点、MCP 指南及火宝项目说明，Context7 核对 MCP TypeScript SDK、MCP Apps、Temporal TypeScript SDK。Firecrawl 的火宝仓库页快照落后于本次取得的 Git 提交，版本与行为以上方固定源码为准。织光在本地运行 Go 的 3 个 MCP／守卫用例，以及 Jest 的 `canvas-drafts`、`harness-middleware-and-bridge` 两个套件共 8 项，均通过。它们覆盖协议、预算、回执或重试的局部行为。跨服务授权写回、双浏览器、供应商计费、多人审片和真实工程回开均保留为上表验收。[Go 测试][g-test] · [专用工具守卫测试][g-guards] · [Agent 草稿测试][g-drafttest] · [桥接测试][g-bridgetest] · [MCP 客户端文档][mcp-client]

[返回调研导航](00-调研导航.md)

[d-root]: https://github.com/drawcast-org/drawcast.me/tree/f7ac50503174fe8f4f790989ba78e81638c19e11
[d-server]: https://github.com/drawcast-org/drawcast.me/blob/f7ac50503174fe8f4f790989ba78e81638c19e11/src/mcp/server.ts
[d-prepare]: https://github.com/drawcast-org/drawcast.me/blob/f7ac50503174fe8f4f790989ba78e81638c19e11/src/mcp/prepare.ts
[d-player]: https://github.com/drawcast-org/drawcast.me/blob/f7ac50503174fe8f4f790989ba78e81638c19e11/src/player/live.ts
[d-route]: https://github.com/drawcast-org/drawcast.me/blob/f7ac50503174fe8f4f790989ba78e81638c19e11/site/vercel.json
[d-guide]: https://github.com/drawcast-org/drawcast.me/blob/f7ac50503174fe8f4f790989ba78e81638c19e11/docs/mcp.md
[d-example]: https://github.com/drawcast-org/drawcast.me/blob/f7ac50503174fe8f4f790989ba78e81638c19e11/examples/dns.drawcast.json
[d-test]: https://github.com/drawcast-org/drawcast.me/blob/f7ac50503174fe8f4f790989ba78e81638c19e11/test/mcp.test.mjs
[d-readme]: https://github.com/drawcast-org/drawcast.me/blob/f7ac50503174fe8f4f790989ba78e81638c19e11/README.md
[d-license]: https://github.com/drawcast-org/drawcast.me/blob/f7ac50503174fe8f4f790989ba78e81638c19e11/LICENSE
[h-root]: https://github.com/chatfire-AI/huobao-drama/tree/7ee640c10ce66952c16ee05422d86c91512643cc
[h-package]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/package.json
[h-readme]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/README.zh-CN.md#L594-L605
[h-license]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/LICENSE
[h-schema]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/db/schema.ts
[h-agents]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/agents/index.ts
[h-agent-route]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/routes/agent.ts
[h-mastra]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/mastra/index.ts
[h-ui]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/frontend/app/views/drama/episode.vue
[h-script]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/agents/tools/script-tools.ts
[h-snap]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/services/snapshots.ts
[h-extract]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/agents/tools/extract-tools.ts
[h-board]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/agents/tools/storyboard-tools.ts#L313-L409
[h-prompt]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/agents/tools/image-prompt-tools.ts
[h-tasks]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/routes/tasks.ts
[h-queue]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/services/task-queue.ts
[h-gen]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/services/generation.ts
[h-ff]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/services/ffmpeg-merge.ts
[h-sub]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/services/subtitle.ts
[h-voice]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/services/character-voice-references.ts
[h-jy]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/services/jianying-export.ts
[h-takes]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/frontend/app/components/episode/ShotTakesPanel.vue
[h-boot]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/index.ts
[h-extraction]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/src/services/extraction.ts
[h-no-tts]: https://github.com/chatfire-AI/huobao-drama/blob/7ee640c10ce66952c16ee05422d86c91512643cc/backend/tests/remove-audio-tts-structure.test.mjs
[g-root]: https://github.com/StephenQiu30/glowloom/tree/5e6433f819ec038a81319194d365b1028cc8ac3f
[g-assembly]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/app/agent.go#L42-L80
[g-run]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/src/sessions/service.ts
[g-pi]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/src/pi/producer.ts
[g-gateway]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/src/pi/gateway.ts
[g-mcp]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/agent/adapter/http/mcp.go
[g-client]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/src/business/mcp-client.ts
[g-commands]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/app/agent/canvas_commands.go
[g-temporal]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/src/temporal/workflows.ts
[g-studio]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/frontend/src/app/short-drama/drama-project.tsx
[g-public]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/agent/adapter/http/public.go
[g-catalog]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/agent/adapter/http/short_drama_mcp.go
[g-drafts]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/src/sessions/canvas-drafts.ts
[g-draftwrite]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/app/agent/canvas_drafts.go
[g-skills]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/agent/adapter/http/skills.go
[g-config]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/src/config.ts
[g-domains]: https://github.com/StephenQiu30/glowloom/tree/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/capabilities
[g-private]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/app/agent/canvas_access.go
[g-creation]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/app/agent/creation.go
[g-batch]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/app/agent/batch_creation.go
[g-shot]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/app/agent/shot_delivery.go
[g-export]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/app/agent/exports.go
[g-test]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/agent/adapter/http/mcp_gateway_test.go
[g-guards]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/internal/agent/adapter/http/short_drama_mcp_test.go
[g-drafttest]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/tests/canvas-drafts.test.ts
[g-bridgetest]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/agent/tests/harness-middleware-and-bridge.test.ts
[g-boundary]: https://github.com/StephenQiu30/glowloom/blob/5e6433f819ec038a81319194d365b1028cc8ac3f/backend/tests/agentboundary/builtin_skill_test.go
[d-endpoint]: https://drawcast.me/mcp
[apps]: https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx
[temporal]: https://github.com/temporalio/sdk-typescript/blob/main/packages/workflow/src/workflow.ts
[mcp-tools]: https://modelcontextprotocol.io/specification/2025-11-25/server/tools
[mcp-client]: https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/get-started/first-client.md
