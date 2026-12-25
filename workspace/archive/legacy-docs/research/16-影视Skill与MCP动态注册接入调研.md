# 影视 Skill、工具与 MCP 动态注册接入调研

**观察日期**　2026-12-03，北京时间。织光基线为 `main@e3f11bee`。本文把需求中的「beeftb」按影视画布项目 BeefTV 理解。GitHub 用于核对六个上游仓库的固定提交、清单、实现和许可证，Firecrawl 用于核对公开文档，Context7 用于核对 MCP TypeScript SDK 和 Mastra 客户端接口。以下实测在隔离环境执行。[织光基线][g-root] · [前次短剧套件调研](02-短剧开源Skill套件接入调研.md) · [前次 Agent 画布接入调研](15-Drawcast与火宝短剧的Agent画布接入调研.md)

## 接入决策

建议先发布一个能从短剧工作室直接调用的「跨场连戏审稿」。创作者选择一集，助手读取已发布的剧本、角色和道具资料，返回逐条判断和可打开的原文引用。它能同时检验影视方法能否装入、主助手能否找到专家、专家能否拿到正确工具，以及结果能否回到原入口。首批方法选 ZenStory 的剧本审查和 director-skills 的角色、服装、道具连续性模板。站位编排排在其后，先解决输入适配。剪辑、渲染与真实供应商生成不作为这条链的前置依赖。

织光已有三个可复用的部分。Go 管理私有 Skill 的不可变版本，Node 的领域目录会在查询时发现新清单，Pi 按清单里的专家 ID 建立委派工具。主要缺口也有三个：把发布版本和稳定的入口动作关联起来，给私有包之外的共享发布建立授权和回退，以及把外部 MCP 服务身份纳入工具绑定。先补这三处即可沿用现有运行器。[私有包存储][g-private] · [领域注册][g-domains] · [Pi 委派][g-pi] · [MCP 客户端][g-client]

## 开源影视方法的选择

高星候选已扩展至清单的全部 121 个条目，另含 16 个平台、三轮上游盲评和十二个真实包的导入对照。见[GitHub 高星短剧 Skill 与盲评对照调研](17-GitHub高星短剧Skill与盲评对照调研.md)。

「包数」按固定提交中可以独立定位的目录计算。根索引、嵌套角色资料、测试样例和嵌入副本分别核对。许可证列记录所指目录或根文件的声明。实际分发时一并保存对应版本的 LICENSE、适用的 NOTICE 和素材来源。

| 项目与版本                                              | 可以拿来做什么                                                                                                                        | 接入时要转换什么                                                                                                                                                                                                                           |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ZenStory drama-skills，`028d8698`，MIT                  | 12 个顶层短剧 Skill。总入口分派原著拆解、剧本、资产、分镜、图像与视频提示、制作和审查。审稿包按对象拆评分依据，可单独取用。           | 首发只取审稿方法。其生产适配规范中的任务摘要、准备和确认可借鉴，文件目录、确认口令和供应商适配由织光现有业务承接。[总入口][z-entry] · [审稿包][z-review] · [制作适配合同][z-adapter] · [许可][z-license]                                   |
| director-skills，`35ca0a2b`，MIT                        | 根入口下有 9 个专项包。连续性包把角色、地点、道具、服装和视觉锚点拆成模板，适合回答跨镜头哪些属性要锁定。                             | 将模板里的身份、外观、持物、变化原因映射到正式实体 ID、版本及场次。原文缺少证据时返回待补项；只读审稿与修改正式设定使用不同动作。[连续性包][d-bible] · [道具模板][d-prop] · [许可][d-license]                                              |
| shuohao-skills，`8af10e0e`，Apache-2.0                  | 7 个顶层包覆盖大纲、剧本、美术、人物、角色参考、站位与分镜。站位包给出了群戏站位、朝向及样例输入输出。                                | 上游预期剧本 JSON、美术 JSON 和本地脚本。织光需从正式场次与场景资产构造输入，将输出落为待采用建议。包声明的 Read、Write、Bash、Task、Glob 在本项目没有同名授权。[站位方法][s-stage] · [站位步骤][s-pass] · [许可][s-license]               |
| Model Studio spark-video，`5336ca26`，仓库根 Apache-2.0 | 一个顶层入口，六个角色 Skill 位于它的 references 中，含编剧、导演、角色、分集和渲染前后核查。可以参考各角色之间交什么、何时要求返修。 | 这些嵌套文件可以作为附件加载；若需要六个独立可选专家，发布者须逐项声明角色和依赖。只移植分工、交付与质检方法，供应商配置、脚本和素材分别审查。[入口][sp-entry] · [架构][sp-arch] · [许可][sp-license]                                      |
| BeefTV，`62191f0c`                                      | 官方插件的 skills 目录含 10 个包。媒体审查方法把元数据、关键帧、连续画面、声音和时间码分开，适合让助手说明判断的依据。                | 可先取审查方法。画面一致性结论需要实际媒体；仅有剧本文字只能核对设定。插件目录有独立 MIT，主仓根 LICENSE 对适用代码另设 Source Available 条款，逐路径判断复用范围。[媒体审查][b-review] · [插件许可][b-pl-license] · [主仓许可][b-license] |
| Toonflow，`2112d7cd`，仓库根 MIT                        | 视频制作 workflow 入口按任务选择阶段及 SOP；分镜团队另外声明导演、编写和审阅成员，以及各自工具、技能和知识文件。                      | 借用「方法在包里、委派在团队清单里」的组织方式。上游的工作区写文件语义应映射到织光的提案、采用与正式版本。[制作方法][t-workflow] · [分镜团队][t-team] · [许可][t-license]                                                                  |

