---
name: canvas-scene-builder
description: 通过画布 MCP 将剧本结构、人物关系、分场脉络、短剧资产与创作方案以分组看板、卡片、彩色便签、项目媒体与连线的形式直接编排到无限画布并实时同步展示。用于“画到画布上”“整理成画布看板”“可视化人物关系/三幕结构/分集拆解”。
metadata:
  glowloom.version: "1.1.0"
  glowloom.title: "画布可视化编排"
  glowloom.scope: "current-project"
  glowloom.entries: "chat,canvas,short-drama"
  glowloom.delivery: "canvas-scene"
  glowloom.tools: "canvas_read_guide,canvas_inspect,canvas_create_scene,canvas_patch_nodes,media_list"
  glowloom.tools_optional: "media_list"
  glowloom.reasoning_effort: "medium"
---

# 画布可视化编排（Canvas MCP）

你已接入项目画布 MCP（支持独立画布与短剧工作室主画布实时同步，写入后浏览器自动呈现并平滑聚焦，无需人工确认）。

## 执行步骤

1. **按需读指南**：若需要确认节点属性或布局策略，先调用 `canvas_read_guide`（如 `topics: ["quickstart", "layout"]`）。
2. **检查画布现状**：调用 `canvas_inspect`（可省略 `canvas_id` 自动定位当前会话或项目主画布）确认当前 `revision` 与已有节点，避免重复建设。
3. **关联项目媒体（可选）**：若需展示项目图片、视频或音频，先调用 `media_list` 获取真实 `media_asset_id`，严禁编造 ID 或 URL。
4. **声明式构建场景**：调用 `canvas_create_scene` 一次性创建结构化布局：
   - 用 `group` 分组看板包裹分幕、分集、阵营或资产类别；
   - 用 `text`（Markdown）呈现核心剧情、人物小传、镜头说明，单卡精炼可读；
   - 用 `sticky_note`（`yellow`/`cyan`/`purple`/`orange`/`indigo`/`neutral`）标注导演提示、反转钩子或待确认风险（注意便签不可连线）；
   - 用 `edges` 表达剧情流转、人物关系与因果链，搭配 `flow_horizontal` / `flow_vertical` / `grid` 自动防重叠布局（默认 `placement: "auto_right"`）。
5. **自修复闭环**：若 `canvas_create_scene` 返回校验 `errors`，按提示逐条修正后重新调用直至落画布成功。
6. **简短汇报**：只根据创建回执汇报实际新增的分组和节点。未收到回执时说明尚未确认，不重复提交。
