---
name: episode-continuity-review
description: 核查两集或多集之间的人物状态、持物与剧情承接，引用正式分集正文。当创作者要求跨集审稿、核对跨集连戏或检查道具/角色前后一致性时使用。
license: MIT
metadata:
  glowloom.studio_specialist: "studio-continuity"
  glowloom.version: "1.0.0"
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
每条有据支持或存在矛盾的判断都列出至少两集的引用。单侧没写、找不到分集或未说明转移时列证据不足，禁止将推测填作事实。严禁修改作品或生成媒体。
