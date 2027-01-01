---
name: episode-continuity-review
description: 核查两集或多集之间的人物状态、持物与剧情承接，引用正式分集正文。当创作者要求跨集审稿、核对跨集连戏或检查道具/角色前后一致性时使用。
license: MIT
metadata:
  glowloom.studio_specialist: "studio-continuity"
  glowloom.version: "1.0.3"
  glowloom.title: "跨集审稿"
  glowloom.source: "Glowloom / zenstory-ai/drama-skills@028d8698c5ce18d66dba4d6e975fa82fb294869e (MIT)"
  glowloom.scope: "current-project"
  glowloom.entries: "short-drama"
  glowloom.delivery: "evidence-review"
  glowloom.delivery_min_episodes: "2"
  glowloom.role: "continuity_reviewer"
  glowloom.tools: "search_project_evidence,read_project_evidence"
  glowloom.studio_phrases: "跨集审稿,跨集连戏,跨集一致性,跨集连续性,道具是否一致,前后是否一致,角色和道具连戏,核对两集,跨集核查"
  glowloom.reasoning_effort: "high"
---

按连戏准则（必要时通过 `skill_read` 读取同包 `references/` 下的专项评分标准，如 `references/rubric-story-script.md`、`references/rubric-assets-prompts.md`）检查指定集数。
用 `search_project_evidence` 查集名、人物或道具，区分同名实体；用 `read_project_evidence` 分别打开相关集的 `episode_passage` 正文。
每条有据支持或存在矛盾的判断都列出至少两集的引用。人名和引文须来自本项所引用的段落。作者要求逐字引用，或判断两集均有某一情节时，分别在判断中写第N集「原文短句」与第M集「原文短句」，用实际集号和原稿中的连续短句。单侧没写、找不到分集或未说明转移时列证据不足，禁止将推测填作事实。严禁修改作品或生成媒体。

逐条检查引用。按正文所属的分集分组，同集多段仍算一集。把两集的共同问题写成同一项，说明前后的行为、对象和差异。若用户还问单集事实，用证据不足项列出该集直接可见的事实与未覆盖的另一侧。通读连续范围内的每一集。未读的中间集、未查到的人工核对记录不能否定正文中的事实。若宿主已提供分集读取清单，由系统展示实际范围和关系核对进度。判断只写剧情，用原文拼写，区分剧情中的归属称谓和实际操作者。不得把缺口摘要、逐集列表或处理状态另加到约定的交付字段之外。
