package agent

import (
	"context"
	"encoding/json"

	"strings"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// Asset evidence belongs to the review flow, never to the model input.
func visualDraft(card draftCard, frame *canvasBox) graph.NodeConfig {
	evidence, body, _ := strings.Cut(strings.TrimSpace(card.Text), "【生图建议】")
	if strings.TrimSpace(evidence) == "" {
		evidence = card.Title
	}
	raw, _ := json.Marshal(strings.TrimSpace(evidence))
	values := map[string]json.RawMessage{"assetEvidence": raw}
	switch card.Kind {
	case "character":
		frame.w, frame.h = 480, 416
		values["drama"] = json.RawMessage(`{"version":1,"kind":"character","casting":{},"wardrobe":{},"view":""}`)
	case "scene":
		frame.w, frame.h = 400, 468
		values["drama"] = json.RawMessage(`{"version":1,"kind":"scene"}`)
	default:
		frame.w, frame.h = 430, 242
	}
	body = strings.TrimSpace(body)
	if body == "" {
		body = visualFallback(card)
	}
	composer := prompt.NewTextDraft(body)
	return graph.NodeConfig{Draft: &graph.Draft{Composer: &composer}, Editor: &graph.EditorConfig{SchemaVersion: 1, Parameters: &graph.EditorParameters{Mode: "GENERATE", Values: values}}}
}

// Source-only supplements have no authored prompt. Do not turn dialogue,
// attribution guesses or review instructions into image instructions.
func visualFallback(card draftCard) string {
	name := strings.TrimSpace(card.Title)
	switch card.Kind {
	case "character":
		return name + " 的角色设定图。纯白无缝背景，柔和均匀布光。左侧为头肩特写，清楚呈现五官、发型和衣领。右侧依次为正面、严格侧面、背面的全身三视图，头顶与脚底等高对齐，四肢自然放松。四个视角保持同一面容、体态、衣料层次和配饰。无文字、边框或水印。"
	case "scene":
		return name + " 的无人环境空镜。平视广角，前景保留局部边缘引导视线，中景清晰交代活动区域和通行路径，远景呈现空间边界。透视连续，主光方向统一，以材质反光和阴影区分纵深。无人物、标注或水印。"
	default:
		view := "略俯视的四分之三角度，清晰展示正侧面、部件连接、边缘和材质纹理。"
		lower := strings.ToLower(name)
		switch {
		case strings.Contains(lower, "玩具") || strings.Contains(lower, "toy "):
			view = "桌面近摄表现玩具尺度，完整展示缩小的轮廓、拼装接缝与边角细节。"
		case strings.Contains(lower, "腕") || strings.Contains(lower, "watch") || strings.Contains(lower, "wrist"):
			view = "腕带向后自然弯曲，正面略向镜头侧倾，露出外壳厚度、侧边控制件和连接处。窄幅高光勾勒轮廓，避免反光遮挡正面。"
		case strings.Contains(lower, "飞车") || strings.Contains(lower, "飞船") || strings.Contains(lower, " car") || strings.Contains(lower, "ship"):
			view = "从前侧低机位展示完整载具外观，前后端均入画，清晰交代舱体比例、侧面轮廓和结构接缝。"
		}
		return name + " 的单件道具设定图。" + view + "主体居中，四周留白，中性无缝背景，柔和侧光与自然接触阴影。无人物、手、文字或水印。"
	}
}

func draftContent(command uuid.UUID, n graph.Node) (string, string) {
	if n.NodeType != graph.NodeTypeImage {
		return "", episodeShotDigest(command, n)
	}
	c := n.Config
	if c.Editor == nil || c.Editor.Parameters == nil || c.Draft == nil || c.Draft.Composer == nil {
		return "", ""
	}
	var evidence string
	if json.Unmarshal(c.Editor.Parameters.Values["assetEvidence"], &evidence) != nil || strings.TrimSpace(evidence) == "" {
		return "", ""
	}
	return evidence, domain.ContentHash([]any{command, n.ID, evidence, c.Draft.Composer})
}

// Use the confirmed split rather than parsing episode labels out of LLM text.
func (b *Boundary) bindVisualContext(ctx context.Context, scope domain.Scope, pin *scriptExcerptPin, ops []graph.Operation) error {
	if pin == nil {
		return nil
	}
	var images []*graph.Node
	for _, op := range ops {
		if op.Node != nil && op.Node.NodeType == graph.NodeTypeImage {
			images = append(images, op.Node)
		}
	}
	if len(images) == 0 {
		return nil
	}
	ratio, err := workspacepg.ReadProjectAspectRatio(ctx, b.db, scope.ProjectID, false)
	if err != nil {
		return businessError(err)
	}
	style, err := workspacepg.ProjectImageStyle(ctx, b.db, app.Principal(scope), scope.ProjectID)
	if err != nil {
		return businessError(err)
	}
	view, err := sourceStore(b.db).Episodes(ctx, scriptwire.Actor(app.Principal(scope)), scope.ProjectID, pin.VersionID)
	if err != nil {
		return businessError(err)
	}
	var episode json.RawMessage
	if split := view.Head.ConfirmedSetID; split != nil && view.VersionID == pin.VersionID {
		id := episodeForSpan(scope.ProjectID, *split, *pin, view.Episodes)
		for _, ep := range view.Episodes {
			if id != uuid.Nil && id == ep.ID {
				episode, _ = json.Marshal([]map[string]any{{"id": ep.ID, "number": ep.SeqNo}})
				break
			}
		}
	}
	for _, node := range images {
		applyVisualContext(node.Config, ratio, episode)
		if len(style) > 0 {
			node.Config.Editor.Parameters.Values["assetStyle"] = style
		}
	}
	return nil
}

func applyVisualContext(config graph.NodeConfig, ratio string, episode json.RawMessage) {
	values := config.Editor.Parameters.Values
	if raw, ok := values["drama"]; ok {
		ratio = "16:9"
		var data map[string]json.RawMessage
		if len(episode) > 0 && json.Unmarshal(raw, &data) == nil && data != nil {
			data["episodes"] = episode
			values["drama"], _ = json.Marshal(data)
		}
	}
	values["assetRatio"], _ = json.Marshal(ratio)
}
