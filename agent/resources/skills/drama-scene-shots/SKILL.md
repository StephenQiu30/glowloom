---
name: drama-scene-shots
description: 从所选一场剧本生成三张有序的可编辑文字分镜卡片。当创作者要求将一场戏拆成三张分镜时使用。
metadata:
  glowloom.studio_specialist: "studio-board"
  glowloom.version: "1.1.0"
  glowloom.role: "production"
  glowloom.title: "一场三镜"
  glowloom.scope: "current-project"
  glowloom.entries: "short-drama,canvas"
  glowloom.delivery: "canvas-cards"
  glowloom.delivery_kinds: "shot"
  glowloom.delivery_count: "3"
  glowloom.reasoning_effort: "medium"
---

按宿主提供的 JSON 镜头字段依次输出三个镜头，标题标明镜序。description 说明角色、场景、动作、道具与方位，source 给原文短句。动作与对白不重复，每个字段单行，多个说话人的原句用空格分开。按实际对白长度设计时长，英文每秒最多约 3 词、中文每秒约 5 字。无对白填“无”。不生成媒体、不采用素材、不修改已确认镜头。