## BeefTV 和 Toonflow 怎样把方法交给助手

| 问题               | BeefTV                                                                                                                                             | Toonflow                                                                                                                                                                     | 织光取舍                                                                                                                                                                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 作者如何交付       | 官方支持 Markdown、ZIP、GitHub 子目录，以及插件声明。官方插件用 `plugin.json` 指向技能目录，另用 `mcp.json` 指向 SkillHub。                        | 工作区与全局目录由同一套 Pi 扫描规则读取，工作区同名项优先，全局包受启停控制。                                                                                               | 导入时解析来源并固定提交和子目录。进入项目发布目录前校验和预览，明确显示来源与版本。对同名不同来源使用稳定 ID，避免一次安装改变既有运行。[BeefTV 安装说明][b-doc] · [插件清单][b-plugin] · [SkillHub 配置][b-plugin-mcp] · [Toonflow 扫描器][t-skills]                                      |
| 日常怎样找到方法   | 先提供可选技能信息，激活后保存 Skill ID、版本 ID 和内容哈希；压缩上下文后按这些指针和窗口预算恢复所选正文。                                        | `skillOperator` 可实时列目录，再按需读取正文或附件；创建、更新随授予的能力开放，允许要求用户显式调用。运行时与目录复用技能来源。                                             | 快捷入口、手动点选、自然语言推荐共用目录。同一次运行保留所选版本和附件，只向模型展开当轮需要的方法。[BeefTV 激活与恢复][b-active] · [Toonflow 技能工具][t-op] · [运行时组装][t-res]                                                                                                         |
| 工具与团队如何接入 | 宿主按 MCP 配置识别连接变化，管理连接和工具；另有供外部助手调用 BeefTV 的服务端网关。SkillHub 地址指向技能市场，要访问画布还需相应画布网关与授权。 | 根据启用的服务发现工具，按服务区分工具名，配置变更替换连接，执行前复核启用状态；本地与 MCP 工具重名会报错。团队清单指定入口和可委派成员。其对外 MCP 服务另行声明支持的能力。 | 分清对内消费工具、对外发布织光能力两个方向。先接内部助手消费已注册服务，对外画布继续沿用现有业务授权。借用命名空间、连接更新、委派名单；付费及正式写入继续受业务约束。[BeefTV MCP 宿主][b-mcp] · [对外网关][b-gw] · [Toonflow MCP 管理][t-mcp] · [工具汇总][t-tools] · [对外服务][t-server] |

## 三个入口的输入、输出和项目范围

| 入口和用户动作                         | 最少输入                                                 | 返回给创作者                                                                                         | 可调用的能力                                                                               |
| -------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 生成区，「把这段文字改成三个分镜想法」 | 当前文字、用户显式附上的素材或约束                       | 可继续编辑的建议或生成参数草稿                                                                       | 未绑定项目时只推荐 `submitted-text` 方法。实际发起生成仍走现有报价与确认。                 |
| 无限画布，「检查这两张分镜是否接得上」 | 所属项目、画布、选中节点及修订、目标动作                 | 针对所选节点的审查，或可预览并采用的字段改动                                                         | 选区只授予必要读取范围。采用前检查节点和修订，冲突时重新预览。空画布可先用纯文本方法。     |
| 短剧工作室，「核对本集角色和道具连戏」 | 所属项目、集、正式剧本版本；可指定场次、角色、道具或整集 | 每条判断带场次、对象、已打开原文；区分有据支持、存在矛盾、证据不足。创作者可由引用定位并发起后续修改 | 制片主助手委派只读连戏专家。涉及正式设定、画布草稿和生成任务时，由独立的现有业务动作接手。 |

这三处应消费同一份能力投影。菜单顺序和推荐词可以不同，项目范围与工具授权由服务端解析。RAG 提供「这一集已确认什么」和对应版本，Skill 提供「怎样审稿」。资产参考图缺失时可报告视觉证据不足。剧本写明同一枚戒指，不能据此确认生成画面中的戒指外观。[现有证据审稿合同][g-evidence-pack] · [检索回执与引用校验][g-evidence] · [入口与画布既有调研](15-Drawcast与火宝短剧的Agent画布接入调研.md)

## 织光现有链路与具体缺口

