# 短剧开源 Skill 套件接入调研

> 观察日期：2026-11-25，2026-11-30 补核公开包字节、声明式复用范围与 BeefTV 审片方法\
> 研究对象：`shuohao-skills`（7 个公开 Skill）、`drama-skills`（12 个公开 Skill）与作为行为参照的 BeefTV 官方 Skill\
> 关联文档：[需求34](../requirement/34-AI短剧制作多Agent编排需求.md) · [设计48（原32）](../design/48-Agent服务Pi架构与技术选型设计.md) · [设计49](../design/49-AI短剧制作三层Agent与六阶段Workflow设计.md)\
> 适用边界：本文记录开源 Skill 套件能力拆解与接入评估，采用与验收以对应需求、设计与 PRD 为准。

核验日期 2026-11-25。研究对象为 `shuohao-skills` 的 7 个公开 Skill 和 `drama-skills` 的 12 个公开 Skill。结论用于评估完整导入、动态加载、业务接线和可编辑工作流，采用与验收以对应需求、设计和 PRD 为准。

## 质量优先的首批复用建议（2026-11-30）

首版允许第三方自助发布声明式 Skill，平台提供系统预设与已注册工具。建议把上游原件、供运行的声明式内容和宿主工具绑定分别记录。对外发布物只接受指令、静态参考和示例；作者列出的工具名表达能力需求，运行时按项目权限取交集。起草完成后由创作者编辑，媒体生成沿正式报价和确认链执行。原件中的校验脚本适合工程团队研究规则，上传的市场包不承接脚本执行。[Agent Skills 格式](https://agentskills.io/specification) · [DSH 对来源、作用域和按需加载的处理](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/docs/subsystems/skills.zh.md)

**库存核对。** Glowloom 基线 `58cbb6cf5` 有 27 份 `SKILL.md`。按相对路径和 Git blob SHA 对照上游递归文件树，Shuohao 固定提交 `8af10e0` 的 113 个文件和 Zenstory 固定提交 `82a1ce5` 的 150 个文件全部匹配，合计 19 包、263 个文件。Zenstory 更新到本轮读取的 `9d5406f` 后，这 12 个包的文件仍全部匹配。三份适合优先启用的 Zenstory 包分别含 6、12、9 个文件，均为 Markdown 或 YAML。包能读、提示词方法有用和用户任务能交付，需要分别验证。[本地来源清单](https://github.com/StephenQiu30/glowloom/blob/58cbb6cf500ec58ea9d7bb441d01c907ca3206ba/agent/skills/SOURCES.md) · [Zenstory 核对版本](https://github.com/zenstory-ai/drama-skills/tree/9d5406fe11249a76aa4039c819e1b9f8d6ee245c/skills)

| 使用顺序                 | 复用的方法                                                                                                                                                                                                                                                                                                                                                                                               | Glowloom 的交付和审查条件                                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 优先，独立图片或局部改图 | [Zenstory 图片变体与局部修改](https://github.com/zenstory-ai/drama-skills/blob/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-image-prompts/references/variants-and-edits.md)区分保留特征与请求改动                                                                                                                                                                                         | 只有一张参考图也能产出可改提示词。参考卡解释哪张图控制外观、构图或质感。起草阶段媒体提交数为零。                                                        |
| 优先，独立视频           | [Zenstory 单镜、首帧与运动](https://github.com/zenstory-ai/drama-skills/blob/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-video-prompts/references/video-prompt-guide.md)按开始状态、可见动作和结束状态组织提示                                                                                                                                                                           | 写回运镜、时长、声音和素材用途。缺必需首帧时显示待补位置，保留用户选定的生成方式。                                                                      |
| 优先，只读审片           | [Zenstory 连戏量表](https://github.com/zenstory-ai/drama-skills/blob/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-review/references/rubric-visual-motion.md)定位问题镜和修改范围，参考 [BeefTV 媒体审查](https://github.com/glanderness/BeefTV/blob/f46f5c44d4e47b6b0eec67d4bc1c869976b4d736/plugins/beeftv-skills/skills/beeftv-media-review/SKILL.md)中用证据类型和时间码定位镜头的做法 | Glowloom 团队独立编写对应的审片指令和例题。静帧能评构图与服装，连续运动要看视频，声音要听音轨。标注未核验项。修复建议回到原镜头，付费重做需取得新确认。 |
| 优先于自写，剧本解析     | [Shuohao 大纲拆解](https://github.com/eternityspring/shuohao-skills/blob/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-outline/SKILL.md)将改编判断与原文证据关联                                                                                                                                                                                                                                 | 编剧交付可编辑的角色、场景、事件及原文定位。先对齐项目真实读取工具，场次和角色引用在保存前校验。                                                        |
| 按需，群戏和分镜         | [Shuohao 站位](https://github.com/eternityspring/shuohao-skills/blob/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-staging/references/staging-pass.md)与[分镜节拍](https://github.com/eternityspring/shuohao-skills/blob/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-storyboard/references/storyboard-pass.md)                                                                         | 提取人物、地标、朝向和节拍覆盖。把上游本地 JSON/交互 HTML 换成可编辑的项目成果，时长参数来自选中模型和用户约束。                                        |
| 仅参考宿主合同，生成执行 | [Zenstory 生成适配协议](https://github.com/zenstory-ai/drama-skills/blob/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-produce/references/adapter-contract.md)记录输入、参数及结果                                                                                                                                                                                                         | 借鉴输入变化使批准失效、相同已成功项可复用的语义。本地 Python 调度、密钥、媒体提交和付款分别归原宿主或 Glowloom 业务服务。                              |

BeefTV 官方包仅用于观察产品行为。已纳入仓库的 Shuohao 和 Zenstory 均从各自上游取得，随包保留来源登记与声明。[Shuohao 许可](https://github.com/eternityspring/shuohao-skills/blob/8af10e0ea1a550e4575666884f4deef780bf38ff/LICENSE) · [Zenstory 许可](https://github.com/zenstory-ai/drama-skills/blob/82a1ce5750138ada79be6904d1ec72d6a285105d/LICENSE)

## 来源与结论

| 来源                                                                                                                                                                      | 固定版本与许可                                    | 观察到的制作能力                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [shuohao-skills](https://github.com/eternityspring/shuohao-skills/tree/8af10e0ea1a550e4575666884f4deef780bf38ff)                                                          | `8af10e0`，Apache-2.0，随包保留 LICENSE 与 NOTICE | 小说大纲、角色与参考图、美术、剧本、开场站位、分镜及制作包。六个制作阶段及独立的角色参考图技能。             |
| [drama-skills](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d)                                                                 | `82a1ce5`，MIT，随包保留版权与许可证              | 原著分析、分集开发、剧本、视觉设定、分镜、图像与视频提示词、投产、剪辑、反推及审查。                         |
| [BeefTV 小说改编包的来源声明](https://beeftv.app/api/beeftv/skillhub/v1/skills/novel-to-manju-agent/releases/novel-to-manju-agent-1.1.0/file?path=THIRD_PARTY_NOTICES.md) | 固定发布版 `1.1.0`                                | 借鉴两套上游的阶段交接、站位和质量门，声明保留第三方许可。可据此定位上游，接入对象为两个独立套件的发布目录。 |

两套均可用 Agent Skills 标准加载。在 Pi 服务里，由织光宿主装配声明式正文和静态附件，按角色与项目授权映射具体工具，并将本地文件交接映射为可追踪的项目实体。建议每套发布一份可编辑模板，并允许跨套件组装同一份画布工作流。项目参数由模板、节点能力和项目设置决定。[Agent Skills 规范](https://agentskills.io/specification) · [Pi 工具接口](https://github.com/earendil-works/pi/blob/2786a5989ecfff70acacf8151bc232c73cd1b276/packages/agent/src/types.ts#L478-L512)

## Shuohao 的 7 个 Skill

| Skill                                                                                                                                      | 上游交付物                                                         | 平台接入边界                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------ |
| [novel-outline](https://github.com/eternityspring/shuohao-skills/tree/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-outline)       | 改编说明、角色、情节点、分集梗概、资产及叙事道具，含 14 个质量门槛 | 保存大纲修订与原文锚点                           |
| [novel-characters](https://github.com/eternityspring/shuohao-skills/tree/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-characters) | 角色档案、造型和声音提示、角色表                                   | 写入主体、状态变体与声音设定                     |
| [character-refs](https://github.com/eternityspring/shuohao-skills/tree/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/character-refs)     | 人物正面全身锚点及其派生视图，独立重做和过期追踪                   | 跟踪采用素材和血缘，替换锚点时标记下游复核       |
| [novel-art](https://github.com/eternityspring/shuohao-skills/tree/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-art)               | 场景、道具、质感与比例参考、不同状态及底板，含 10 个质量门槛       | 写入项目资产和状态修订                           |
| [novel-script](https://github.com/eternityspring/shuohao-skills/tree/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-script)         | 分集、场次、动作、对白、时长和台词册，含 10 个质量门槛             | 按稳定场次和对白 ID 保存，台词可交接配音         |
| [novel-staging](https://github.com/eternityspring/shuohao-skills/tree/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-staging)       | 可拖动的俯视站位图、开场走位句及 8 个质量门槛                      | 保存可编辑站位及确认版本，场景图缺失时标记推断   |
| [novel-storyboard](https://github.com/eternityspring/shuohao-skills/tree/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-storyboard) | 分段、切镜、关键帧、声音、制作批次及 18 个质量门槛                 | 分镜消费确认后的站位版本，生成分段和镜头独立标识 |

Shuohao 以 JSON 交接结构化成果。剧本、角色和美术允许迭代。上游目前由助手把走位句带入每场的首段分镜，平台应为已确认站位与分镜首段建立显式依赖。角色参考图以正式锚点及素材版本派生，过期提示可定位到具体节点。[上游流程与站位交接](https://github.com/eternityspring/shuohao-skills/tree/8af10e0ea1a550e4575666884f4deef780bf38ff#scene-staging-inputs-outputs-and-handoff)

## Drama 的 12 个 Skill

| Skill                                                                                                                                                   | 上游交付物                                           | 平台接入边界                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------- |
| [short-drama](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama)                             | 项目初始化、视觉定调、阶段导航、本地创作台、项目检查 | 接入原生项目工作区和阶段视图                 |
| [short-drama-novel-analyze](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-novel-analyze) | 原著索引、改编判断与候选剧集                         | 索引和原文定位绑定源修订                     |
| [short-drama-develop](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-develop)             | 冲突、节奏和分集策略，支持已有剧本导入               | 大纲与剧集关联，采用后进入正式项目           |
| [short-drama-write](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-write)                 | 场景、动作、对白与时长估算                           | 保存剧本修订和可重复时长校验                 |
| [short-drama-assets](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-assets)               | 视觉设定、连戏锁和状态变体                           | 保存跨镜约束及采用的素材版本                 |
| [short-drama-image-prompts](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-image-prompts) | 人物、场景和道具的参考图提示词                       | 绑定提示词、参考端口与模型参数               |
| [short-drama-storyboard](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-storyboard)       | 景别、戏剧目的、空间连续性、首帧及出场设定           | 写入可编辑的镜头与首帧引用                   |
| [short-drama-video-prompts](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-video-prompts) | 单镜及多镜合生、动作、机位、声音和首尾帧提示词       | 挂图计划与已就绪素材各有状态，批次追溯到镜头 |
| [short-drama-produce](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-produce)             | 图片、视频、配音、配乐预览及确认后的批次执行和续跑   | 复用业务报价和确认，绑定原任务及回执         |
| [short-drama-edit](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-edit)                   | 入出点、剪辑单、逐字字幕、音量和渲染                 | 编辑时间线，调用已有媒体校验与导出           |
| [short-drama-breakdown](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-breakdown)         | 对标节奏测量及从参考片反推制作文档                   | 绑定时间码、可见证据及推断，采用后写正式项目 |
| [short-drama-review](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/skills/short-drama-review)               | 原著、剧本、资产、分镜、提示词和媒体审查             | 审查发现关联镜头、证据与被审版本             |

Drama 的自动化工具以五类中文 Markdown 制作文件和剪辑单作为交接协议，使用 Python 3.9+。编辑与对标测量依赖 FFmpeg/ffprobe，高阶文字层可选 Remotion。文本方法、校验规则和制作能力均需覆盖，编辑器内的项目数据按工具合同导出所需文件。运行中的审校、排产和渲染结果都回到相应节点。[上游流程与依赖](https://github.com/zenstory-ai/drama-skills/tree/82a1ce5750138ada79be6904d1ec72d6a285105d/docs/open-source-short-drama-pipeline.md)

## 接入取舍

- **包与动态加载。** 标准目录采用 `<skill-name>/SKILL.md`，保留递归附件、原始字节和许可。安装时记录来源、提交和每个文件的摘要。每次运行解析项目可见的发布版本，旧运行固定正文、附件与工具版本。当前 [Go 包模型](https://github.com/StephenQiu30/glowloom/blob/4b697599a30a4e3b3c11f57b8dd0ed73035503ff/backend/internal/skill/domain/skill.go) 用字符串表示资源，[会话层](https://github.com/StephenQiu30/glowloom/blob/4b697599a30a4e3b3c11f57b8dd0ed73035503ff/agent/src/sessions/service.ts) 按名称读取启动时加载的目录，[Go 准入](https://github.com/StephenQiu30/glowloom/blob/4b697599a30a4e3b3c11f57b8dd0ed73035503ff/backend/internal/agent/adapter/http/public.go) 使用 ID、版本和哈希。支持二进制和运行级版本挂载是完整接入的前置。
- **工具。** 已有上游脚本作为研究资料保存。平台自行实现确定性校验，登记为受权业务工具，从项目修订读取输入，返回带来源的结果。生成、确认、任务查询和导出继续由业务工具负责。上游 Read、Write、Bash 权限声明描述其宿主要求，平台按项目与节点授权实际工具。[Agent 运行边界](https://github.com/StephenQiu30/glowloom/blob/4b697599a30a4e3b3c11f57b8dd0ed73035503ff/agent/AGENTS.md)
- **工作流。** Agent 和手工编辑器共享建图命令。模板按可编辑节点、端口、依赖、技能版本和人工等待点表达，用户可将 Shuohao 的站位和分镜接入 Drama 的提示词、排产及审查。每次执行固定已发布的工作流与实际输入版本。

## 可复查证据与接受边界

- 迁移前使用项目安装的 Mastra 1.86.0，在隔离目录对两个固定提交运行 `validateSkillContent` 与 `Workspace.skills.list/get`。19 个 Skill 通过，合计收集 263 个包文件，验证读取 140 个参考文件、30 个脚本、38 个素材或模板条目。Shuohao 的 7 个包均含二进制素材，共 9 个。
- 从 `short-drama-review` 的同一份参考文件构造两个修订，通过 `CompositeVersionedSkillSource` 按摘要读取。修改并移除源目录后，两个工作空间仍可读取各自的附件。验证使用内存内容存储。
- Shuohao 运行 `skills/*/scripts/selftest.mjs`，共 7 组、1,559 项断言通过。Drama 使用 `python3 -B -m unittest` 运行 9 组上游测试，共 321 项通过，覆盖文档、样例、剧本时长、生产确认、模拟供应商及剪辑字幕。结果支持上游能力与加载可行性，Glowloom 服务链、跨进程恢复及真实供应商另行验收。

Pi 迁移需在同一固定包集上复核装配摘要、附件读取、授权工具交集及原运行的快照恢复。上述 Mastra 和上游自测保留为基线。正式方案与接受条件见[设计48](../design/48-Agent服务Pi架构与技术选型设计.md)、[设计49](../design/49-AI短剧制作三层Agent与六阶段Workflow设计.md)及其对应 PRD。
