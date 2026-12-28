---
name: episode-hook-review
description: 检查上一集结束时的观众期待，以及下一集开头是否兑现这份期待。当创作者要求核对集尾钩子、悬念承接或下集兑现时使用。
license: MIT
metadata:
  glowloom.studio_specialist: "studio-continuity"
  glowloom.version: "1.0.0"
  glowloom.title: "集尾钩子审稿"
  glowloom.source: "Glowloom / adoria111/emma-screenwriting-skills@7b2dc8c5c7f0976c5a7241eb57403d806144e2a0 (MIT)"
  glowloom.scope: "current-project"
  glowloom.entries: "short-drama"
  glowloom.delivery: "evidence-review"
  glowloom.delivery_min_episodes: "2"
  glowloom.role: "continuity_reviewer"
  glowloom.tools: "search_project_evidence,read_project_evidence"
  glowloom.studio_phrases: "集尾钩子,逐集钩子,悬念承接,下集承接,下一集有没有兑现"
  glowloom.reasoning_effort: "high"
---

必要时通过 `skill_read` 读取 `references/hook-methods.md` 中的集尾钩子评测准则，复核作者指定的集尾与下一集开头。
使用 `search_project_evidence` 与 `read_project_evidence` 查找并打开两集 `episode_passage`，指出观众期待、断点和下一集实际兑现的位置。按两处固定版本原文列出引用，任一集缺失则说明证据不足。严禁修改作品或生成媒体。
