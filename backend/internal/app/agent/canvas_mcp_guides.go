package agent

import "strings"

var canvasMCPGuideTopics = map[string]string{
	"quickstart": `# Glowloom Canvas MCP 快速指南

你已通过 MCP 连接到当前项目画布（支持自由画布与短剧工作室主画布自动同步）。
画布改动无需用户手动确认，写入后立即通过 Yjs 实时同步到浏览器并自动聚焦。

## 推荐工作流
1. **先读图**：调用 ` + "`canvas_inspect`" + `（可省略 ` + "`canvas_id`" + ` 自动定位当前会话或项目主画布）获取 ` + "`canvas_id`" + `、` + "`revision`" + ` 与现有节点分布。
2. **声明式创建**：调用 ` + "`canvas_create_scene`" + ` 一次性创建分组、卡片、便签、媒体节点与连线。
3. **自动修复**：若服务端返回结构化校验 ` + "`errors`" + `，逐条修正后重调 ` + "`canvas_create_scene`" + `。
4. **增量修改 / 清理**：对已有节点使用 ` + "`canvas_patch_nodes`" + ` 或 ` + "`canvas_delete_elements`" + `（需传 ` + "`expected_revision`" + `）。

## 最小示例
` + "```json" + `
{
  "placement": "auto_right",
  "layout": "flow_horizontal",
  "nodes": [
    { "ref": "act1", "kind": "group", "title": "第一幕 · 开场冲突" },
    { "ref": "s1", "kind": "text", "title": "场次 1：雨夜重逢", "text": "**场景**：雨夜巷口\n\n女主在转角撞见失踪三年的男主。", "parent_ref": "act1" },
    { "ref": "s2", "kind": "text", "title": "场次 2：反转对峙", "text": "男主掏出旧怀表，揭示真正身份。", "parent_ref": "act1" },
    { "ref": "tip1", "kind": "sticky_note", "title": "导演提示", "text": "前 3 秒必须用近景强钩子切入", "color": "yellow", "parent_ref": "act1" }
  ],
  "edges": [
    { "from": "s1", "to": "s2" }
  ]
}
` + "```" + `

## 核心硬性规则
- 单次 ` + "`create_scene`" + ` 限制最多 **60 个节点**，且 **节点数 + 连线数 <= 100**。
- **便签（` + "`sticky_note`" + `）不可参与连线**；如需连线请改用 ` + "`kind: \"text\"`" + `。
- 引用正式素材的媒体节点（` + "`image`" + ` / ` + "`video`" + ` / ` + "`audio`" + `）必须传入当前项目已存在的 ` + "`media_asset_id`" + `（先调 ` + "`media_list`" + ` 获取），禁止编造 ID 或 URL。
- 按需读取更多专题：` + "`nodes`" + `、` + "`layout`" + `、` + "`grouping`" + `、` + "`edges`" + `、` + "`media`" + `。`,

	"nodes": `# 画布节点类型规范（nodes）

| kind | 用途 | 必填字段 | 可选字段 |
| :--- | :--- | :--- | :--- |
| ` + "`text`" + ` | 剧本拆解、场次脚本、人物卡、分镜说明、方案卡片 | ` + "`ref`, `title`, `text`" + ` | ` + "`format` (`markdown`/`plain`), `parent_ref`, `width`, `height`" + ` |
| ` + "`sticky_note`" + ` | 导演批注、节奏提醒、审校便签（最长 2000 字） | ` + "`ref`, `title`, `text`" + ` | ` + "`color` (`neutral`/`cyan`/`indigo`/`purple`/`orange`/`yellow`), `font_size` (`auto`/`small`/`body`/`title`/`large`), `parent_ref`" + ` |
| ` + "`group`" + ` | 分组看板容器（按分集、场次、人物阵营、资产分类包裹子节点） | ` + "`ref`, `title`" + ` | ` + "`parent_ref`" + `（支持嵌套，禁止成环） |
| ` + "`image`" + ` / ` + "`video`" + ` / ` + "`audio`" + ` | 引用当前项目正式媒体资产 | ` + "`ref`, `title`, `media_asset_id`" + ` | ` + "`parent_ref`, `width`, `height`" + ` |

- ` + "`ref`" + `：仅限本批内唯一短标识（` + "`^[a-zA-Z0-9_-]{1,48}$`" + `），用于 ` + "`parent_ref`" + ` 与 ` + "`edges`" + ` 引用；服务端自动映射为确定性 UUID。
- ` + "`title`" + `：1~128 字符，简短清晰；长正文放 ` + "`text`" + `（` + "`text`" + ` 节点上限 10000 字，建议单卡不超过 1200 字以利阅读）。`,

	"layout": `# 自动布局与摆放策略（layout）

无需手算像素坐标，服务端默认自动防重叠排版：

- ` + "`placement`" + `（相对已有画布内容的摆放区）：
  - ` + "`auto_right`" + `（默认）：放在现有所有节点最右侧 + 120px 空白区，不覆盖创作者已有内容。
  - ` + "`auto_below`" + `：放在现有最底部 + 120px 空白区。
  - ` + "`origin`" + `：优先从 (80, 80) 起排，已有内容挡住时向下寻找第一个空位。
- ` + "`layout`" + `（本批元素排列方式）：
  - ` + "`grid`" + `（默认）按列对齐，卡片间距 60，每行高度取该行最高卡片。` + "`columns`" + ` 可设为 1~6，默认 3。向已有分组内追加且未指定列数时，会尝试减少列数。
  - ` + "`flow_horizontal`" + `：按 ` + "`edges`" + ` 从左到右分层排布，适合剧情走向、三幕结构、制作流水线。并行分支按上游位置排序，较短的层居中。
  - ` + "`flow_vertical`" + `：按 ` + "`edges`" + ` 从上到下分层排布，适合层级树、因果链。并行分支按上游位置排序，较短的层居中。
  - ` + "`manual`" + `：使用节点上显式指定的 ` + "`x`" + ` / ` + "`y`" + `，保留原始坐标。与本批或已有卡片重叠时会给出告警。`,

	"grouping": `# 分组容器规范（grouping）

- 先在 ` + "`nodes`" + ` 中声明 ` + "`kind: \"group\"`" + `，再让子节点通过 ` + "`parent_ref`" + ` 指向该 ` + "`group`" + ` 的 ` + "`ref`" + `（或指向画布上已有 ` + "`group`" + ` 的 ` + "`node_id`" + `）。
- 跨组连线决定分组的排列顺序。水平流或垂直流没有连线时，按声明顺序排列。
- 服务端先排布每个新分组内部的子节点，再自动反算并撑大 ` + "`group`" + ` 的宽高（含内边距与顶栏留白），保证子节点完全落在容器内部且 ` + "`z_index`" + ` 层次正确。
- 向已有分组追加时保留原有尺寸和成员位置。如收到 group_space_exhausted，请减少列数或另建分组。
- 禁止将 ` + "`parent_ref`" + ` 指向非 ` + "`group`" + ` 节点，也禁止父子循环嵌套。`,

	"edges": `# 节点连线规范（edges）

- ` + "`edges`" + ` 中每条边格式为 ` + "`{\"from\": \"ref_or_uuid\", \"to\": \"ref_or_uuid\"}`" + `。
- ` + "`from`" + ` 与 ` + "`to`" + ` 既可以引用同批新建节点的 ` + "`ref`" + `，也可以引用画布上已有节点的 ` + "`node_id`" + `。
- 限制：
  1. 禁止自环（` + "`from == to`" + `）；
  2. 禁止重复边；
  3. **禁止连接 ` + "`sticky_note`" + `（便签）节点**，连接关系应画在 ` + "`text`" + ` / ` + "`group`" + ` / 媒体节点之间。`,

	"media": `# 项目媒体节点引用规范（media）

- 展示正式素材时，画布上的 ` + "`image`" + `、` + "`video`" + `、` + "`audio`" + ` 节点只能引用当前项目已授权的正式资产 ` + "`media_asset_id`" + `。
- 新建图片草稿时，在 image 上用 prompt_ref 指向一个非空文本节点的 ref 或 UUID，并用 edges 从该文本连到图片。不能再传 media_asset_id 或 text。草稿可以编辑，生图须另行报价并由创作者确认。
- 如需把项目已有图片/视频/音频摆上画布展示：
  1. 先调用 ` + "`media_list`" + ` 获取资产 ` + "`id`" + ` 与 ` + "`kind`" + `；
  2. 再在 ` + "`canvas_create_scene`" + ` 中设置对应的 ` + "`kind`" + ` 与 ` + "`media_asset_id`" + `。
- 切勿填写外部 HTTP URL 或虚构 UUID，否则服务端预校验会直接拦截并返回错误。`,
}

var canvasMCPGuideOrder = []string{"quickstart", "nodes", "layout", "grouping", "edges", "media"}

func renderCanvasMCPGuide(topics []string) map[string]any {
	selected := topics
	if len(selected) == 0 {
		selected = []string{"quickstart"}
	}
	seen := map[string]bool{}
	sections := make([]string, 0, len(selected))
	resolved := make([]string, 0, len(selected))
	unknown := make([]string, 0)
	for _, raw := range selected {
		topic := strings.ToLower(strings.TrimSpace(raw))
		if topic == "" || seen[topic] {
			continue
		}
		seen[topic] = true
		body, ok := canvasMCPGuideTopics[topic]
		if !ok {
			unknown = append(unknown, raw)
			continue
		}
		resolved = append(resolved, topic)
		sections = append(sections, body)
	}
	if len(sections) == 0 {
		resolved = []string{"quickstart"}
		sections = []string{canvasMCPGuideTopics["quickstart"]}
	}
	result := map[string]any{
		"topics":           resolved,
		"available_topics": canvasMCPGuideOrder,
		"guide":            strings.Join(sections, "\n\n---\n\n"),
	}
	if len(unknown) > 0 {
		result["unknown_topics"] = unknown
	}
	return result
}