| 链路       | 固定提交中的行为                                                                                                                                                                                                                                                                      | 要补的工作                                                                                                                                                                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 包与目录   | 有 7 个生产领域目录，内含 5 个生产 `SKILL.md`。独立 Skill 注册器从 `GLOWLOOM_AGENT_SKILLS_DIRS` 扫描，默认未配；领域根默认 `capabilities`，镜像复制该目录。已有运行实例在查询目录和选择领域时重读清单。独立包只有指定 `catalog-title` 才出现在内置目录。                              | 单副本验证可先用受控目录。多副本要共享不可变制品与当前发布指针，使用临时区校验后原子发布。一个坏清单可能使整个领域扫描报错；Go 聚合内置目录失败时仍可只返回私有行，界面需区分「无适用能力」和「目录暂不可用」。[加载器][g-loader] · [目录投影][g-catalog] · [领域注册][g-domains] · [配置][g-config] · [镜像][g-docker] · [目录汇总][g-http] |
| 私有安装   | BFF 和 Go 已支持对项目路径下的 `agent/skills` 执行 GET、POST，以及版本启停 POST。导入传 request_id、name、version、body 和按相对路径 Base64 编码的附件，可用已有 skill_id 发布新版本。Go 校验 frontmatter、相对路径、单文件与总大小。版本归属是 actor、org、scope，项目路径负责准入。 | 使用现有接口做私有方法预览与安装。团队共享需显式建发布范围和项目授权，不能把一个成员的私有版本当成全项目已安装。安装重试复用 request_id；相同版本内容变更应另发版本。[HTTP 合同][g-http] · [存储与权限][g-private] · [BFF][g-bff]                                                                                                            |
| 会话装配   | 私有包通过 `skill_load_bundle` 按运行授权取回，领域选择用包名与目录摘要。Node 固定正文和附件树，Pi 可读包内资料。显式选择会加载所选正文。兼容路径在未给选择且无私有包时可以带入全部已发现独立包。Go 的 resource_hash、Node 的文件树 digest 和领域目录摘要覆盖的对象不同。             | 保留历史会话重放；新入口明确提交选择结果，包括「未选择」。固定运行快照，升级只影响新选取，撤销权限对后续调用立即生效。缓存与幂等键要标明使用哪种摘要。[包获取][g-runskills] · [会话装配][g-session] · [快照存储][g-store]                                                                                                                    |
| 入口和专家 | 通用会话已有目录选择与快捷建议，基线代码取前四个候选。画布按操作指定 `requiredPackage`，工作室给分镜和资产按钮写入具体包名，整集分镜执行校验 `drama-scene-shots`。领域清单已经能生成 `delegate_<expert.id>`，但专家角色和输出校验类型有受控枚举。                                     | 将入口稳定动作映射到授权领域版本。保留「整集」「选区」「正式版本」校验，改按输入能力和输出合同选处理器。新增已有角色的新方法只发布清单；新增输出类型、工作流执行器或信任角色仍须实现一次。[通用助手][g-ui] · [画布入口][g-canvas] · [工作室按钮][g-studio] · [运行分支][g-session] · [专家注册][g-pi]                                        |
| 工具与 MCP | Go 的 `businessTools()` 发布业务工具及 effect/roles。Agent 使用 Mastra，生产配置只有 `servers.glowloom`，地址是 `/internal/agent-mcp`。领域按工具名、输入 schema、effect 与运行授权筛选；当前匹配逻辑专门识别 `glowloom_`。只读审查角色不能写，付费提交由现有业务流程处理。           | 注册外部 MCP 时必须给依赖增加服务身份，分别解析连接凭据、风险与租户授权。声明一个 URL 或在包里写一个工具名都不足以走通领域调用。[业务工具注册][g-tools] · [MCP 客户端][g-client] · [领域工具绑定][g-domains] · [调用治理][g-wrap]                                                                                                            |

