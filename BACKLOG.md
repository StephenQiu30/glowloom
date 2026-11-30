# 当前待办

这里只记录尚未完成的工作、阻塞和验收入口。涉及多个领域时，只保留一条待办并链接到对应计划。设计决定和验收证据维护在各自的 Workspace 文档，提交与构建结果见 Git 和 GitHub Actions。

| 待办 | 完成条件 | 来源 |
| --- | --- | --- |
| 首条真实云模型接入：方舟 Seedance | 校准运行镜像与数据库目录，验证一个获授权的 720p 文生视频型号。交付可选择的模型、原任务回执、可播放视频及按实际 Token 核对的流水。 | [Plan29 首条真实线路](workspace/content/plan/29-模型与供应商接入扩展实施计划.md#first-live-seedance) |
| 内置模型预设覆盖 | 按型号与账号验证真实渠道，核对图像用量回执和即梦两款视频的采购账单，确认供应商对非整秒时长的计费口径。 | [Plan36 预设与结算验收](workspace/content/plan/36-模型销售定价与结算执行计划.md#official-media-presets) |
| Agent AI 网关与 Go 钱包联通 | T-AGV2-11 先隔离验收 Seedance 单镜的预算、用量和一次扣费，再联验文本授权段及各公共调用入口。 | [Plan43 统一运行时网关](workspace/content/plan/43-Agent服务Mastra架构重构执行计划.md#ai-runtime-gateway-rollout) |
| 积分钱包发放与充值 | T-CREDIT-15 补齐来源批次、模型适用范围、有效期和冻结分摊。T-CREDIT-17 验收单一支付渠道、幂等到账和原单退款。 | [Plan32 统一钱包](workspace/content/plan/32-模型商业计费与积分系统实施计划.md#credit-service-foundation) |
| 资产工作台两级导航与游标续载 | 完成来源和筛选行的桌面与窄屏验收，生成历史按日合组，资产列表按游标滚动续载并取消每页控件。 | [Plan22](workspace/content/plan/22-资产对齐即梦实施计划.md#两级导航按日历史与游标续载) |
| 短剧 Skill 生产链路 | 接入隔离脚本执行、结构化项目成果写回、媒体审批与真实生成渲染，并验证中断后的续跑。 | [设计49](workspace/content/design/49-AI短剧制作三层Agent与六阶段Workflow设计.md) · [研究02](workspace/content/research/02-短剧开源Skill套件接入调研.md) |
| 普通画布单镜端到端验收 | 完成 T-CONV-23 的双账号浏览器验收，核对 Agent 文本授权段账单和逐次媒体审批。真实 T-CONV-24 依赖首条 Seedance 线路、已验证文本模型和项目消费授权。 | [Plan31](workspace/content/plan/31-对话工作台与参考输入一致性实施计划.md) |
| Agent 项目上下文与检索评测 | 在获准语料上验证上下文、项目记忆与 RAG 的联合质量、延迟、费用和撤权行为。 | [设计32](workspace/content/design/32-完整创作AgentHarness与Skill多Agent架构设计.md) · [Plan43](workspace/content/plan/43-Agent服务Mastra架构重构执行计划.md) |
| Go 域边界实施 | 分阶段验证跨域准入、结果归档和账务回执，通过对应 owner 的独立验收后再切换。 | [Plan42](workspace/content/plan/42-Go模块化单体架构改造执行计划.md) |
| 旧 Operation 历史与作品入口 | 待确认。根据部署调用及历史记录核对旧画布与个人历史分页、作品读写的保留范围。 | [Plan42](workspace/content/plan/42-Go模块化单体架构改造执行计划.md#5-2026-11-28-架构治理验收) |
| 旧 Operation 派单处置 | 待确认。当前仓库的旧供应商、Codex 和流程派单注册器只在测试装配中调用。核对部署版本、未消费任务和历史回执保留要求后决定退役范围。 | [Plan42](workspace/content/plan/42-Go模块化单体架构改造执行计划.md#5-2026-11-28-架构治理验收) |
| 旧 Catalog 诊断任务处置 | 待确认。仓库中旧探测构造入口仅由集成测试调用。退役前核对部署队列、在途诊断、历史 `catalog.provider_check` 证据及保留要求。 | [Plan42](workspace/content/plan/42-Go模块化单体架构改造执行计划.md#5-2026-11-28-架构治理验收) |
| 主体语音存量执行 | P2。`328324cf9` 将公开请求切到 `ai.voice_intent` 并卸下旧 worker。核对生产 `subject.voice_job` 的状态和消费者，确认旧 ID 与永久键的查询、恢复和重复接单语义，再决定存量适配或退役范围。 | [设计25](workspace/content/design/25-统一主体库与创作引用设计.md#78-豆包智能配音) · [Plan21](workspace/content/plan/21-统一主体库与创作引用实施计划.md#62-智能配音可用性) |
| 模型销售定价与结算验收 | 按模型规格对照官方估算、审核售价、原线路采购实账和未知结果恢复。完成 Agent 文本授权段的精确合计与一次核销。 | [Plan36](workspace/content/plan/36-模型销售定价与结算执行计划.md) |
| 工程架构治理 · 前端与运行状态 | 逐项核查共享 UI、请求与缓存、应用交互状态和协作逻辑的重复实现与调用方。用用户可见契约验证每次迁移。 | [架构治理台账](workspace/content/operations/03-架构治理台账.md) |
| Canvas 格式门禁 | P2。`pnpm --dir canvas check` 在原树已报 12 个文件的 Prettier 偏差。独立收敛格式并验证门禁，控制差异只包含格式变化。 | [Canvas 工程规范](canvas/AGENTS.md) |
| 旧画布文本与本地文档 | P3。旧文本编辑器、本地文档解析及分组计算仍由测试直接引用。先核对正式富文本、存量读取和分组入口的合同，再迁移有效断言、移除遗留实现。 | [Plan23](workspace/content/plan/23-无限画布一致性改造实施计划.md#退役旧画布适配器和图片工具) |
| 工程架构治理 · 前端异步上下文 | P2。核对关闭设置后音色任务和转存原命令的恢复入口。项目历史主体及兼容选择仍有生产入口，核对调用方与存量合同后治理。 | [架构治理台账](workspace/content/operations/03-架构治理台账.md) |
| 画布引用预览的固定版本合同 | 待确认。Go 项目预览返回当前可读素材。媒体状态变更、取消清理均可推进修订。用存量画布文件与富文本绑定核对修订、物理对象身份和恢复入口，确认固定版本授权与旧引用修复规则。 | [设计10 §7.1](workspace/content/design/10-画布交互设计.md#71-编辑器与宿主) · [Plan23](workspace/content/plan/23-无限画布一致性改造实施计划.md#富文本绑定预览的回执与到期) |
| 撤权后的本机草稿反馈 | 待确认。核对失权页在草稿保护中或保护失败时的提示和可用恢复入口，以及页内导航后未完成保护的归属。当前离开提醒状态由仍挂载的工作区消费。 | [设计27 §7.11.2](workspace/content/design/27-无限画布一致性改造设计.md#7112-等待保存未知结果与权限边界) |
| 本机草稿跨版本标签页接管 | 待确认。新版已验证读取旧版草稿。核对升级前仍打开的标签页能否要求刷新后再接管日记，验证同一设备上旧客户端和新版先后写入的发布边界。 | [Plan23 §9](workspace/content/plan/23-无限画布一致性改造实施计划.md#慢存储中的画布版本归档) |
| 主体局部编辑的确认内容 | P2。核对同一画布 epoch 内撤销或后续操作覆盖字段时，卡片和设置弹窗如何确认原修改并保留可恢复输入。 | [Plan23 主体卡片保存](workspace/content/plan/23-无限画布一致性改造实施计划.md#主体卡片编辑的保存等待) |
| 主体项目媒体预览复用与失效恢复 | P3。核对节点与编辑弹窗共用同一授权预览的时效和销毁边界。验证签名到期后音视频拖动到未缓冲区的错误提示与重新授权。固定版本与项目素材保留各自的权限和版本校验。 | [Plan23 主体卡片读取](workspace/content/plan/23-无限画布一致性改造实施计划.md#主体卡片与项目媒体读取) |
| 工程架构治理 · 待确认变更 | Canvas 的 HTTP 兼容接口停用需部署调用方确认。模型调用与计费所有权切换按现有 Plan43 和真实环境验收，涉及存量格式及事务的数据改造先核验生产约束。 | [架构治理台账](workspace/content/operations/03-架构治理台账.md) · [Plan43](workspace/content/plan/43-Agent服务Mastra架构重构执行计划.md) |
