package bible

import (
	"encoding/json"
	"strings"

	setting "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	scriptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// VisualDraft creates editable image intent, never a generation request. A
// verified setting and an explicitly requested canvas draft share this layout.
func VisualDraft(kind, name, evidence, body string) (graph.NodeConfig, float64, float64) {
	raw, _ := json.Marshal(strings.TrimSpace(evidence))
	values := map[string]json.RawMessage{"assetEvidence": raw}
	w, h := 430.0, 242.0
	switch kind {
	case "character":
		w, h = 480, 416
		values["drama"] = json.RawMessage(`{"version":1,"kind":"character","casting":{},"wardrobe":{},"view":""}`)
	case "scene":
		w, h = 400, 468
		values["drama"] = json.RawMessage(`{"version":1,"kind":"scene"}`)
	}
	if body = strings.TrimSpace(body); body == "" {
		body = VisualFallback(kind, name)
	}
	composer := prompt.NewTextDraft(body)
	return graph.NodeConfig{
		Draft:  &graph.Draft{Composer: &composer},
		Editor: &graph.EditorConfig{SchemaVersion: 1, Parameters: &graph.EditorParameters{Mode: "GENERATE", Values: values}},
	}, w, h
}

// A library entry with separate evidence and visual intent is opened once as
// an image. Keep older subject-only assets and attached media on their old path.
func libraryVisual(v setting.Version) *graph.Node {
	var kind, evidence, body string
	switch {
	case v.Character != nil:
		kind, evidence, body = "character", v.Character.Description, v.Character.Definition.MultiViewPrompt
	case v.Location != nil:
		kind, evidence, body = "scene", v.Location.Description, v.Location.Prompt
	case v.Prop != nil:
		kind, evidence, body = "prop", v.Prop.Description, v.Prop.Prompt
	}
	if strings.TrimSpace(evidence) == "" || strings.TrimSpace(body) == "" {
		return nil
	}
	cfg, w, h := VisualDraft(kind, v.Name(), evidence, body)
	key, _ := json.Marshal(v.EntryID)
	cfg.Editor.Parameters.Values["libraryEntryId"] = key
	return &graph.Node{ID: v.EntryID, Title: v.Name(), NodeType: graph.NodeTypeImage, NodeAction: graph.NodeActionResource, Config: cfg, Width: &w, Height: &h}
}

// VisualFallback supplies a draft for source-only supplements. Do not turn dialogue,
// attribution guesses or review instructions into image instructions.
func VisualFallback(kind, name string) string {
	name = strings.TrimSpace(name)
	switch kind {
	case "character":
		return name + " 的角色设定图。纯白无缝背景，柔和均匀布光。四栏分开排列。第一栏头肩正面特写，清楚呈现发际、眉眼、鼻唇轮廓和领口。第二栏正面全身，自然站立，双手放松，露出衣襟、腰线和鞋面。第三栏严格九十度侧面，清楚呈现额鼻下颌轮廓、耳后发束、衣物侧缝和鞋跟。第四栏正背面全身，展现后脑发流、后领、肩背裁片、衣摆与鞋后跟。后三栏头顶与脚底等高对齐。四个视角保持同一面容、体态、衣料层次和配饰。无文字、边框或水印。"
	case "scene":
		return name + " 的无人环境空镜。平视广角，前景保留局部边缘引导视线，中景清晰交代活动区域和通行路径，远景呈现空间边界。透视连续，主光方向统一，以材质反光和阴影区分纵深。无人物、标注或水印。"
	default:
		view := "略俯视的四分之三角度，清晰展示正侧面、部件连接、边缘和材质纹理。"
		lower := strings.ToLower(name)
		switch {
		case strings.Contains(lower, "玩具") || strings.Contains(lower, "toy "):
			view = "桌面近摄表现玩具尺度，完整展示缩小的轮廓、拼装接缝与边角细节。"
		case strings.Contains(lower, "腕表") || strings.Contains(lower, "手表") || strings.HasSuffix(lower, "watch"):
			finish := "金属"
			if strings.Contains(lower, "gold") || strings.Contains(lower, "金色") || strings.Contains(lower, "黄金") {
				finish = "金色金属"
			}
			view = "以腕间佩戴尺度展现一枚完整手表，略俯视的四分之三角度，表盘朝向镜头，右侧表冠与壳体厚度同时可见。" +
				finish + "表壳沿外缘收出窄倒角，正面细拉丝与抛光边缘形成明暗变化。透明表镜下，深色表盘衬出纤细指针和立体刻度，表冠侧缘有细密防滑纹。表耳下方露出连接轴，表带沿手腕弧度向后弯折，末端表扣闭合。沿表镜边缘保留一道柔和反光，避免遮住盘面。"
		case strings.Contains(lower, "腕") || strings.Contains(lower, "watch") || strings.Contains(lower, "wrist"):
			view = "腕带向后自然弯曲，正面略向镜头侧倾，露出外壳厚度、侧边控制件和连接处。窄幅高光勾勒轮廓，避免反光遮挡正面。"
		case strings.Contains(lower, "飞车") || strings.Contains(lower, "飞船") || strings.Contains(lower, " car") || strings.Contains(lower, "ship"):
			view = "从前侧低机位展示完整载具外观，前后端均入画，清晰交代舱体比例、侧面轮廓和结构接缝。"
		}
		return name + " 的单件道具设定图。" + view + "主体居中，四周留白，中性无缝背景，柔和侧光与自然接触阴影。无人物、手、文字或水印。"
	}
}

// ApplyVisualContext uses a wide layout for turnarounds and scenes. Props
// follow the active project. Only supplied episode identities become labels.
func ApplyVisualContext(config graph.NodeConfig, ratio string, episodes []scriptdomain.Episode, style json.RawMessage) {
	values := config.Editor.Parameters.Values
	if len(style) > 0 {
		values["assetStyle"] = style
	}
	if raw, ok := values["drama"]; ok {
		ratio = "16:9"
		var data map[string]json.RawMessage
		if len(episodes) > 0 && json.Unmarshal(raw, &data) == nil && data != nil {
			labels := make([]map[string]any, 0, len(episodes))
			for _, ep := range episodes {
				labels = append(labels, map[string]any{"id": ep.ID, "number": ep.SeqNo})
			}
			data["episodes"], _ = json.Marshal(labels)
			values["drama"], _ = json.Marshal(data)
		}
	}
	values["assetRatio"], _ = json.Marshal(ratio)
}
