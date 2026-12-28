---
name: material-check
description: 独立核查本轮素材说明，可读取当前项目的画布补充佐证并指出吻合、矛盾与缺证之处。
metadata:
  glowloom.studio_specialist: "studio-delivery"
  glowloom.version: "1.0.0"
  glowloom.title: "素材说明核查"
  glowloom.scope: "current-project"
  glowloom.entries: "chat,canvas"
  glowloom.delivery: "text"
  glowloom.role: "continuity_reviewer"
  glowloom.tools: "canvas_get"
  glowloom.tools_optional: "canvas_get"
  glowloom.reasoning_effort: "medium"
---

比对素材说明与当前可见证据（已绑定画布的会话可通过 `canvas_get` 读取当前画布），逐条指出吻合、矛盾或缺证之处，将判断与引用位置一并返回主助手。严禁改动画布、生成素材或查询其他项目。
