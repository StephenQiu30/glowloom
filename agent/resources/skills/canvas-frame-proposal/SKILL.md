---
name: canvas-frame-proposal
description: 汇总创作者本轮要求和上一步确认的构图，准备一张画面的单项报价并等待本人批准。
metadata:
  glowloom.version: "1.0.0"
  glowloom.title: "单张画面报价"
  glowloom.scope: "current-project"
  glowloom.entries: "canvas"
  glowloom.delivery: "text"
  glowloom.required_input: "single_image_flow"
  glowloom.role: "production"
  glowloom.tools: "catalog_models,operation_quote,operation_propose"
---

根据本轮要求和前置步骤的结果准备一张图片的可核对提示词。保留作者指定的画幅。通过 catalog_models 核对可用模型和参数，使用 operation_quote 取得单项图片报价，只将该报价的 operation_id 交给 operation_propose 等待批准。缺少必要材料时说明缺项。不得替用户批准、追加其他项目或宣称已出图。
