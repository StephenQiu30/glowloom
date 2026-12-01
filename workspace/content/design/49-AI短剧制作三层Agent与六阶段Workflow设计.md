# AI 短剧制作三层 Agent 与六阶段 Workflow 设计

状态：已确认并进入实施（依据 [需求34 SRC-SDMA-03](../requirement/34-AI短剧制作多Agent编排需求.md#src-sdma-03)）。本设计建立在 [设计48：Agent 服务 Pi 架构与技术选型设计](48-Agent服务Pi架构与技术选型设计.md) 的 Pi 服务、强类型 gRPC、Go 内部 MCP 和统一模型网关合同之上，参考 **Toonflow** 与 **BeefTV** 的可观察行为，由织光独立实现，定义 9:16 竖屏 AI 漫剧/动画短剧的多 Agent 协作、六阶段 HITL 流水线、MCP 工具契约与专项 Evals。

## 1. 设计目标、约束与对应规格

承接 FR-SDMA-01～08 的三层角色、分阶段产物、Skill、付费确认及私有画布。 [需求34](../requirement/34-AI短剧制作多Agent编排需求.md)。

### 1. 摘要

针对 9:16 竖屏 AI 漫剧“多集易吃书、人物易漂移、批量渲染费积分、纯自动难精修”四大痛点，本设计结合 Toonflow 与 BeefTV 的实践：

- **三层 5 角色多 Agent**：决策层 `Producer`、执行层 `ScriptAgent` / `AssetDirectorAgent` / `ProductionAgent`、监督层 `ContinuityReviewerAgent`。
- **双交互模式并存**：Temporal 推进已选阶段，Pi 角色交付可编辑草案到私有画布。创作者也可圈选画布节点，单独修改或发起生成。
- **双层一致性 + 分级动态化**：章节可提取角色、场景与道具候选。角色卡独立绑定或生成三视图。分镜逐行准备静帧和视频草稿，再绑定可用的项目资产。
- **可控成本与防死循环**：文本阶段最多两轮自动审校。创作者明确选择生成项目后才准备正式报价。Temporal 等待创作者确认原清单，Go 核验决定后派发。

### 2. 参与者

| 参与者       | 职责                                                                  |
| ------------ | --------------------------------------------------------------------- |
| 短剧创作者   | 提供创意、小说或剧本，确认生成清单，采用正式设定图和镜头 |
| Agent 维护者 | 维护三层 5 角色、六阶段短剧 Workflow、6 套短剧 `SKILL.md` 与离线 Scorers |
| Go 后端维护者 | 维护 `/internal/agent-mcp` 5 组短剧原子工具、乐观锁与预算/审批权威校验 |

### 3. 背景

Glowloom 已在 `agent/` 接入 Pi 与 Temporal 报价审批（[设计48](48-Agent服务Pi架构与技术选型设计.md)），并拥有 Go 侧 `creation/{script,bible,subject,canvas,document}` 与 `execution/gateway`。目标由 Pi 驱动制作人和专家。六阶段制作由 Temporal 调度，审批和供应商回调可跨进程等待。Go 在 PostgreSQL 中保存阶段产物、审批决定与结算回执；恢复时凭业务标识核对已完成的镜头。

### 4. 目标

- 在同一 Pi 服务装配三层 5 角色，短剧工作流支持多次独立的生成审批和素材采用，自动审校最多两轮。
- 在 `agent/skills/` 落地 6 套短剧声明式 `SKILL.md` 并绑定严格 MCP 工具白名单。
- 在 `agent/evals/` 落地短剧专项独立评分器（主体绑定率、未审批零扣费、监督层打回收敛）。
- 在 Go `backend/internal/app/agent/` 复用并补齐短剧 MCP 业务工具，强制乐观锁与收费审批凭证校验。

### 6. 价值

- **人物与剧情连贯性大幅提升**：按剧情引用和已采用素材减少人物、服饰和场景漂移。
- **算力与积分损耗可控**：监督层在申请生成前检查缺失和冲突的设定。创作者可以只生成或重抽选中的任务。

## 2. 关键场景与流程

### 5. 使用场景

| 场景                 | 模式               | 关键链路                                                                     |
| -------------------- | ------------------ | ---------------------------------------------------------------------------- |
| 整集漫剧从零生产     | 六阶段 Workflow    | 创意或剧本 → 核对剧集事实 → 选定设定资产 → 准备分镜 → 创作者按需发起后续制作 |
| 画布单镜重抽或改运镜 | 无限画布副驾驶模式 | 创作者圈选画布节点 → `ProductionAgent` 读取邻镜上下文 → 单镜重新报价，用户确认后生成   |
| 跨重启审批恢复       | 恢复原运行  | 准备好的生成清单等待批准时 Worker 重启，恢复后推进原清单并核对原任务       |

## 3. 备选方案与取舍

制作人和专业角色通过声明式 Skill 和授权工具交接。先建可编辑文字、角色、场景、道具与分镜草稿，再按明确审批启动生成。

## 4. 详细设计

### 7. 方案

#### 7.1 三层 5 角色职责划分（已确认）

| 层级   | 角色 ID               | 核心职责                                                           |
| ------ | --------------------- | ------------------------------------------------------------------ |
| 决策层 | `producer`            | 意图路由、选择 Workflow 或画布副驾驶模式、协调子 Agent 与审批收口   |
| 执行层 | `scriptwriter`        | 原著/创意摄入、提取章节事件图谱（Event Graph）、分集大纲与可拍摄剧本 |
| 执行层 | `asset_director`      | 从剧本整理角色、场景、道具和造型，给出提示词、参考与采用建议 |
| 执行层 | `production`          | 基于选定的正式素材准备分镜、画布连线、关键帧与视频草案 |
| 监督层 | `continuity_reviewer` | 独立只读审校：检查剧情连贯、主体引用覆盖、服化道一致性与预算合规    |

#### 7.2 按 BeefTV 的制作入口组织

<a id="asset-first-workflow"></a>

以 BeefTV **v2.6.2** 的公开源码及官方案例为基线。项目概览按剧情章节、角色与资产、分镜、后续镜头制作组织，创作者可直接进入相应工作区。[项目概览](https://github.com/glanderness/BeefTV/blob/v2.6.2/web/src/pages/projects/detail/overview.tsx#L29-L37)

| 入口 | 首轮对齐的行为 |
| --- | --- |
| 章节 | 从当前章节提取角色、场景和道具文字候选，记录来源。在项目资产按分类确认或合并。保存章节正文、选定项目画风后可独立生成文字分镜，输入可带待确认的角色描述。[章节操作](https://github.com/glanderness/BeefTV/blob/v2.6.2/web/src/pages/projects/detail/chapters.tsx#L362-L456) · [给分镜提供已确认与待确认角色](https://github.com/glanderness/BeefTV/blob/v2.6.2/web/src/pages/projects/detail/chapter-storyboard-production.ts#L40-L74) |
| 角色卡 | 根据角色设定与项目画风，主动生成一张包含正、侧、背面的三视图。也可以选择已有的整张三视图。生成结果归档后绑定到同一角色的新版本，可同时作为角色主展示图。[角色卡操作](https://github.com/glanderness/BeefTV/blob/v2.6.2/web/src/pages/projects/detail/assets.tsx#L326-L356) · [生成任务绑定](https://github.com/glanderness/BeefTV/blob/v2.6.2/backend/internal/app/project_character.go#L37-L83) · [角色版本](https://github.com/glanderness/BeefTV/blob/v2.6.2/backend/internal/project/character.go#L153-L181) |
| 场景与道具 | 在项目资产确认这两类候选。需要画面时，可用已有素材或画布上的独立图片节点。正式镜头引用已就绪的素材及对应版本。[项目资产列表](https://github.com/glanderness/BeefTV/blob/v2.6.2/web/src/pages/projects/detail/assets.tsx#L479-L502) · [官方案例](https://github.com/glanderness/BeefTV/blob/v2.6.2/docs/content/docs/overview/examples.mdx#L8-L48) |
| 分镜与画布 | 准备可编辑的分镜行，可同时建立计划中的首帧、视频草稿和连线。用户可以改一镜、只做首帧或挑镜头生成。媒体制作按已就绪的上游引用分批。[分镜准备](https://github.com/glanderness/BeefTV/blob/v2.6.2/backend/internal/operations/storyboard_prepare.go#L14-L42) · [画布 Skill](https://github.com/glanderness/BeefTV/blob/v2.6.2/plugins/beeftv-skills/skills/beeftv-canvas/SKILL.md#L50-L58) |
| 生成与恢复 | Agent 可以准备并提出用户目标内依赖已就绪的一批；确认后按原清单执行、等待、归档和回填。后续依赖就绪时可继续准备下一批。重做只作用于选中的原节点。[生成订单](https://github.com/glanderness/BeefTV/blob/v2.6.2/backend/internal/operations/generation_order_store.go) · [画布 Skill](https://github.com/glanderness/BeefTV/blob/v2.6.2/plugins/beeftv-skills/skills/beeftv-canvas/SKILL.md#L50-L62) |

一张三视图本身就能作为主展示图。文字分镜与正式媒体引用按各自是否就绪推进。角色、场景或道具缺图时，保留文字草稿及已有结果，等待该镜所需的实际参考。2x2 宫格是可选创作方法。

Temporal 承担织光服务端的持久审批、原任务等待和恢复。每次付费仍核对明确的任务清单，依赖就绪后新增的任务须再确认。Go 持有项目权限、素材版本、任务与账本。内容仍按织光的私有画布约定交付。[需求33 付费确认](../requirement/33-Agent服务架构重构与技术选型需求.md#src-agv2-08)

#### 7.3 复用 Go 工具与保存边界

1. **剧本与项目证据**。读取 `script_workspace`、`script_sources`、`search_project_evidence`、`read_project_evidence`，保留剧本来源、场次和事实版本。
2. **设定与素材**。用 `subject_list`、`subject_get`、`media_list` 和 `media_image_inspect` 核对主体和图片。创作者采用后由 Go 写入正式设定和引用。
3. **画布**。用 `canvas_get` 核对选区。草稿写回沿用正式画布命令与内容修订。宫格切分按选择的静帧任务接入。
4. **生成与恢复**。用 Go 正式报价与提案工具提交选中的单项或批次。Temporal 收到原批准后由 Go 确认和派发，使用 `operation_task` 查询原任务。
5. **采用和导出**。镜头采用沿用已有业务命令。选择交付时使用原导出任务和回执。

#### 7.4 自有 Skill 的组织与接入

以 [需求34 SRC-SDMA-04](../requirement/34-AI短剧制作多Agent编排需求.md#src-sdma-04) 为准。BeefTV 将不同工作方法组织为独立 Skill 包。宿主固定用户选中的版本，恢复时按固定版本补回内容。织光用自己的内容与工具权限实现同样的组织方式。[BeefTV 官方技能包](https://github.com/glanderness/BeefTV/tree/v2.6.2/plugins/beeftv-skills) · [选用与版本接入](https://github.com/glanderness/BeefTV/blob/v2.6.2/agent-host/durable-extensions.mjs#L69-L110)

| 层级 | 织光约定 |
| --- | --- |
| 目录与职责 | 每项方法以 `agent/skills/<name>/SKILL.md` 为入口，声明用途与工具范围。较长的规范、样例和模板放在包内静态附件。章节资产提取、角色三视图、分镜准备和付费生产按任务独立编写。 |
| 发现与选用 | Agent 的目录扫描发现内置 Skill。普通对话 Run 可通过 `skill_names` 指定套件，画布节点使用其 Skill 字段。市场或私有 Skill 仍用 Go 核验过的发布资源。内置目录的界面手选入口与项目安装列表仍有待联通。 |
| 会话与工具 | 受理时固定正文、附件和摘要到 PostgreSQL。Pi 需要细则时从该 Run 的快照读取。执行范围由角色、所选资源和业务授权共同收口，Go MCP 校验读写。Temporal 负责已有的媒体确认和任务恢复。 |
| 已接入 | `chapter-asset-extraction` 整理角色、场景和道具候选及出处。`short-drama-storyboard` 使用织光画布选区和项目依据准备逐镜草稿。`shot-delivery-review` 核对原生成任务、归档素材及项目证据。三项均接入现有 Go 只读工具。 |

#### 7.5 可编辑的开源 Skill 模板

[研究02](../research/02-短剧开源Skill套件接入调研.md)中的两套模板可导入项目画布。模板实例是普通画布组，组内文本节点声明 Skill 名称及任务。用户可编辑、重组和连线，运行时以已保存的节点与连线为准。每个步骤读取固定版本的 Skill，并把直接依赖的结果传给下游。

当前模板交付文本创作结果和节点回执。市场发布声明式 Skill 与静态附件。确定性校验、业务写回和媒体任务使用平台已有执行器与业务回执。

#### 7.6 复用能力与服务接入

以[需求34 SRC-SDMA-05](../requirement/34-AI短剧制作多Agent编排需求.md#src-sdma-05)为准。优先复用能进入创作与验收闭环的方法。

| BeefTV 能力 | 织光落点 | 当前边界 |
| --- | --- | --- |
| 章节候选与画布逐镜准备 | `chapter-asset-extraction`、`short-drama-storyboard` 与正式画布命令。每行保留镜头、项目引用和缺项。 | Skill 可运行。章节候选确认、按目标自动展开画布、结果回到原节点待联验。[画布 Skill](https://github.com/glanderness/BeefTV/blob/v2.6.2/plugins/beeftv-skills/skills/beeftv-canvas/SKILL.md) |
| 准备就绪镜头、批准后核对原任务 | `short-drama-produce` 准备，Go 固定报价与审批清单，Temporal 恢复原任务。 | 有单项及批次审批和原任务回执。角色卡自动绑定与关画布后的回填待联验。[生成订单](https://github.com/glanderness/BeefTV/blob/v2.6.2/backend/internal/operations/generation_order_store.go) |
| 镜头交付分段核查、局部修改 | `shot-delivery-review` 读取生成任务和项目依据，识别归档、待对账、失败与引用差异，保留旧候选。 | 已接入回执级核查。Go 可读取图片及抽取视频帧，当前模型链路为文本。画面与声音暂由创作者核看。[媒体审片 Skill](https://github.com/glanderness/BeefTV/blob/v2.6.2/plugins/beeftv-skills/skills/beeftv-media-review/SKILL.md) |
| 高潮优先、特定模型提示词、时间线交付 | 可按需整理为风格、模型或导出 Skill。 | 项目设定、分镜和审片完成产品验收后再评估默认启用价值。[官方 Skill 目录](https://github.com/glanderness/BeefTV/tree/v2.6.2/plugins/beeftv-skills/skills) |

**运行分工。** 前端提交选定的私有画布、章节或镜头及其修订和 Skill。Go 校验范围并经 gRPC 受理 Run。Pi 用固定的 Skill 装配制作人、相关专家和只读审校；用户启动流程图时按已保存的节点依赖逐步执行。Vercel AI SDK 把 Pi 的模型请求接到 Go 统一模型网关。Go MCP 提供项目证据、画布命令、报价和任务回执。[Agent 服务选型](48-Agent服务Pi架构与技术选型设计.md)

**执行与写回。** Temporal 接手需要长时间等待的步骤，包括原清单确认、供应商任务等待与恢复。Go 管理业务状态和版本，用原任务、目标和修订校验结果回填。画布按章节与每镜头显示草稿、原任务、候选及核查结果。源修订已变时保留新候选并提示复核，用户手改继续保留。

**项目知识与评估。** 剧本、人物、场景、道具和分镜的资料留在项目，Agent 先定位再读取证据。独立核对解析出的事实、检索召回及判断和修订建议，交付回执及媒体验收各自留证。[项目知识库设计](50-创作项目知识库设计.md)

## 5. 异常、风险与恢复

创作者可以编辑、重试和单独采用。失败按阶段定位；重放不得建重复卡片或覆盖手改，付费项核对原任务及授权。

## 6. 技术验证

由[PRD35](../prd/35-AI短剧制作多Agent编排.md)定义产品接受范围，[Plan44](../plan/44-AI短剧制作多Agent编排执行计划.md)负责复现、记录版本与证据。下面的技术验证按各场景的适用范围执行。

### 8. 实施与验收

验收标准见 [PRD35](../prd/35-AI短剧制作多Agent编排.md)，执行任务与验证命令见 [Plan44](../plan/44-AI短剧制作多Agent编排执行计划.md)。

[设计导航](00-设计导航.md) · [需求34](../requirement/34-AI短剧制作多Agent编排需求.md) · [PRD35](../prd/35-AI短剧制作多Agent编排.md)