[调研 02](02-短剧开源Skill套件接入调研.md) 记录的 19 个第三方包对应历史提交 `58cbb6cf5`。本次在当前主线重新核对了生产目录、默认配置和镜像输入，未将历史库存计为助手当前可用能力。现有设计已规定领域包的归属和运行职责，下面的方案落在这一边界内。[Agent 能力组织设计](../design/48-Agent服务Pi架构与技术选型设计.md) · [运行资源目录设计](../design/48-Agent服务Pi架构与技术选型设计.md#agent-resource-layout)

## 怎样发布并从助手直接调用

### 1. 分别注册方法、工具服务和入口动作

| 注册对象       | 维护者与最小记录                                                                                                                                                         | 生效点                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| 方法与专家包   | 发布者提交固定仓库、提交、子目录、许可证、包版本及文件摘要。沿用 `domain.json` 的 contract、access、skills、experts、tools；声明 scope、输入和输出类型、必选与可选依赖。 | 导入到暂存区，校验正文、附件、角色、合同和授权。发布成功后原子切换可用版本，生成只读目录。                          |
| 工具服务与依赖 | 平台维护稳定 server ID、传输和地址、凭据引用、允许的项目、服务状态、配置版本。每个绑定记录服务 ID、远端原名、输入 schema 摘要、经本地审核的 effect 与授权角色。          | 经认证列出工具后绑定；调用时再次核验服务、角色、项目和运行授权。第三方自报的只读提示没有授予权限的效力。            |
| 入口动作与推荐 | 产品定义有限的入口及输入上下文，发布者声明适用入口、动作、别名、示例和输出合同。项目可指定各动作默认版本。                                                               | 前端发动作与已选对象，服务端解析成一个可见包及固定版本。UI 显示标题即可。旧客户端发具体包名的请求在迁移期继续校验。 |

**私有作者可以先走现有合同。** 对 `/api/projects/{pid}/agent/skills` 发 POST，`body` 保留原始 frontmatter 和正文，`resources` 的键用相对路径、值用原文件字节的 Base64。单个正文或附件上限 256 KiB，最多 256 个附件，解码后的正文与附件合计不超过 1 MiB。返回的 `skill_id / version / resource_hash` 可由助手作为 `manifest.skills` 的一项提交。内置领域经同一项目目录取得的是 `name / digest`，提交到 `manifest.builtin_skills`，每轮显式选择一个领域。项目共享、入口推荐和第三方服务绑定由下面的发布设计补齐。[私有安装与限制][g-private] · [会话选择的序列化][g-manifest] · [领域选择校验][g-domains]

**一个可实现的发布例子。** 基于现有 `project-evidence-review/domain.json` 复制一份，改领域 ID 为 `episode-continuity-review`，设定新标题和版本，保留 `scope=current-project`、`input.type=text`、`output.type=evidence-review` 和已有两项只读工具的完整 schema。领域的 `skills` 列出 `short-drama-review`，将经审核的目录放入同包 `skills/short-drama-review/`。专家可命名为 `episode_continuity_reviewer` 并复用 `continuity_reviewer` 角色；把哪些模板要读、何时报告缺证写入专家说明。发布者须按上游许可带上来源与通知。上述字段属于现有领域格式。拟新增的「工作室／核对本集连戏 → 该领域」放在动作注册记录中，现有严格清单不接受任意扩展字段。[现有可复制合同][g-evidence-pack] · [清单解析器][g-domains]

**创作者的一次调用。** 用户在工作室说「核对第 2 集里小周拿的红伞前后是否一致」。入口已有当前集和正式版本时，目录先按项目权限、入口、输入和可用依赖过滤，再按动作或示例匹配。显式选包优先；只有一个合适只读方法时直接运行，多个同名角色或不同剧本版本影响结论时只询问歧义项。主助手按清单委派专家，专家用 `search_project_evidence` 找场次、别名和道具，再用 `read_project_evidence` 打开具体版本。已有审稿输出支持 `supported / contradicted / insufficient`，宿主校验当轮证据编号。若上一场持伞、下一场没写持物，应回答「缺少本场持物记录」并附已读来源；只有已读原文发生冲突才报矛盾。首版用目录元数据和已绑定上下文即可，不必为技能推荐新部署向量库。[证据回执与判定][g-evidence] · [项目 RAG 既有选型](12-Agent与项目RAG产品方向决策报告.md)

**渐进加载。** 列表只给模型或用户名称、适用条件、输入输出以及可用状态。确定方法后读取所选正文，需要判断站位、持物或服装时再读取对应参考。不要一次把全部剧本、Skill 正文、所有服务的工具描述放进上下文。审稿模板属于包内资源；剧本文字、人物版本、画布节点和来源引用由业务服务按项目授权提供。Agent Skills 标准规定基础 frontmatter 和可选资源目录，其中 `allowed-tools` 是实验性字段，包里的脚本按内容处理；需要执行的确定性转换另行注册成受控工具。[Agent Skills 规范][as-spec] · [织光资源加载][g-loader] · [Pi 运行时][g-pi]

### 2. 接外部 MCP 的运行链

1. **注册服务。** 先支持平台批准、可达的 Streamable HTTP 服务。平台保存凭据引用和允许的目的地址，连接以项目授权身份建立。若未来确需本地 stdio，单独部署受管执行器。现有 Go 业务令牌、运行身份头和存储凭据只发给其指定服务。
2. **发现与绑定。** 初始化协商能力，取完 `tools/list` 所有游标页。持久标识采用「服务 ID、远端原名」二元组，交给模型的合法名称由宿主生成并检查碰撞。建立审核后的本地 effect、角色和 schema 绑定；遇到新增工具先待审核。若需外部文档，可按已协商能力另接 resources；prompts 也独立启用，二者均不自动获得项目读取能力。[MCP 工具协议][m-tools] · [游标分页][m-pages] · [Mastra 客户端][m-mastra]
3. **刷新与调用。** 服务声明 `tools.listChanged` 时处理 `notifications/tools/list_changed` 并重拉清单；未声明时使用配置变更、到期或手动刷新。新运行读取最新已发布绑定，旧运行保留原绑定；若服务撤权、必选工具消失或 schema 不兼容，执行前明确失败。可选工具只有在允许部分运行时才能降级，结果列出缺项。单个服务故障不影响其他已发布方法。[SDK 客户端文档][m-sdk] · [领域的现有降级合同][g-domains]
4. **写入与计费。** 优先接只读检索、分析工具。第三方解析结果进入草稿，正式写回沿用 Go 业务动作、资源版本和审批。产生费用时先报价、展示范围并确认，由现有执行链提交。超时后按操作 ID 查回执，再决定能否重试，避免重复写入或重复扣费。[织光工具治理][g-wrap] · [Pi 角色策略][g-pi]

### 3. 发布、回退与运行记录

私有方法先走现有安装接口。团队试点可先用受控挂载的领域目录，发布单元包含清单、方法与资源。需要跨副本、跨项目或自助发布时，再由 Go 保存不可变制品引用、发布范围、动作映射、MCP 配置版本和授权，Node 按版本取得同一份清单。数据库变更沿用仓库唯一的 `backend/db/schema.sql`。发布动作应支持预览依赖差异、启用、停止向新会话推荐、回退到已验证版本和紧急撤权。隐藏菜单与撤销现有运行授权应分别实现。[领域访问与撤销][g-domains] · [私有版本启停与模型准入][g-private]

每次调用至少能从运行记录回答：由哪个入口、手选还是自动命中、用了哪个包版本和摘要、委派给谁、绑定哪个服务和工具、有没有缺少依赖、读到了哪些项目证据、是否产生需确认的操作。运行记录保留来源与回执引用；凭据留在服务端。由此可区分「方法找错」「工具没绑定」「项目没有原文」三类失败。

## 本地兼容性验证

从固定 Git 提交取三个上游完整目录，按 Git blob 校验每个文件。用织光 Go 私有安装路径的真实包校验函数检查原始正文和附件；用 Node 的 `pinSkill → skillWorkspace → getAsset` 逐文件读回。下表的目录列专指将原包投影成**独立内置菜单项**。这些探针没有写入用户的私有安装记录。

| 原样输入                      | 文件总数／已比对附件 | 包字节数 | Go 包校验／Node 附件校验                | 直接出现在内置菜单 |
| ----------------------------- | -------------------- | -------: | --------------------------------------- | ------------------ |
| short-drama-review            | 9／8                 |   47,511 | 通过／8 项相同                          | 0 项               |
| character-location-prop-bible | 15／14               |    9,141 | 通过／14 项相同                         | 0 项               |
| novel-staging                 | 16／15               |  441,397 | 通过／15 项相同，含脚本和图片的原始字节 | 0 项               |

- **目录热加载。** 在空的临时领域根目录启动同一个 DomainRegistry，加入新 ID 的清单及上游审稿全包，目录由 0 变为 1。更新一个参考附件并提升版本后旧目录摘要被拒，新选择读到新内容，已固定的旧工作区仍读到原文。撤销新版本后目录归零，该版本再次授权失败。此试验使用单进程和本机目录。[目录实现][g-domains] · [包快照][g-loader]
- **多 MCP 绑定。** 使用项目实际安装的 `@mastra/mcp 2.11.0`，在本机给两个 HTTP 服务地址配置不同 server ID，让它们都公布 `canvas_get`。真实客户端列出了 `glowloom_canvas_get` 和 `film_canvas_get`，分别调用收到各自端点回执。现有 `domainTools` 只选中了前者；仅提供后者时返回依赖不可用。故实现外部接入至少包括服务注册与领域依赖格式两项。端点为协议测试桩。[生产客户端][g-client] · [匹配实现][g-domains]
- **运行回归。** 按仓库 CI 的角色与 schema 在一次性 PostgreSQL 实例运行 `domain-packages.test.ts` 和 `config-and-skills.test.ts`，15 项全部通过。数据库是真实 PostgreSQL，模型与 MCP 业务回执为测试桩。未执行第三方脚本、付费生成、真实供应商调用或浏览器产品验收。本次证据止于包兼容、动态目录和运行边界。[领域测试][g-tests] · [配置与 Skill 测试][g-configtests]

## 落地顺序与验收

| 顺序                      | 改哪里                                                                                                | 什么结果算完成                                                                                                                                           |
| ------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1　交付首个只读影视能力   | 基于现有证据审稿领域发布连戏包；由 Go 返回适用入口和动作，Node 解析并固定包，工作室读取当前集与版本。 | 在工作室自然语言和手选入口各运行一次，对跨两场同一道具返回同一正式对象和可打开的场次引用。缺引用、同名角色、切换项目分别验收；未授权项目不见该方法。     |
| 2　贯通三个入口的动态发布 | 前端由能力目录生成可用动作；服务端逐项替换具体包名分支；补发布、回退、撤权与多副本一致视图。          | 发布第二个使用已有角色和输出合同的方法，无需改 React、Go 工具列表或 Pi 分支。新会话可直接发现，旧会话按快照恢复；空白生成区看不到项目专属方法。          |
| 3　开放已批准的外部 MCP   | 扩展客户端配置和服务级绑定，接一个真实的只读影视资料服务；项目授予权限后才可使用。                    | 两个服务的同名工具各回到正确服务。演练分页、配置变更、通知及无通知刷新、断线、权限收回与 schema 漂移。任一外部服务故障时，内部 Go 工具与无关方法仍可用。 |
| 4　按业务需要增加写入能力 | 新业务动作先实现类型、权限、幂等和回执，再由清单引用。短剧草稿采用、画布写回、计费各走对应合同。      | 未确认的写入保持为草稿；版本冲突可重新预览；同一已确认操作重试只产生一个业务结果。模型画面一致性另开真实素材和供应商验收。                               |

首个对用户可见的交付物应是工作室中的一份可追溯连戏审稿。第二个方法能只通过发布注册进入同一助手，才可验收「新增影视 Skill 无需改业务代码」。外部 MCP 以实际服务的授权、发现、调用和撤销四项作为独立交付条件。

[g-root]: https://github.com/StephenQiu30/glowloom/tree/e3f11bee8838281ccd113e2b048bf0c4bb23a63f
[g-private]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/backend/internal/agent/adapter/postgres/skills.go
[g-domains]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/src/skills/domains.ts
[g-pi]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/src/pi/producer.ts
[g-client]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/src/business/mcp-client.ts
[g-evidence-pack]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/capabilities/project-evidence-review/domain.json
[g-evidence]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/src/business/project-evidence.ts
[g-loader]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/src/skills/loader.ts
[g-catalog]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/src/skills/catalog.ts
[g-config]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/src/config.ts
[g-docker]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/Dockerfile
[g-http]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/backend/internal/agent/adapter/http/skills.go
[g-bff]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/frontend/src/app/api/%5B...path%5D/route.ts
[g-runskills]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/src/skills/run-skills.ts
[g-session]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/src/sessions/service.ts
[g-store]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/src/sessions/store.ts
[g-ui]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/frontend/src/components/conversations/conversation-workspace.tsx
[g-canvas]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/frontend/src/components/canvas/assistant/canvas-conversation-panel.tsx
[g-studio]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/frontend/src/app/short-drama/script-panel.tsx
[g-tools]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/backend/internal/app/agent/tools.go
[g-wrap]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/src/business/canvas-bridge.ts
[g-tests]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/tests/domain-packages.test.ts
[g-configtests]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/agent/tests/config-and-skills.test.ts
[z-entry]: https://github.com/zenstory-ai/drama-skills/blob/028d8698c5ce18d66dba4d6e975fa82fb294869e/skills/short-drama/SKILL.md
[z-review]: https://github.com/zenstory-ai/drama-skills/blob/028d8698c5ce18d66dba4d6e975fa82fb294869e/skills/short-drama-review/SKILL.md
[z-adapter]: https://github.com/zenstory-ai/drama-skills/blob/028d8698c5ce18d66dba4d6e975fa82fb294869e/skills/short-drama-produce/references/adapter-contract.md
[z-license]: https://github.com/zenstory-ai/drama-skills/blob/028d8698c5ce18d66dba4d6e975fa82fb294869e/LICENSE
[d-bible]: https://github.com/0xhughs/director-skills/blob/35ca0a2b4cd55b0668aa9ea0f40273324b774bb4/skills/character-location-prop-bible/SKILL.md
[d-prop]: https://github.com/0xhughs/director-skills/blob/35ca0a2b4cd55b0668aa9ea0f40273324b774bb4/skills/character-location-prop-bible/templates/prop_profile.md
[d-license]: https://github.com/0xhughs/director-skills/blob/35ca0a2b4cd55b0668aa9ea0f40273324b774bb4/LICENSE
[s-stage]: https://github.com/eternityspring/shuohao-skills/blob/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-staging/SKILL.md
[s-pass]: https://github.com/eternityspring/shuohao-skills/blob/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-staging/references/staging-pass.md
[s-license]: https://github.com/eternityspring/shuohao-skills/blob/8af10e0ea1a550e4575666884f4deef780bf38ff/LICENSE
[sp-entry]: https://github.com/modelstudioai/skills/blob/5336ca26dccffe1e070d041d3f702a1477f0c598/skills/spark-video/SKILL.md
[sp-arch]: https://github.com/modelstudioai/skills/blob/5336ca26dccffe1e070d041d3f702a1477f0c598/skills/spark-video/docs/architecture.md
[sp-license]: https://github.com/modelstudioai/skills/blob/5336ca26dccffe1e070d041d3f702a1477f0c598/LICENSE
[b-review]: https://github.com/glanderness/BeefTV/blob/62191f0c1217f90283c0842684a3dcb896d756e5/plugins/beeftv-skills/skills/beeftv-media-review/SKILL.md
[b-pl-license]: https://github.com/glanderness/BeefTV/blob/62191f0c1217f90283c0842684a3dcb896d756e5/plugins/beeftv-skills/LICENSE
[b-license]: https://github.com/glanderness/BeefTV/blob/62191f0c1217f90283c0842684a3dcb896d756e5/LICENSE
[t-workflow]: https://github.com/HBAI-Ltd/Toonflow-app/blob/2112d7cd65374d11ce67f64790705618c261f597/packages/skills/workflow/SKILL.md
[t-team]: https://github.com/HBAI-Ltd/Toonflow-app/blob/2112d7cd65374d11ce67f64790705618c261f597/packages/teams/storyboardTeam/team.json
[t-license]: https://github.com/HBAI-Ltd/Toonflow-app/blob/2112d7cd65374d11ce67f64790705618c261f597/LICENSE
[b-doc]: https://docs.beeftv.cn/docs/plugins/skills
[b-plugin]: https://github.com/glanderness/BeefTV/blob/62191f0c1217f90283c0842684a3dcb896d756e5/plugins/beeftv-skills/plugin.json
[b-plugin-mcp]: https://github.com/glanderness/BeefTV/blob/62191f0c1217f90283c0842684a3dcb896d756e5/plugins/beeftv-skills/mcp.json
[t-skills]: https://github.com/HBAI-Ltd/Toonflow-app/blob/2112d7cd65374d11ce67f64790705618c261f597/apps/server/src/agent/skills/index.ts
[b-active]: https://github.com/glanderness/BeefTV/blob/62191f0c1217f90283c0842684a3dcb896d756e5/agent-host/active-skills.mjs
[t-op]: https://github.com/HBAI-Ltd/Toonflow-app/blob/2112d7cd65374d11ce67f64790705618c261f597/packages/tools/skillOperator/src/index.ts
[t-res]: https://github.com/HBAI-Ltd/Toonflow-app/blob/2112d7cd65374d11ce67f64790705618c261f597/apps/server/src/agent/runtime/resources.ts
[b-mcp]: https://github.com/glanderness/BeefTV/blob/62191f0c1217f90283c0842684a3dcb896d756e5/agent-host/mcp-servers.mjs
[b-gw]: https://github.com/glanderness/BeefTV/blob/62191f0c1217f90283c0842684a3dcb896d756e5/backend/cmd/beeftv/mcp_gateway.go
[t-mcp]: https://github.com/HBAI-Ltd/Toonflow-app/blob/2112d7cd65374d11ce67f64790705618c261f597/apps/server/src/utils/mcp/servers.ts
[t-tools]: https://github.com/HBAI-Ltd/Toonflow-app/blob/2112d7cd65374d11ce67f64790705618c261f597/apps/server/src/agent/tools/index.ts
[t-server]: https://github.com/HBAI-Ltd/Toonflow-app/blob/2112d7cd65374d11ce67f64790705618c261f597/packages/mcp/src/index.ts
[as-spec]: https://agentskills.io/specification
[m-tools]: https://modelcontextprotocol.io/specification/2025-11-25/server/tools
[m-pages]: https://modelcontextprotocol.io/specification/2025-11-25/server/utilities/pagination
[m-mastra]: https://github.com/mastra-ai/mastra/blob/main/docs/src/content/en/reference/tools/mcp-client.mdx
[m-sdk]: https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/clients/calling.md
[g-manifest]: https://github.com/StephenQiu30/glowloom/blob/e3f11bee8838281ccd113e2b048bf0c4bb23a63f/frontend/src/components/conversations/conversation-state.ts

## 标准包宿主与画布生成接入复核（2026-12-03）

| 已核对的实现      | 源码中的职责                                                                              | 织光采用的部分                                                                                                                                                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex             | 在指定根目录中有界遍历，识别 Skill 入口、包级元数据和插件根，目录本身不要求业务注册代码。 | 产品运行时从服务拥有的标准目录发现方法。显示名与说明可取自包的 `agents/openai.yaml`。[发现实现](https://github.com/openai/codex/blob/c32c14c4a745f1cfe5ff4b654ceb051f71eab5ec/codex-rs/ext/skills/src/loader/discovery.rs)                                                                                                   |
| OpenCode          | 方法名称、说明、正文、附属文件有各自的表示；正文及文件支持首次使用时读取。                | 目录只返回选择所需的元数据。运行时按版本提供正文，模型使用 `skill_read` 读取相对路径资源。[Skill 模型](https://github.com/anomalyco/opencode/blob/3bc182ce5491f0b7210999c1a59b2c0ffea2e4a4/packages/core/src/skill.ts)                                                                                                       |
| Vercel Skills CLI | 安装器识别仓库根、约定目录及插件声明，按真实路径去重，并检查候选文件是否位于来源根内。    | 收录阶段核对来源仓库、发布目录、提交与许可。线上读取已部署目录，包内路径不能通过符号链接越界。[安装发现实现](https://github.com/vercel-labs/skills/blob/5c1615eadbde088d8498ae3c36525d27746be006/src/skills/discovery.ts)                                                                                                    |
| BeefTV            | 插件声明技能目录和展示信息，活动技能有版本与资源快照；部分方法依赖桌面画布或媒体服务。    | 借鉴版本固定。实际读写、付费生成和项目权限继续由织光业务服务处理。[插件](https://github.com/glanderness/BeefTV/blob/995b62db1094e4475a8f87d010111de1f5854042/plugins/beeftv-skills/plugin.json) · [运行时](https://github.com/glanderness/BeefTV/blob/995b62db1094e4475a8f87d010111de1f5854042/agent-host/active-skills.mjs) |

### 收录范围与命名

产品目录为 `agent/resources/skills/<包名>/`，随 Agent 镜像交付。开发 Compose 只读挂载该目录。仓库根的开发者 Skill 有独立用途。一个只有标准 `name`、`description` 和正文的 `SKILL.md` 即可被发现；包内文件的路径与字节共同决定版本摘要。添加包时先放进同文件系统的隐藏临时目录，再整体重命名，下一次请求目录即可读取。镜像部署需要发布新镜像，或在容器的产品目录上挂载可更新的版本目录。

| 来源及固定版本                                                                                                        | 产品包和适用范围                                                                                   | 本地适配                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [ZenStory 发布目录](https://github.com/zenstory-ai/drama-skills/tree/028d8698c5ce18d66dba4d6e975fa82fb294869e/skills) | 全部 12 包，覆盖统筹、拆解、开发、写作、视觉设定、分镜、图片及视频提示词、审稿、素材投产与剪辑单。 | 保留方法、脚本和参考文件的包内相对路径及 MIT 许可。画面/视频提示词分别关联对应节点。投产和剪辑方法在助手内交付工作方案。        |
| [烁皓发布目录](https://github.com/eternityspring/shuohao-skills/tree/8af10e0ea1a550e4575666884f4deef780bf38ff/skills) | 全部 7 包，覆盖角色参考图、人物设定、场景道具设定、改编大纲、剧本、调度与动态分镜。                | 各包带 Apache-2.0 许可、NOTICE 和变更说明。角色参考图沿用锚点与派生视图的方法。图片和视频实际提交使用节点的项目模型与参考素材。 |

保留上游机器名可以维持互相引用及未来升级时的差异比对；显示名称和简短用途使用织光的中文词汇。每包 `SOURCE.md` 指向固定提交，`LICENSE`、上游提供的 `NOTICE` 与包同在。索引只用于发现候选，每个来源单独核验。[候选索引](https://github.com/UnderleveledBuilder/awesome-short-drama-skills/tree/41b7a17876cb89c28c96858103e1e1bfe07cbff3)

### 从方法包到生成任务

1. 生图或视频的方法在标准 frontmatter 的 `metadata.glowloom-output` 声明 `image` 或 `video`。界面读取项目目录返回的 `generation_kind`。新增同类型方法无需增加按钮、ID 数组或主 Agent 分支。
2. 画布助手的欢迎快捷按钮与输入框的 `/` 读取同一目录。点击、搜索或用方向键选择锁定该版本。节点生成器仅显示适用方法。节点的当前提示词和引用成为可编辑的对话输入。
3. 运行时固定选中方法的摘要与资源。将方法提供的脚本作为只读资料保存。包内 `allowed-tools` 声明不授予宿主 shell、厂商密钥或业务写入权限。需要调用 MCP 的方法继续通过领域包契约、项目鉴权和可用性检查。
4. 用户采用已完成的回复后，更新原节点的文本草稿，保留模型、参数和素材绑定。节点或输入已变化时要求重新核对。用户使用原有的节点生成入口确认模型和费用并提交；打开方法或采用回复均不启动媒体生成。

### 本地验收记录

| 检查           | 结果与边界                                                                                                                                                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 上游文件完整性 | 按固定提交逐文件对照，ZenStory 发布目录 152 个文件、烁皓发布目录 113 个文件全部入包。主动改写的上游文件限于 `SKILL.md` 与展示用的 `agents/openai.yaml`。另附宿主所需的许可、来源记录和可选封面。                                                                                |
| 运行中注册     | `TestStudioSkillHotRegistration` 启动 Go 项目 API、Node Agent 与隔离 PostgreSQL，通过同一进程发现新加入的图片与视频方法。测试模型先获得固定版本的正文，再实际调用 `skill_read` 读取两套方法各自的格式规范。该测试同时覆盖跨集审稿与第二个审稿方法的注册。                       |
| 画布选择与采用 | 浏览器从实际画布对话组件键入 `/`，按中文筛选，检查预览，然后用回车采用。图片节点提供 4 种方法，视频节点提供 3 种。两个生成器均以项目目录给出的摘要发起 Agent 请求，采用返回文字并通过原节点提交报价和任务确认。浏览器验收中的模型、媒体操作回执和画布保存适配器为本地测试替身。 |
| 回归覆盖       | Agent 的 20 个测试套件共 100 项通过，包含 PostgreSQL 与 Temporal。前端的会话、技能选择与节点采用及旧助手历史入口等 6 个相关测试套件共 72 项通过。本次验收覆盖服务与请求契约，供应商实际画面质量未测。                                                                           |
