# GitHub 高星短剧 Skill 与盲评对照调研

**观察日期**　2026-12-03，北京时间。面向织光的生成区、无限画布和短剧工作室。本篇补充[影视 Skill 与 MCP 动态注册接入调研](16-影视Skill与MCP动态注册接入调研.md)的候选覆盖、选型依据和真实包装兼容性。Star 取自当天 GitHub 仓库 API，源码链接指向本次观察的提交。每个仓库只有一个 Star 数，多包、语言副本和平台内置方法共享该数值。[GitHub 仓库元数据](https://docs.github.com/en/rest/repos/repos#get-a-repository)

## 先选哪几个

| 织光任务                       | 首选试用                                                             | 为什么，以及怎样交付                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 工作室从一段剧本建立人物小传   | 山音的剧集模式，与 jtydhr88 的人物小传做同题对照                     | 两者在上游第一轮的剧本和人物大纲均胜过对照。山音的发行包已完整通过本地装载；jtydhr88 的术语表需要显式带入。均先交带原文依据的草案，由用户采用。  |
| 审查某集末场及下一集开场       | 艾玛的 `em-episode-hooks`，配合已有 ZenStory 审查                    | 艾玛子包正文和两份附件均可读，任务和依赖清楚。旧验收集中在跨场连戏，这次补入跨集悬念是否兑现。上游对部分作品的钩子判断分歧大，这个专项应独立验。 |
| 无限画布把一场戏拆为分格镜头   | LearnPrompt 的 `seedance-storyboard-grid-to-video`，对照烁皓站位结果 | 前者分两步交编号分格和运动提示，后者约束人物位置。将草稿绑定选中场次、镜头、人物及道具版本，创作者可单独采用。                                   |
| 生成区由文字和参考素材起提示词 | dexhunter 的引用语法，与 LearnPrompt 案例对照                        | 只绑定本次已选择的图片、音频或视频，先交提示词与素材槽位。供应商支持的时长、引用数量和价格按实际模型读取。                                       |

这些是下一轮产品评估的候选。可执行的选择依据、失败样本和许可证就近列在下文。

## 原帖、历史版本与今天的规模

GitHubDaily 于北京时间 2026-10-24 12:00 发帖，推荐 **UnderleveledBuilder/awesome-short-drama-skills**。已通过 Firecrawl 读取给定状态 ID 的完整正文，并取发帖时间以前的 GitHub 提交复核。历史版确实收录 **83 个 Skill 项目与 16 个平台**。帖子强调的是带无 Skill 对照组的编剧测评，并未列出 83 个验证成功的可安装包。[X 原帖](https://x.com/GitHub_Daily/status/2113842948945412240) · [发帖时的 README][oct]

本次固定的清单提交为 `41b7a178`，上游标注元数据更新到 11 月 30 日。其数据是 **121 个 Skill 项目＋16 个平台**。我们读取全部 137 条记录，对 135 个可访问仓库取得 GitHub 当日 Star、许可标记和默认分支提交，对 119 个可访问的非平台条目再读取完整文件树。两个原链接返回 HTTP 404，附录保留原名。119 项中有 116 项在 Git 文件树里有精确命名的 `SKILL.md`，另有一个打包发行的 .skill 和两个提示词项目。目录里同时混有标准包、插件、提示词和辅助写作方法。[当前清单][now] · [结构化条目][entries] · [收录口径][criteria]

| 清单原分类 | 全流程 | 分镜、视觉与提示词 | 编剧改编审稿 | IP 与故事来源 | 编剧基本功 | 文风辅助 | 完整平台 |
| ---------- | -----: | -----------------: | -----------: | ------------: | ---------: | -------: | -------: |
| 项目数     |     36 |                 58 |           12 |             6 |          6 |        3 |       16 |

可访问的 119 个非平台条目中，**13 个达到 1,000 星，10 个为 500–999 星，27 个为 100–499 星，69 个低于 100 星**。本次完整覆盖前 13 个，并把低星但有盲评证据的项目纳入比较。另外用短剧、影视制作、分镜、Seedance、cinematic、video generation 等中英文关键词按星数检索 GitHub，再追查外部高星项目、盲评提及的网文项目和相邻的官方工具。外部名单是定向补充。所有数字都针对仓库；本文所说「读源码」「可装载」「生成质量」「可商用」各有独立证据。[清单提供的历史元数据][upmeta] · [GitHub 检索规则](https://docs.github.com/en/search-github/searching-on-github/searching-for-repositories)

## 三轮盲评实际证明了什么

| 轮次             | 上游实际测试                                                                                                                                            | 可以用来选什么                                                                                                                                           | 需要保留的限制                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 10-18 开放题编剧 | 10 个 Skill 加无 Skill 基线，各写 3 次，共 33 次。目标是 60 集竖屏短剧，提交人物、分集大纲与前 3 集剧本。同次序号对照，交换展示顺序，再由两位 AI 评审。 | ZenStory、山音、jtydhr88、艾玛四组的**剧本和人物大纲**均获两位评审三次全胜。Hao0321 的**人物大纲**也三次全胜，剧本意见分化。这是原帖「5 个」应有的精度。 | 写作用一个模型，两位评审对集尾钩子强弱意见相反。全流程包胜出的编剧结果不能外推到分镜、素材一致性和视频质量。[题目][q1] · [逐项结果][eval1] |
| 10-20 选题       | 11 个方法加基线，各做 3 次。让同一故事概念能写成网文也能拍短剧。                                                                                        | 两位评审的前三组相同，顺序不同，分别是 Chinese-WebNovel-Skill、webnovel-writer、Hao0321。可在立项阶段与无 Skill 对照。                                   | 两位对 198 个对比中的 63 个结论不同。基线排第 9；依赖联网扫榜的两个方法在沙箱中缺少榜单。[题目][q2] · [逐项结果][eval2]                    |
| 10-31 全剧骨架   | 在发帖之后新增。20 个方法加基线，同一张选题卡各做 3 次，共 63 份 60 集骨架。                                                                            | 两位均排前五且都在基线之前的是红果编剧、艾玛、Chinese-WebNovel-Skill、short-drama-factory。适合做骨架、人设信息披露与卡点对照。                          | 两位对 630 对结果仅有 332 对一致。尚无真实观众、供应商成片或织光上下文的验证。[题目][q3] · [逐项结果][eval3]                               |

**独立复算。** 从固定提交读取三轮的盲标映射及两位评审的六份逐票 JSONL。用匿名作品编号归并正反展示顺序，同一胜者获两票才记胜，否则计平。第一轮两评审在 60 个最终判定中有 39 个一致，解盲后重现剧本 4 组、人物与大纲 5 组三次全胜；第二轮重现 135/198 一致，第三轮重现 332/630 一致。这是对既有投票的复算，未重新生成作品。[首轮原始判票与盲标](https://github.com/UnderleveledBuilder/awesome-short-drama-skills/tree/41b7a17876cb89c28c96858103e1e1bfe07cbff3/evals/runs/001-open-brief) · [选题原始数据](https://github.com/UnderleveledBuilder/awesome-short-drama-skills/tree/41b7a17876cb89c28c96858103e1e1bfe07cbff3/evals/runs/002-topic) · [骨架原始数据](https://github.com/UnderleveledBuilder/awesome-short-drama-skills/tree/41b7a17876cb89c28c96858103e1e1bfe07cbff3/evals/runs/003-skeleton)

一个有 **19 星**的编剧集合和一个有 **3 星**的长线骨架方法都进入了相应推荐。这使「高星用于发现、同题结果用于筛选、产品验收用于发布」成为可执行的选型步骤。[上游评测目录][evalguide]

## 高星与专项候选逐项比较

以下每行的链接指向本次所读的 Skill 入口或作者发行包。表中 SPDX 是 GitHub 对仓库根的识别结果；子包、媒体、外部参考和单独运行时应复核各自声明。「未识别」时保留研究用途，正式复制和分发前补核准。对完整应用和商业 CLI，安装说明本身没有赋予使用第三方服务或媒体的权利。

### 收录清单中达到一千星的全部 13 个

| 仓库与已读入口                                                                                                                                                                                                                 | Star   | 根许可标记 | 对织光的用途与适配判断                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ---------- | ------------------------------------------------------------------------------------------------------------- |
| [blader/humanizer](https://github.com/blader/humanizer/blob/a32f24407364c74c812b43c15926d638bee1e072/SKILL.md)                                                                                                                 | 76,285 | MIT        | 通用文风校订；可作末轮对白润色对照，人物口头禅、人名与事实须锁定。                                            |
| [eternityspring/shuohao-skills](https://github.com/eternityspring/shuohao-skills/blob/8af10e0ea1a550e4575666884f4deef780bf38ff/skills/novel-staging/SKILL.md)                                                                  | 7,442  | Apache-2.0 | 小说→大纲→人物与美术→剧本、站位和分镜。站位需要已有剧本与美术数据；先映射集场和资产 ID。                      |
| [zenstory-ai/drama-skills](https://github.com/zenstory-ai/drama-skills/blob/028d8698c5ce18d66dba4d6e975fa82fb294869e/skills/short-drama-review/SKILL.md)                                                                       | 5,332  | MIT        | 工作室首轮审稿基准。按审稿对象取量表，让专家先读本集已有证据再提返修意见。                                    |
| [KKKKhazix/human-writing](https://github.com/KKKKhazix/human-writing/blob/288297b6c2d9b6df23e0ceb64888443f15cfbcc3/human-writing/SKILL.md)                                                                                     | 4,840  | MIT        | 中文口语与改稿覆盖面广。给原始对白和角色语气，返回可比较的改写；修改不得覆盖原稿。                            |
| [dexhunter/seedance2-skill](https://github.com/dexhunter/seedance2-skill/blob/516284d5bab58361bfdfed3cc96cee3e837d4c44/SKILL.md)                                                                                               | 4,627  | MIT        | 用引用素材和镜头语言编织视频提示。把 @素材 位号映射到本次授权资产，输出参数草稿；示例与实际模型能力分别核对。 |
| [Nanako0129/sepia](https://github.com/Nanako0129/sepia/blob/2768ddc16dddc3ace1ea2f98b1682f6a464a9906/skills/sepia-review/SKILL.md)                                                                                             | 4,009  | MIT        | 写作和诊断分开。sepia-review 是明确要求与 sepia 主包同装的薄入口，单独发布会缺正文。                          |
| [lixiaoxiao9888-create/manju-laoli-skill](https://github.com/lixiaoxiao9888-create/manju-laoli-skill/blob/5b7befe9d5ecde9ee4e624adf4456d4fe89aca2f/sd-qc-engine/SKILL.md)                                                      | 3,565  | MIT        | 总导演和分镜、资产、质检等子包分工。sd-qc-engine 依赖总控参考及校验脚本；将规则与必要资料随版本发布。         |
| [liangdabiao/Seedance2-Storyboard-Generator](https://github.com/liangdabiao/Seedance2-Storyboard-Generator/blob/d8eb796c18ca9d2a6e5880b0b8c0167da4ab6353/.claude/skills/seedance-storyboard-generator/SKILL.md)                | 2,993  | 未识别     | 隐藏目录中有独立分镜包。可研究从故事到镜头提示的结构；本次未找到许可文件，先做方法对照。                      |
| [LearnPrompt/awesome-seedance](https://github.com/LearnPrompt/awesome-seedance/blob/4d8e41d8046340597f45b1593c56424045a21a2d/agents/skills/seedance-storyboard-grid-to-video/SKILL.md)                                         | 2,733  | MIT        | 有可独立读取的分镜网格子包和案例。先交带编号分格草稿，再交逐镜运动提示，格号绑定镜头 ID。                     |
| [jtydhr88/screenwriting-skills](https://github.com/jtydhr88/screenwriting-skills/blob/81110874ee98d4415f86efb8310e06b0e778e2d9/plugins/screenwriting/skills/sw-character-bio/SKILL.md)                                         | 2,241  | MIT        | 插件把人物小传、冲突、对白、场面分别拆包；人物小传引用兄弟包术语。优先试人物小传，单列共享资料依赖。          |
| [0xsline/short-drama](https://github.com/0xsline/short-drama/blob/8979a428c31a865421d661bdb606e24314b683a0/SKILL.md)                                                                                                           | 1,714  | MIT        | 覆盖立项、分集、审查与海外适配。根文件缺 frontmatter；按 MIT 保留通知，供作者适配成合法包后再登记。           |
| [Shanyin-ai/shanyin-screenwriting-master](https://github.com/Shanyin-ai/shanyin-screenwriting-master/blob/ca20ce245ae028e64418393d6cf4688b7dbe3d89/screenwriting-master%EF%BC%88Claude%26GPT%E9%80%9A%E7%94%A8%EF%BC%89.skill) | 1,567  | MIT        | 同一入口按短片、长片、剧集选择参考。发行文件为 ZIP 格式 .skill；只取有用格式与核心方法，保留完整归属。        |
| [zhanghao123vip/ai-manju-skills](https://github.com/zhanghao123vip/ai-manju-skills/blob/77fb32a53a00ca7f455cba6a74ec1b05e1a63fb4/skills/chongsheng-manju/SKILL.md)                                                             | 1,094  | MIT        | 用题材包贯通企划、季资产库、分集与导演手册。作为题材模板试用，公开前检查模板会不会擅自改写角色和设定。        |

### 星数较低但有明确任务或盲评证据的候选

| 仓库与已读入口                                                                                                                                                                 | Star | 根许可标记 | 对织光的用途与适配判断                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | ---------- | ------------------------------------------------------------------------------------------- |
| [OSideMedia/higgsfield-ai-prompt-skill](https://github.com/OSideMedia/higgsfield-ai-prompt-skill/blob/e90ed07753b879bb6be157a7cb12e3043a2cbe6f/SKILL.md)                       | 965  | MIT        | 读取参考后按模型整理视觉提示；大包拆成和模型无关的镜头描述及可替换的供应商适配。            |
| [liyue-aigc/seedance-2-5-video-director](https://github.com/liyue-aigc/seedance-2-5-video-director/blob/ad0e68ba6ce24fb9ae9c67c9276061cef37663f1/SKILL.md)                     | 884  | MIT        | 作为特定模型版本的导演提示对照，平台可用模型及参数以织光目录为准。                          |
| [smixs/visual-skills](https://github.com/smixs/visual-skills/blob/61a60d317f0fa0c3dc98902e58a7cb178838ae3f/image/SKILL.md)                                                     | 810  | CC-BY-4.0  | 视觉风格与提示资料作分镜参考，CC BY 4.0 的署名随发布版本保留。                              |
| [lixiaoxiao9888-create/short-drama-factory](https://github.com/lixiaoxiao9888-create/short-drama-factory/blob/f679435ded588ae4739a05125fb7d36f86ed8bc9/SKILL.md)               | 739  | MIT        | 全剧骨架对照候选，适合拆回合与付费卡点。必须把观众已知事实和人物已知事实分开记录。          |
| [Hao0321/ai-short-drama](https://github.com/Hao0321/ai-short-drama/blob/a1a00d3949fedd74edb6830a79d189a2c76920db/SKILL.md)                                                     | 86   | MIT        | 人物大纲和选题有上游对照优势，剧本判定分歧较大。用在立项候选，保留原著依据。                |
| [adoria111/emma-screenwriting-skills](https://github.com/adoria111/emma-screenwriting-skills/blob/7b2dc8c5c7f0976c5a7241eb57403d806144e2a0/skills/em-episode-hooks/SKILL.md)   | 19   | MIT        | 优先试 em-episode-hooks。输入本集末场与下集开场，输出钩子、承接、兑现位置和缺口，便于人审。 |
| [zhu5859243-free/hongguo-shortdrama-screenwriting](https://github.com/zhu5859243-free/hongguo-shortdrama-screenwriting/blob/d9c235a6bc0be67d7563018cf3db49bcf58e72ab/SKILL.md) | 3    | MIT        | 用全季骨架划分回合、证据与反扑。适合做长线结构候选，检查过早揭底、证据突降。                |

### 清单之外的影视、上游选题及执行工具

| 仓库与已读入口                                                                                                                                                                 | Star   | 根许可标记 | 对织光的用途与适配判断                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ---------- | ------------------------------------------------------------------------------------------------------------- |
| [Vincentwei1021/video-shotcraft](https://github.com/Vincentwei1021/video-shotcraft/blob/4f1fa2d735fae349f40500d9b77d4d478cc56609/SKILL.md)                                     | 24,280 | Apache-2.0 | 从网页或前端项目产生产品视频，依赖页面采集和 Remotion。可作画布镜头表达参考，整仓约 55 MB，题材偏产品演示。   |
| [lingfengQAQ/webnovel-writer](https://github.com/lingfengQAQ/webnovel-writer/blob/04e485d0d4d34524b83e219be5d0482557c53334/webnovel-writer/skills/webnovel-plan/SKILL.md)      | 8,126  | GPL-3.0    | 卷纲、时间线和章纲对题材策划有价值。webnovel-plan 引用包外模板并期望读写与 Bash；沿项目授权重新设计输入输出。 |
| [NarratorAI-Studio/narrator-ai-cli-skill](https://github.com/NarratorAI-Studio/narrator-ai-cli-skill/blob/4b17c6f2175bd532c92db778a847f8fb6bdd3177/SKILL.md)                   | 3,381  | MIT        | 影视解说，依赖供应商 CLI、账户凭据、素材与异步任务。可研究参数与回执，真实执行需独立受权适配器。              |
| [songguoxs/seedance-prompt-skill](https://github.com/songguoxs/seedance-prompt-skill/blob/57d1e2f273747c238dd892698a05137ab2f10d4a/.claude/skills/seedance/SKILL.md)           | 3,047  | 未识别     | 藏于 .claude 的中文提示工作法，规定 @引用与镜头组织。未查到许可文件，适合对照生成参数表。                     |
| [andyhuo520/digital-human-koubo](https://github.com/andyhuo520/digital-human-koubo/blob/f661a6c047bb74ea306ef58aeb1d461a52c01871/skills/digital-human-koubo/SKILL.md)          | 2,302  | MIT        | 数字人口播、配音和样式模板，与剧情编审不同。适合将来有授权人物和音色的口播需求，单独评估素材许可与供应商。    |
| [dacnay816y62-hub/cinema-dna-21x9x3](https://github.com/dacnay816y62-hub/cinema-dna-21x9x3/blob/abe01c53c22ad4fbe85458e88ecd476890f90461/SKILL.md)                             | 1,616  | 未识别     | 根据剧本或参考图推导宽银幕分格、空间与运动。优先研究如何区分观察与推断，目录含大资源且许可未识别。            |
| [eternityspring/reelbench-skills](https://github.com/eternityspring/reelbench-skills/blob/8d8444894524c9beedbf8815dab517afb3ce3cbe/skills/video-shots/SKILL.md)                | 1,270  | Apache-2.0 | video-shots 从已生成媒体提取镜头表。可作拉片复核，供镜头分析使用；有一张示例图片超过私有导入限额。            |
| [Moh4696/cinematic-skill](https://github.com/Moh4696/cinematic-skill/blob/bf435561c6203f90f971300efe952b68b5ec3417/skills/cinematic-film/SKILL.md)                             | 1,266  | MIT        | 用程序化镜头与旁白生成电影短片，仓库含代码、运行环境和安装步骤。可参考连续机位描述；完整执行不在首轮。        |
| [Tomsawyerhu/Chinese-WebNovel-Skill](https://github.com/Tomsawyerhu/Chinese-WebNovel-Skill/blob/96709f477f4b59be856ebb10bec052dd0452b846/SKILL.md)                             | 1,103  | 未识别     | 选题和长篇框架有盲评信号。需求更接近上游故事策划，整仓含大量资源且许可未识别，先作同题参照。                  |
| [beshuaxian/higgsfield-seedance2-jineng](https://github.com/beshuaxian/higgsfield-seedance2-jineng/blob/83dcb10ee38c9694ac0f455ec55a62f2be3b8a14/skills/01-cinematic/SKILL.md) | 1,082  | 未识别     | 分摄影风格及语言变体。按选中风格提取方法；同名英中变体与缺少可识别许可需先处理。                              |

| 相邻工具与直接入口                                                                                                                                  | 仓库 Star | 根许可标记 | 接入边界                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ---------- | ----------------------------------------------------------------------------------------- |
| [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes/blob/031354d61abfa9aab5740f257dce2fd48e627a3f/skills/hyperframes/SKILL.md)       | 94,750    | Apache-2.0 | HTML 时间轴、预览及渲染依赖其 CLI。参考其作品工程接口，优先级低于短剧策划和镜头设计。     |
| [vercel-labs/skills](https://github.com/vercel-labs/skills/blob/e097e34892e30a76539f93a228a84a321321c2f7/skills/find-skills/SKILL.md)               | 41,998    | MIT        | find-skills 和配套 CLI 用于发现、列出、选择及安装；可借鉴作者入口与目录设计。             |
| [JimLiu/baoyu-skills](https://github.com/JimLiu/baoyu-skills/blob/bf1ff076e25f8da4a339eb1c8cf03361fea5ea4c/skills/baoyu-comic/SKILL.md)             | 28,161    | MIT        | baoyu-comic 可从内容组织分格、风格和图像提示；后端择用方式要换成织光模型目录及费用确认。  |
| [remotion-dev/skills](https://github.com/remotion-dev/skills/blob/10b5cd071dbddba63e0cf14f651a0dea529eae53/skills/remotion-best-practices/SKILL.md) | 8,627     | 未识别     | 提供项目内的 React / 视频工程约定。作为后续导出适配参考，版权与商业使用另查上游各项条款。 |
| [heygen-com/skills](https://github.com/heygen-com/skills/blob/1bd5e4d33a028dfed3abf504c5e3dd644fb9ea8a/heygen-avatar/SKILL.md)                      | 583       | MIT        | 数字人头像与视频服务的指令，依赖服务账号、授权资产和供应商 API。                          |

高星项目中有几个容易选错。Video Shotcraft 的输入是网页或前端项目，输出产品演示视频。HyperFrames 与 Remotion 围绕可渲染的工程。baoyu-comic 的图像后端选择依赖宿主工具。把它们加入工作室「写剧本」候选会混淆任务；其中的分格叙事、素材引用和镜头说明可以在生成区或画布单独评估。Star 的进一步用途是发现成熟的发布方式和依赖约束。

## 从榜单到真实包的十二项验证

在隔离目录中从上述固定提交逐 blob 校验原始文件。以织光 `59caff94` 的 Go 私有包校验器和项目 Node 加载器执行 `pinSkill → skillWorkspace → getAsset`，逐字节比较附件。对四个跨包引用另行尝试读取。采用原作者发行目录，根包保留其仓库文件，山音按 ZIP 实际成员解包。测试没有执行第三方脚本、调用模型、安装到用户账户或访问供应商。[Go 包校验][go] · [Node 文件树][node] · [菜单投影][menu]

| 所测包                            | 文件数 | 原始字节 | Go 校验 | Node 正文与附件 | 具体结果                                                          |
| --------------------------------- | ------ | -------- | ------- | --------------- | ----------------------------------------------------------------- |
| em-episode-hooks                  | 3      | 13,899   | 通过    | 2/2 附件        | 正文及两份附件均完整。                                            |
| narrator-ai-cli                   | 14     | 100,603  | 通过    | 9/13 附件       | 4 个隐藏的仓库配置或 CI 文件未暴露；云服务 CLI 与凭据需单独授权。 |
| screenwriting-master              | 6      | 135,698  | 通过    | 5/5 附件        | 解开 .skill 后得到 6 个原文件。                                   |
| sd-qc-engine                      | 9      | 160,694  | 通过    | 8/8 附件        | 总控包的 quality-gate-review.md 在单包外，实际读取失败。          |
| seedance-storyboard-generator     | 6      | 74,483   | 通过    | 5/5 附件        | 包在隐藏的 .claude/skills 路径下，来源许可待核。                  |
| seedance-storyboard-grid-to-video | 2      | 41,660   | 通过    | 1/1 附件        | 案例随包，编号分格和运动提示可单独试用。                          |
| sepia-review                      | 1      | 1,084    | 通过    | 正文，无附件    | 只读包装入口，缺少必需的 ../sepia/SKILL.md。                      |
| short-drama                       | 12     | 109,649  | 拒绝    | 正文拒绝        | 入口没有 name 和 description 的 YAML frontmatter。                |
| short-drama-skill-finder          | 1      | 4,149    | 通过    | 正文，无附件    | 需要外部目录数据才能推荐，隔离探针没有联网调用它。                |
| sw-character-bio                  | 2      | 86,226   | 通过    | 1/1 附件        | 单包缺 ../sw-workflow/terms.md。                                  |
| video-shots                       | 15     | 787,221  | 拒绝    | 14/14 附件      | report.png 超过 256 KiB。                                         |
| webnovel-plan                     | 6      | 52,752   | 通过    | 5/5 附件        | ../../references/genre-profiles.md 跨出所选包。                   |

12 项中，**10 项通过 Go 导入数据校验，11 项通过 Node 正文解析**。11 项中 10 项的包内附件全部读回，另一项有 4 个隐藏的仓库文件未暴露。11 项在当前独立内置目录中都投影为 0 个菜单项，因为上游包未提供织光要求的 `catalog-title`。原文能读与接口可执行之间还要核验外部参考、本地文件约定、业务权限和发布注册。[领域注册][domain]

这里有四个生产上会遇到的例子。山音发行包包含 1 个正文和 5 份参考，没有散放的 `SKILL.md` 也可以有完整可用的内容。jtydhr88 人物包请求兄弟包的术语表；Sepia 的 review 明确把实际方法委派给另一个包。两者的单包内部附件均验过，跨包取数没有成功。ReelBench 的 `report.png` 为 **393,735 字节**，超过 Go 单文件 **262,144 字节**的上限，即使总包仍小于 1 MiB。适配时将大示例拆出并保留来源，重新发布不同摘要，不能悄悄删除运行所需素材。

## 怎样把这些结果落实到织光

清单本身还有一个 `short-drama-skill-finder`。它按阶段、模型、工具宿主和交付物筛选，优先抓网站结构化目录，失败时退回 GitHub 默认分支 README，向用户给出安装出处。这个设计适合**发现候选**。织光产品中由后台同步元数据，固定 commit、子目录与包内容，审过的版本进入项目目录。用户问助手时只在当前项目已授权版本中挑选。Context7 核对了 Vercel Skills CLI 的只列出包与按名称选择能力；它可用于作者本地核对仓库，本地包安装和织光发布仍经过各自的登记流程。[Finder 入口][finder] · [Vercel CLI 官方文档](https://github.com/vercel-labs/skills#readme)

| 运行环节       | 首轮应实现或沿用的行为                                                                                                                                                                      | 验收样例                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 导入与预检     | 支持固定 Git 提交＋子目录和 .skill 档案；识别无 frontmatter、同名子包、相对路径、跨包依赖、超限媒体、脚本、许可证。显示原始摘要与适配后摘要。                                               | 用山音成功导入；0xsline 显示缺 name/description；ReelBench 定位到具体超限文件；新版本不替换旧运行的字节。                          |
| 注册与发现     | 用现有领域清单声明方法、适用入口、输入输出、角色、依赖与作用域。为需要共享的术语或主包声明固定依赖，并在发布时检查。区分用户显式选择和自然语言推荐。                                        | 发布「跨集钩子」后从工作室直接调用，再发另一个沿相同合同运行的审查包。两者都不要求给前端或主助手增加包名分支。                     |
| 受权工具与 MCP | 对每个包分别记录「需要读哪些业务对象」和「作者示例使用哪个工具」。把本地 Read/Bash、云端 CLI、模型名转成已注册的宿主能力或标成缺失。工具查找使用服务 ID、原名、schema 和本地批准的 effect。 | Emma 只读取两集正式文本。Narrator 即使成功载入，缺少已批准的供应商绑定时仍只做说明；生成前显示费用与确认，取消不会创建任务。       |
| 结果进入产品   | 生成区收参数草稿，画布收关联镜头和可预览的分格，工作室收集场与角色版本、证据、拟改字段。先存建议，按正式动作采用。                                                                          | 输入「第 2 集末红伞丢了，第 3 集却凭空回来」。若两段确有冲突，输出两处原文和版本；若只是未交代，标证据不足。用户能从结论定位原文。 |

**建议用同题决定首批发布。** 建立三个独立样本：两集之间的钩子与承接、同一道具跨两场的状态、同一场戏拆分镜头。每题固定剧本版本、参考资产、模型、预算和可读工具，由无 Skill、当前在用方法、候选方法各做三次。盲化来源并交换显示顺序，至少由一位编剧或分镜使用者复核。记录可采用稿比例、版本正确的引用、跨场矛盾漏报、错误增写、耗时与费用。缺资产和无项目授权作为负样本。格式、引用、权限和回执可以自动验证；创作质量另记人审结果，实拍画面一致性待真实片段验证。

## 全量清单快照

以下两张表供查漏和复查。第一张逐项对应 121 个非平台条目。入口数按固定 Git 树中精确命名的 `SKILL.md` 统计，可能含维护者模板、镜像或语言副本。山音显示压缩包，纯提示词照实标识。两个 404 条目保留为不可核验，未用旧星数填补。链接能打开仓库的固定提交；规范化、包内附件实读和任务质量只对前文注明的样本成立。[收录原表][entries]

| 上游仓库                                                                                                                                                                          | Star     | 目录分类   | 文件树入口数  | 根许可标记 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------- | ------------- | ---------- |
| [blader/humanizer](https://github.com/blader/humanizer/tree/a32f24407364c74c812b43c15926d638bee1e072)                                                                             | 76,285   | 文风辅助   | 1             | MIT        |
| [eternityspring/shuohao-skills](https://github.com/eternityspring/shuohao-skills/tree/8af10e0ea1a550e4575666884f4deef780bf38ff)                                                   | 7,442    | 全流程     | 7             | Apache-2.0 |
| [zenstory-ai/drama-skills](https://github.com/zenstory-ai/drama-skills/tree/028d8698c5ce18d66dba4d6e975fa82fb294869e)                                                             | 5,332    | 全流程     | 13            | MIT        |
| [KKKKhazix/human-writing](https://github.com/KKKKhazix/human-writing/tree/288297b6c2d9b6df23e0ceb64888443f15cfbcc3)                                                               | 4,840    | 文风辅助   | 1             | MIT        |
| [dexhunter/seedance2-skill](https://github.com/dexhunter/seedance2-skill/tree/516284d5bab58361bfdfed3cc96cee3e837d4c44)                                                           | 4,627    | 分镜与视觉 | 2             | MIT        |
| [Nanako0129/sepia](https://github.com/Nanako0129/sepia/tree/2768ddc16dddc3ace1ea2f98b1682f6a464a9906)                                                                             | 4,009    | 文风辅助   | 6             | MIT        |
| [lixiaoxiao9888-create/manju-laoli-skill](https://github.com/lixiaoxiao9888-create/manju-laoli-skill/tree/5b7befe9d5ecde9ee4e624adf4456d4fe89aca2f)                               | 3,565    | 全流程     | 11            | MIT        |
| [liangdabiao/Seedance2-Storyboard-Generator](https://github.com/liangdabiao/Seedance2-Storyboard-Generator/tree/d8eb796c18ca9d2a6e5880b0b8c0167da4ab6353)                         | 2,993    | 分镜与视觉 | 1             | 未识别     |
| [LearnPrompt/awesome-seedance](https://github.com/LearnPrompt/awesome-seedance/tree/4d8e41d8046340597f45b1593c56424045a21a2d)                                                     | 2,733    | 分镜与视觉 | 15            | MIT        |
| [jtydhr88/screenwriting-skills](https://github.com/jtydhr88/screenwriting-skills/tree/81110874ee98d4415f86efb8310e06b0e778e2d9)                                                   | 2,241    | 编剧基本功 | 27            | MIT        |
| [0xsline/short-drama](https://github.com/0xsline/short-drama/tree/8979a428c31a865421d661bdb606e24314b683a0)                                                                       | 1,714    | 编剧与改编 | 1             | MIT        |
| [Shanyin-ai/shanyin-screenwriting-master](https://github.com/Shanyin-ai/shanyin-screenwriting-master/tree/ca20ce245ae028e64418393d6cf4688b7dbe3d89)                               | 1,567    | 编剧基本功 | .skill 压缩包 | MIT        |
| [zhanghao123vip/ai-manju-skills](https://github.com/zhanghao123vip/ai-manju-skills/tree/77fb32a53a00ca7f455cba6a74ec1b05e1a63fb4)                                                 | 1,094    | 全流程     | 21            | MIT        |
| [OSideMedia/higgsfield-ai-prompt-skill](https://github.com/OSideMedia/higgsfield-ai-prompt-skill/tree/e90ed07753b879bb6be157a7cb12e3043a2cbe6f)                                   | 965      | 分镜与视觉 | 36            | MIT        |
| [liyue-aigc/seedance-2-5-video-director](https://github.com/liyue-aigc/seedance-2-5-video-director/tree/ad0e68ba6ce24fb9ae9c67c9276061cef37663f1)                                 | 884      | 分镜与视觉 | 1             | MIT        |
| [smixs/visual-skills](https://github.com/smixs/visual-skills/tree/61a60d317f0fa0c3dc98902e58a7cb178838ae3f)                                                                       | 810      | 分镜与视觉 | 2             | CC-BY-4.0  |
| [liangdabiao/make-prompt-seedance2](https://github.com/liangdabiao/make-prompt-seedance2/tree/dcaca8094a78a5d5b97580b122cabe95c04fa230)                                           | 785      | 分镜与视觉 | 1             | 未识别     |
| [popopo-99/zy-cinematic-realism](https://github.com/popopo-99/zy-cinematic-realism/tree/f88449dab5bf5fe8d9d2c7913be9f78c0da733e5)                                                 | 740      | 分镜与视觉 | 1             | 未识别     |
| [lixiaoxiao9888-create/short-drama-factory](https://github.com/lixiaoxiao9888-create/short-drama-factory/tree/f679435ded588ae4739a05125fb7d36f86ed8bc9)                           | 739      | 编剧与改编 | 1             | MIT        |
| [Shanyin-ai/shanyin-director-master](https://github.com/Shanyin-ai/shanyin-director-master/tree/30f0daecaf0754e08cf88ece83fabf3a2372a016)                                         | 660      | 分镜与视觉 | 1             | MIT        |
| [jnMetaCode/ai-shortfilm-prompts](https://github.com/jnMetaCode/ai-shortfilm-prompts/tree/d5f9df160a3e5a602830bd7de40d40aaf270c27a)                                               | 580      | 分镜与视觉 | 1             | MIT        |
| [VanGong1999/screen-creative-skills](https://github.com/VanGong1999/screen-creative-skills/tree/2af6492e278b1e222bee9578d176642e26b8aee7)                                         | 537      | IP 与故事  | 62            | MIT        |
| [zhurui0523/XiaoLuo-AI-Drama-Skill](https://github.com/zhurui0523/XiaoLuo-AI-Drama-Skill/tree/fc2852b62c88eac1084d99d5db7fac316ab20e5c)                                           | 536      | 分镜与视觉 | 提示词资料    | 未识别     |
| [cclank/lanshu-awesome-ai-video-kit](https://github.com/cclank/lanshu-awesome-ai-video-kit/tree/f4c1bbd09800a0002a169465d14060e3b6a88f1e)                                         | 472      | 分镜与视觉 | 7             | MIT        |
| [wuwangzhang1216/DirectorSKILL](https://github.com/wuwangzhang1216/DirectorSKILL/tree/c65ae0d14457053efb1e354c7e7f7e120d97fad1)                                                   | 460      | 分镜与视觉 | 1             | MIT        |
| [10291124jcjc-dotcom/ai-anime-series](https://github.com/10291124jcjc-dotcom/ai-anime-series/tree/b750b5a8f8c7a8d5bc8ed47de22f6e84fa99fe6b)                                       | 451      | 分镜与视觉 | 1             | 未识别     |
| [SwotAtmk/infinite-creation](https://github.com/SwotAtmk/infinite-creation/tree/385ab3a14e864180c0d01bd257bd68c4ed5d2901)                                                         | 441      | 全流程     | 56            | 未识别     |
| [A-cat-with-carrots/OnlyShot](https://github.com/A-cat-with-carrots/OnlyShot/tree/86cbc3285070d97137ecb1ac8980ebae993299ad)                                                       | 435      | 全流程     | 1             | MIT        |
| [T8mars/minimax-h3-prompt-skill-T8](https://github.com/T8mars/minimax-h3-prompt-skill-T8/tree/5882fc3d72d7cd4e4b3f0ab39f6b48966cb9076d)                                           | 368      | 分镜与视觉 | 284           | MIT        |
| [JuneYaooo/rea-toon](https://github.com/JuneYaooo/rea-toon/tree/22c0123cf7a25a381fd27eb8d1d2408715713268)                                                                         | 360      | IP 与故事  | 1             | 未识别     |
| [zhaihao118/Micro-Drama-Skills](https://github.com/zhaihao118/Micro-Drama-Skills/tree/b3a521fb92bc0de00c4b17cf2b0a2016b08d10a2)                                                   | 347      | 全流程     | 4             | 未识别     |
| [liangdabiao/smy-seedance-storyboard](https://github.com/liangdabiao/smy-seedance-storyboard/tree/e91fe2c1a026a868ba9c4da8944ef2518c513ab3)                                       | 289      | 分镜与视觉 | 1             | 未识别     |
| [AtlasCloudAI/awesome-seedance-2.5-prompts-skills](https://github.com/AtlasCloudAI/awesome-seedance-2.5-prompts-skills/tree/b13ffa81dda1ca2d0f4a2ca00d56fb52bcc79127)             | 280      | 分镜与视觉 | 2             | 未识别     |
| [liangdabiao/seedance-storyboard-generator-realman](https://github.com/liangdabiao/seedance-storyboard-generator-realman/tree/9d67777ae82a017e5b573cc490151c8b5085be1e)           | 276      | 分镜与视觉 | 1             | 未识别     |
| [LuoJiangYong/muse-video-skill](https://github.com/LuoJiangYong/muse-video-skill/tree/e01a6cf04dbcd2b8adf18194c46a2cc55b522086)                                                   | 273      | 全流程     | 1             | MIT        |
| [Tencent/workrally](https://github.com/Tencent/workrally/tree/002e30b90fc7cd2685a7d87e40abe75c18dbb63f)                                                                           | 225      | 全流程     | 1             | 未识别     |
| [suihe1/short-drama-production](https://github.com/suihe1/short-drama-production/tree/dbd3310d92a68da532b432497a5b964d0383594f)                                                   | 208      | 全流程     | 8             | Apache-2.0 |
| [phileiny/h3-storyboard-skill](https://github.com/phileiny/h3-storyboard-skill/tree/ce732bae6e05d2e4c4943e3e1fda2d515f9a2ff3)                                                     | 204      | 分镜与视觉 | 1             | MIT        |
| [wyuzhi/qisi-video-remix](https://github.com/wyuzhi/qisi-video-remix/tree/91138b08e3d25dacaea75770e9722767c39d0f2b)                                                               | 199      | 分镜与视觉 | 1             | MIT        |
| [machina-exm/film-studio-skills](https://github.com/machina-exm/film-studio-skills/tree/314517381b1be72c1404c068a9e37a064ec4215c)                                                 | 190      | 分镜与视觉 | 7             | 未识别     |
| [62656456/ai-film-skills](https://github.com/62656456/ai-film-skills/tree/5fda5740853969c3dcb690b5b386dd1acc4c5f02)                                                               | 168      | 全流程     | 22            | Apache-2.0 |
| [liyue-aigc/seedance-2-5-fight-director](https://github.com/liyue-aigc/seedance-2-5-fight-director/tree/4e7d67657432b8a48bf9a90275d568445cc341fb)                                 | 148      | 分镜与视觉 | 1             | 未识别     |
| [zhlmi/narrative-to-screen-reader](https://github.com/zhlmi/narrative-to-screen-reader/tree/35398e9072ee38d0b959149ef92a8d54c3159e94)                                             | 143      | IP 与故事  | 1             | 未识别     |
| [woodfantasy/Seedance-ShotDesign-Skills](https://github.com/woodfantasy/Seedance-ShotDesign-Skills/tree/05e5c3f1aded04d816d71a2c376d132b9a2f5aaf)                                 | 140      | 分镜与视觉 | 1             | MIT-0      |
| [xixihhhh/ai-short-drama-skill](https://github.com/xixihhhh/ai-short-drama-skill/tree/60ca45f1f317ba795f6120fdad65fd8157b97168)                                                   | 130      | 全流程     | 1             | MIT        |
| [SlavaSexton/ComfyUI-Agent-Kit](https://github.com/SlavaSexton/ComfyUI-Agent-Kit/tree/0d259059b55b0cc57ae45b232dbc03281621de35)                                                   | 126      | 分镜与视觉 | 8             | Apache-2.0 |
| [Vi7QY/screenwriter-skill](https://github.com/Vi7QY/screenwriter-skill/tree/cf22b2358c017dd901a38c91e1964e320a2e5282)                                                             | 126      | 编剧与改编 | 1             | MIT        |
| [qualsenWeb/fight-video-create-skill](https://github.com/qualsenWeb/fight-video-create-skill/tree/8a5afd27822ebef540f2669c877cabeffa62256b)                                       | 122      | 分镜与视觉 | 1             | 未识别     |
| [lixiaoxiao9888-create/forest-laoli-h3](https://github.com/lixiaoxiao9888-create/forest-laoli-h3/tree/dbbf67f62fe12ca2d135dab32cb64a54c19cb12b)                                   | 117      | 分镜与视觉 | 1             | MIT        |
| [YvonneMovingon/short-drama-skills](https://github.com/YvonneMovingon/short-drama-skills/tree/35d78024dbbaa58cc9cc356f973340dd102949ad)                                           | 111      | 分镜与视觉 | 提示词资料    | MIT        |
| [irenerachel/fight-prompt-director](https://github.com/irenerachel/fight-prompt-director/tree/fee4387b4c53a4b282efa67e143ac9b54d964150)                                           | 91       | 分镜与视觉 | 1             | MIT        |
| [senmanx/novel-to-manju](https://github.com/senmanx/novel-to-manju/tree/ead1d9a5ea79395e6fc31b272f5859f86756d4a1)                                                                 | 88       | 全流程     | 1             | 未识别     |
| [Hao0321/ai-short-drama](https://github.com/Hao0321/ai-short-drama/tree/a1a00d3949fedd74edb6830a79d189a2c76920db)                                                                 | 86       | 全流程     | 1             | MIT        |
| [AharaOoO/acheng-director-skill](https://github.com/AharaOoO/acheng-director-skill/tree/287b5ac27c3790c665029eb4fdf94628070b2ac8)                                                 | 82       | 分镜与视觉 | 11            | Apache-2.0 |
| [doublesq97-ui/su-ai-short-drama](https://github.com/doublesq97-ui/su-ai-short-drama/tree/92f44cc92aef7893f70a7b0ac1c051c0e7940d6f)                                               | 77       | 全流程     | 2             | MIT        |
| [alchaincyf/seedance-skill](https://github.com/alchaincyf/seedance-skill/tree/4530b443b686c363da27109712ac18aec07aa6b9)                                                           | 73       | 分镜与视觉 | 1             | MIT        |
| [catyiqian/qianqianwriting](https://github.com/catyiqian/qianqianwriting/tree/436088b3bb2ebeae5cf26663fa92525512460f5b)                                                           | 60       | 编剧与改编 | 1             | 未识别     |
| [oiuv/ai-short-drama](https://github.com/oiuv/ai-short-drama/tree/4f318097c54a2e24ea34d3c9d23d30f5ec332f11)                                                                       | 52       | 全流程     | 5             | 未识别     |
| [Work-Fisher/fisher-storylens](https://github.com/Work-Fisher/fisher-storylens/tree/0fc0922e6bce09423d2bcce494044d2f715df27b)                                                     | 52       | 分镜与视觉 | 1             | 未识别     |
| [weibo-job/guagua-animation-skills](https://github.com/weibo-job/guagua-animation-skills/tree/32f938d5118edb114b4db3e0141457319bdb18cd)                                           | 51       | 全流程     | 9             | MIT        |
| [jxshow/jingju-skills](https://github.com/jxshow/jingju-skills/tree/2fe25e4eb78566193b442263ba91e84dedec7a2f)                                                                     | 48       | 全流程     | 1             | 未识别     |
| [mini-yifan/open-source-video-gen-skill](https://github.com/mini-yifan/open-source-video-gen-skill/tree/3d58d1d23a7616b76defa79677abe55567c92547)                                 | 45       | 全流程     | 9             | 未识别     |
| [kevinchin12/storyboard-director](https://github.com/kevinchin12/storyboard-director/tree/208782096ad7be19d609b4f3f70568507245ef30)                                               | 39       | 分镜与视觉 | 5             | MIT        |
| [UncleWang2088/short-drama-director](https://github.com/UncleWang2088/short-drama-director/tree/a421adae3fe14c3a59f740e1abfa2a99a2a4d999)                                         | 39       | 全流程     | 9             | 未识别     |
| [mengxiujie/ManjuForge](https://github.com/mengxiujie/ManjuForge/tree/e6a42b29dbc19cdd315fa54ebed38c43247d74eb)                                                                   | 37       | 全流程     | 1             | MIT-0      |
| [muxia0396/novel-to-ai-short-drama-skill](https://github.com/muxia0396/novel-to-ai-short-drama-skill/tree/48ee15792cf4191eef3c4d404b144898a7eba293)                               | 36       | 全流程     | 1             | MIT        |
| [zlbigger/story-video-director](https://github.com/zlbigger/story-video-director/tree/ecacc4fd125c525e4fd034734b27c5e5a2bc69f7)                                                   | 36       | 分镜与视觉 | 1             | MIT        |
| [ZzzAloong/fight-scene-director](https://github.com/ZzzAloong/fight-scene-director/tree/6265df37ae701449ef672f46db65ab15c4af9fc2)                                                 | 36       | 分镜与视觉 | 1             | MIT        |
| [JohnKeating1997/spark-video](https://github.com/JohnKeating1997/spark-video/tree/11589d4336a0f2e04e5ee262a797b3dbe5f87cfd)                                                       | 35       | 全流程     | 7             | 未识别     |
| [lbh1761745734-ui/mr-li-seedance-25](https://github.com/lbh1761745734-ui/mr-li-seedance-25/tree/3e1e0cd17fc78c0735b152dfbe4e6fa6bcc45d77)                                         | 33       | 分镜与视觉 | 1             | 未识别     |
| [nigo-studio/ai-film-skills](https://github.com/nigo-studio/ai-film-skills/tree/d975e617e46377673dc7161a9acda2834854e7c6)                                                         | 31       | 分镜与视觉 | 2             | MIT        |
| [SoloEnt-AI/5min-drama-contest](https://github.com/SoloEnt-AI/5min-drama-contest/tree/f1352c5d9686c0a1648091393e099389026bce6c)                                                   | 29       | 编剧与改编 | 1             | 未识别     |
| [djyy1031/ai-comic-drama-director-skills](https://github.com/djyy1031/ai-comic-drama-director-skills/tree/47df36773100ae8f39f91b253bcf15b0291060a3)                               | 25       | 分镜与视觉 | 7             | MIT        |
| [jlam00-dev/hardcore-director](https://github.com/jlam00-dev/hardcore-director/tree/62fd7eb21f4fc3a11e71f89fd4de7d563baec9ed)                                                     | 24       | 全流程     | 1             | MIT        |
| [MIKA6941/Comfy-H3-Director](https://github.com/MIKA6941/Comfy-H3-Director/tree/34a2881c028eac96dfa2f0d3bf0273a3293d8b15)                                                         | 24       | 分镜与视觉 | 10            | 未识别     |
| [mudden2380078550-creator/write-chinese-long-screenplay](https://github.com/mudden2380078550-creator/write-chinese-long-screenplay/tree/c7f0003e3238f79426b27708ab0592cd39686ae2) | 24       | 编剧基本功 | 2             | GPL-3.0    |
| [ciel-oliver/analyze-hit-novel](https://github.com/ciel-oliver/analyze-hit-novel/tree/b27a9b904011082055ee49ffb031da46c0bfc235)                                                   | 22       | IP 与故事  | 1             | 未识别     |
| [ilkaydemiralay/vision_art_creator](https://github.com/ilkaydemiralay/vision_art_creator/tree/9b93d2435b36bd5b92b6e1f375b46a95986ec0b5)                                           | 22       | 全流程     | 11            | MIT        |
| [wddxh/ShortVideoDirector](https://github.com/wddxh/ShortVideoDirector/tree/45f42435d8c15870dcb9066ca5843cb15d626d82)                                                             | 21       | 分镜与视觉 | 71            | MIT        |
| [adoria111/emma-screenwriting-skills](https://github.com/adoria111/emma-screenwriting-skills/tree/7b2dc8c5c7f0976c5a7241eb57403d806144e2a0)                                       | 19       | 编剧与改编 | 29            | MIT        |
| [liuxiao20051106-prog/ai-manga-drama](https://github.com/liuxiao20051106-prog/ai-manga-drama/tree/2aa76b245c8d5732ad8cf658d00e022269317def)                                       | 19       | 全流程     | 2             | MIT        |
| [svenkatreddy/universal-video-skills](https://github.com/svenkatreddy/universal-video-skills/tree/0c384d395290eaebf416e4bcfc4a7bb19b20aaac)                                       | 19       | 分镜与视觉 | 9             | MIT        |
| [zhlmi/screenplay-review-checklist](https://github.com/zhlmi/screenplay-review-checklist/tree/2e185272c7a5300ec1a20c3bf688cd8590c43ccd)                                           | 17       | 编剧与改编 | 1             | 未识别     |
| [304939905/minimaxH3-ai-video-agent](https://github.com/304939905/minimaxH3-ai-video-agent/tree/b48fc4d0b064d3628e3284dcc4c4a9e15d6e2a83)                                         | 16       | 全流程     | 8             | 未识别     |
| [luanyi824-hash/xiaxia](https://github.com/luanyi824-hash/xiaxia/tree/c6a585bd40b221aaac865b55785576f1994de71c)                                                                   | 16       | 分镜与视觉 | 1             | 未识别     |
| [zhouwei713/chinese-epic-scene-director](https://github.com/zhouwei713/chinese-epic-scene-director/tree/c0e603797845707ad50063e09d712798bceeef09)                                 | 16       | 分镜与视觉 | 1             | MIT        |
| [egguy886/write-screenplay-skill](https://github.com/egguy886/write-screenplay-skill/tree/01021e6f006536f46c3c5c1f8c08d1df3394ddc9)                                               | 15       | 编剧与改编 | 1             | MIT        |
| [wwaa34682-lab/novel-to-short-drama-skill](https://github.com/wwaa34682-lab/novel-to-short-drama-skill/tree/47d123054a44a28339cae42b9f98b83b7c96078d)                             | 15       | 全流程     | 1             | MIT        |
| [dennisonbertram/emulsion](https://github.com/dennisonbertram/emulsion/tree/a3acfbe872ae0209c616a33f54093a4a8d9360a1)                                                             | 14       | 分镜与视觉 | 1             | MIT        |
| [sanxsnr/ai-short-drama-from-zero](https://github.com/sanxsnr/ai-short-drama-from-zero/tree/bf20ef35e5601cde106f5504935ff1c0b51b8477)                                             | 14       | 全流程     | 1             | MIT        |
| [mariozhaofan-pixel/screenplay-generator-skill](https://github.com/mariozhaofan-pixel/screenplay-generator-skill/tree/42f160b55ba44712088e84cd074390d652c1d8e8)                   | 13       | 编剧与改编 | 2             | 未识别     |
| [reelbenchai/reelscript](https://github.com/reelbenchai/reelscript/tree/11a1a33665a3f01fca5be436fd7450b091a47697)                                                                 | 13       | IP 与故事  | 1             | 未识别     |
| [VanGong1999/openwriting-skills](https://github.com/VanGong1999/openwriting-skills/tree/118c878a227881fb40dae59e6b16cf6a9aa33e73)                                                 | 13       | 编剧与改编 | 168           | MIT        |
| [EVZheng-Lab/ad-asset-bible](https://github.com/EVZheng-Lab/ad-asset-bible/tree/8ed3496c880b9a3d51a859352c14e87d8952623a)                                                         | 12       | 分镜与视觉 | 1             | MIT        |
| [geslie1/kunka-screenwriting-master](https://github.com/geslie1/kunka-screenwriting-master/tree/8d5b157fa6ce9136ab3bde28ab934cf9633c700c)                                         | 11       | 编剧基本功 | 13            | MIT        |
| [jonrusso/hand-drawn-2d-animation](https://github.com/jonrusso/hand-drawn-2d-animation/tree/96f2a9056b6ebe8ff20e676b53fe443e5efb6558)                                             | 11       | 分镜与视觉 | 1             | Apache-2.0 |
| [leynos/visual-storytelling-skills](https://github.com/leynos/visual-storytelling-skills/tree/5253c74abc07e52c086da1be048ab489c158fc39)                                           | 11       | 分镜与视觉 | 8             | ISC        |
| [z2x7d54/ai-drama-director-skill](https://github.com/z2x7d54/ai-drama-director-skill/tree/f601c7b961332c15feac543d5b9289eb447d8359)                                               | 11       | 分镜与视觉 | 5             | 未识别     |
| [e06084/claude-screenwriting](https://github.com/e06084/claude-screenwriting/tree/17e63120cd85dcf029d4ae8607b06c980fa668b5)                                                       | 10       | 编剧基本功 | 8             | MIT        |
| [ChinaYouShen/ai-short-drama](https://github.com/ChinaYouShen/ai-short-drama/tree/aee429aa1bbfbb0c05222d6012ab4c3b770ff484)                                                       | 8        | 全流程     | 1             | GPL-3.0    |
| [klingai-tech/claude-plugin](https://github.com/klingai-tech/claude-plugin/tree/cdd71872bbc7d430e27b5ea9a4fc0696dd0023da)                                                         | 8        | 分镜与视觉 | 3             | 未识别     |
| [pipivv/gushi-skill](https://github.com/pipivv/gushi-skill/tree/8b68e5d0474f0a1dee55855ccb471eb35462bda1)                                                                         | 8        | 编剧与改编 | 1             | 未识别     |
| [Weeexiao/skills](https://github.com/Weeexiao/skills/tree/476ed4ea0db88dc5ac010b9627e994c2f0f42ebc)                                                                               | 8        | 全流程     | 11            | 未识别     |
| [liangie7420/Master-director](https://github.com/liangie7420/Master-director/tree/064a736c2859d8fd65f2da256cf59e2040f3c3dd)                                                       | 7        | 全流程     | 1             | MIT        |
| [aixlb/bcc](https://github.com/aixlb/bcc/tree/c5536c83de186b61448d4346f1fd1e27ba59a74c)                                                                                           | 6        | IP 与故事  | 1             | MIT        |
| [Mcz070321/katil-skill](https://github.com/Mcz070321/katil-skill/tree/7e74c3b1c50543dcfa256930b73bcb2647aabaf0)                                                                   | 6        | 分镜与视觉 | 2             | MIT        |
| [OakcoderX/awesome-agent-skills](https://github.com/OakcoderX/awesome-agent-skills/tree/aa7f5c5ccc7ea0a3e9122c40d74a7a91d7289b3f)                                                 | 6        | 编剧基本功 | 2             | MIT        |
| [ouxxyy/storyboard-scavenger](https://github.com/ouxxyy/storyboard-scavenger/tree/c42d4ba6c4cb9181a12352efb793960baa86299d)                                                       | 6        | 分镜与视觉 | 1             | MIT        |
| [ADC1920/AI-Short-Drama-Studio](https://github.com/ADC1920/AI-Short-Drama-Studio/tree/41bb6c1322229bbff92f21484b2033af195f0d17)                                                   | 5        | 全流程     | 1             | MIT        |
| [azrianobr/dramazing](https://github.com/azrianobr/dramazing/tree/bddfab1fcb279e582919176082512da23e962422)                                                                       | 5        | 全流程     | 1             | Apache-2.0 |
| [Dogwind221/DWcinematic-whitebox](https://github.com/Dogwind221/DWcinematic-whitebox/tree/afbd5aad4bdf561af6164f3b3e94ac959463d73d)                                               | 5        | 分镜与视觉 | 1             | MIT        |
| [Zeno-Zhu/VIDU-CLI-SKILL](https://github.com/Zeno-Zhu/VIDU-CLI-SKILL/tree/db1d25d532a115884d3bbd04b11e53145249854a)                                                               | 5        | 全流程     | 2             | 未识别     |
| [klingai-tech/claude-plugin-cn](https://github.com/klingai-tech/claude-plugin-cn/tree/b2b710b62182b3cb6300e1ed0de94a5342a04980)                                                   | 3        | 分镜与视觉 | 3             | 未识别     |
| [zhu5859243-free/hongguo-shortdrama-screenwriting](https://github.com/zhu5859243-free/hongguo-shortdrama-screenwriting/tree/d9c235a6bc0be67d7563018cf3db49bcf58e72ab)             | 3        | 编剧与改编 | 1             | MIT        |
| [klingai-tech/skills](https://github.com/klingai-tech/skills/tree/fe97f65922c7ada9218d9a061095fd419aae8922)                                                                       | 2        | 分镜与视觉 | 1             | 未识别     |
| [Alwzc/alphadrama-short-drama-skill](https://github.com/Alwzc/alphadrama-short-drama-skill/tree/5457ada1fb612b913b7c2fbac1cb4800d4cb80f8)                                         | 1        | 全流程     | 1             | MIT        |
| [momo5213/live-action-drama-16x9](https://github.com/momo5213/live-action-drama-16x9/tree/1f7183b512abc5ff97c1033bfc45c3660034352d)                                               | 1        | 分镜与视觉 | 1             | 未识别     |
| [ohmyopictures-cmyk/short-drama-starter](https://github.com/ohmyopictures-cmyk/short-drama-starter/tree/b2115d2ff88fc781418df7adf1b88096c0720052)                                 | 1        | 分镜与视觉 | 2             | 未识别     |
| [Dikese411980/hotapi-skill](https://github.com/Dikese411980/hotapi-skill/tree/b04f3c008dac6aefa77259ebd9d86c0ad154ad71)                                                           | 0        | 分镜与视觉 | 2             | MIT        |
| [babicat4242-svg/seedance-2-5-prompting](https://github.com/babicat4242-svg/seedance-2-5-prompting)                                                                               | HTTP 404 | 分镜与视觉 | 未取得        | 未取得     |
| [glitterpixely/skills](https://github.com/glitterpixely/skills)                                                                                                                   | HTTP 404 | 分镜与视觉 | 未取得        | 未取得     |

### 另列的 16 个完整应用

| 上游平台                                                                                                                              | Star   | 根许可标记 |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------- |
| [HBAI-Ltd/Toonflow-app](https://github.com/HBAI-Ltd/Toonflow-app/tree/2112d7cd65374d11ce67f64790705618c261f597)                       | 23,521 | MIT        |
| [chatfire-AI/huobao-drama](https://github.com/chatfire-AI/huobao-drama/tree/9c08538cc380f0c397cc8a793573cacdf35dcb44)                 | 18,178 | 未识别     |
| [waooAI/waoowaoo](https://github.com/waooAI/waoowaoo/tree/dfec20e32298ed675050329e4a41477024148399)                                   | 15,029 | 未识别     |
| [HKUDS/ViMax](https://github.com/HKUDS/ViMax/tree/01b4696ebb54805dc465f5f815f5ee87891909d8)                                           | 13,093 | MIT        |
| [Forget-C/Jellyfish](https://github.com/Forget-C/Jellyfish/tree/f85abf5bae79ab5bc17f2a2ea0d13b5e647e51ff)                             | 7,522  | Apache-2.0 |
| [dramaclaw/dramaclaw](https://github.com/dramaclaw/dramaclaw/tree/90fce6ce0c7885b8d960aa76c594d7811315225a)                           | 7,277  | 未识别     |
| [yi1108/printfilm](https://github.com/yi1108/printfilm/tree/82a8539fdc6db1dc27075f959d33e16158c0b4c2)                                 | 7,098  | MIT        |
| [ArcReel/ArcReel](https://github.com/ArcReel/ArcReel/tree/61960f9c232d2b151e329722606f851b705d4d1f)                                   | 7,014  | AGPL-3.0   |
| [xuanyustudio/LocalMiniDrama](https://github.com/xuanyustudio/LocalMiniDrama/tree/4dbe3cfefcae9e769f40a29af17f1d9ac37d75c8)           | 2,603  | MIT        |
| [shuyu-labs/BigBanana-AI-Director](https://github.com/shuyu-labs/BigBanana-AI-Director/tree/0766f7dac43f2de3fe2bee736c36ad0ae6cfbcd5) | 2,497  | 未识别     |
| [xhongc/ai_story](https://github.com/xhongc/ai_story/tree/7c804729978e7a2ccb7353e465f95f92de06238c)                                   | 2,168  | 未识别     |
| [HITsz-TMG/VideoClaw](https://github.com/HITsz-TMG/VideoClaw/tree/16c1ce0b553e30eff90ff1274e8a8a63c1d548a3)                           | 1,929  | MIT        |
| [shijue-aid/aid-studio](https://github.com/shijue-aid/aid-studio/tree/5db105530420f33f115cc83f70386517b126d41b)                       | 1,900  | MIT        |
| [Stonewuu/ai-fusion-video](https://github.com/Stonewuu/ai-fusion-video/tree/d8815facab5b1ea6fd784b800b5682497f3f2853)                 | 1,841  | MIT        |
| [LingGuoAI/LingGuo-Drama](https://github.com/LingGuoAI/LingGuo-Drama/tree/8a6924adf8142678919b4d9a08b9d60c49dcfbed)                   | 1,701  | 未识别     |
| [alibaba/lumenx](https://github.com/alibaba/lumenx/tree/f2a02e23171447c939e7d8e1386b24d17049bbf1)                                     | 1,529  | MIT        |

平台适合比较工作室入口、项目数据和端到端生产。若某个平台随附独立 Skill，须单独定位发行目录与许可，在当前项目环境中验证后再进入助手。BeefTV 和 Toonflow 的服务架构及委派链路见[前篇调研](16-影视Skill与MCP动态注册接入调研.md)。

[oct]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/4b3d4a048e608d755cfac3d3d16c7ed38d91d306/README.md
[now]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/README.md
[entries]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/data/skills.toml
[upmeta]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/data/meta.json
[criteria]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/CONTRIBUTING.md
[q1]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/evals/premises/001-open-brief.md
[q2]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/evals/premises/002-topic.md
[q3]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/evals/premises/003-skeleton.md
[eval1]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/evals/runs/001-open-brief/review.md
[eval2]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/evals/runs/002-topic/review.md
[eval3]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/evals/runs/003-skeleton/review.md
[evalguide]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/evals/README.md
[finder]: https://github.com/UnderleveledBuilder/awesome-short-drama-skills/blob/41b7a17876cb89c28c96858103e1e1bfe07cbff3/skills/short-drama-skill-finder/SKILL.md
[go]: https://github.com/StephenQiu30/glowloom/blob/59caff94888b2c3f18a19234502db095f1fb8e59/backend/internal/agent/adapter/postgres/skills.go
[node]: https://github.com/StephenQiu30/glowloom/blob/59caff94888b2c3f18a19234502db095f1fb8e59/agent/src/skills/loader.ts
[menu]: https://github.com/StephenQiu30/glowloom/blob/59caff94888b2c3f18a19234502db095f1fb8e59/agent/src/skills/catalog.ts
[domain]: https://github.com/StephenQiu30/glowloom/blob/59caff94888b2c3f18a19234502db095f1fb8e59/agent/src/skills/domains.ts
