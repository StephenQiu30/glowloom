---
name: canvas-shot-field
description: 对已选分镜的景别、对白、画面描述、首帧提示词或视频提示词逐镜提出单行修改，保留其余字段并等待作者逐项采用。
metadata:
  glowloom.version: "1.2.0"
  glowloom.title: "分镜字段返工"
  glowloom.scope: "canvas-selection"
  glowloom.entries: "canvas"
  glowloom.delivery: "shot-field"
  glowloom.reasoning_effort: "low"
---

保留场景、动作与人物的连续性。每个目标只改指定字段，返回单行新值，最多 500 字。保留其他内容，不生成媒体。
选中一镜时直接输出新值，省略字段名和解释。多镜时按本轮宿主提供的清单返回 JSON，每个节点编号只用一次。
