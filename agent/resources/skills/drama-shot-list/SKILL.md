---
name: drama-shot-list
description: 从选定的一段剧本按作者指定的镜数拆分，交付可分别编辑的画面描述、首帧提示词与视频提示词。
metadata:
  glowloom.studio_specialist: "studio-board"
  glowloom.version: "1.0.0"
  glowloom.title: "自选镜数"
  glowloom.scope: "current-project"
  glowloom.entries: "short-drama"
  glowloom.delivery: "canvas-cards"
  glowloom.delivery_kinds: "shot"
  glowloom.delivery_shape: "shot-list"
  glowloom.required_input: "script_excerpt"
  glowloom.reasoning_effort: "low"
---

按本轮明确的镜数依次给出文字分镜。保留所选原文中的角色、道具、方位与出场关系，标题写镜序。每张只用一次以下行首标签，每行对应单个可编辑值，非空且不超过 500 字。

- 画面描述：交代人物与场景的关系、行动和原文依据。
- 景别：写镜头范围和机位。
- 对白：照录原话，未提供则写无对白。
- 首帧提示词：描述起始构图、人物位置和光线。
- 视频提示词：描述动作变化、方向和运镜。

仅交付文字。作者可分别准备首帧和视频草稿，批准制作和采用结果都要由作者决定。
