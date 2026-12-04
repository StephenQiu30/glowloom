package agent

import (
	"encoding/json"
	"testing"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

func TestReferencedNodeText(t *testing.T) {
	draft := prompt.NewTextDraft("参照这段对白")
	for _, tc := range []struct {
		name   string
		config canvas.NodeConfig
		want   string
	}{
		{"便签正文", canvas.NodeConfig{Editor: &canvas.EditorConfig{Document: json.RawMessage(`{"schemaVersion":1,"content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"拍摄要点"},{"type":"hardBreak"},{"type":"text","text":"保留环境声"}]},{"type":"paragraph","content":[{"type":"text","text":"日落"}]}]}}`)}}, "拍摄要点\n保留环境声\n日落"},
		{"生成节点草稿", canvas.NodeConfig{Draft: &canvas.Draft{Composer: &draft}}, "参照这段对白"},
		{"已有生成参数", canvas.NodeConfig{Generation: &canvas.GenerationConfig{Prompt: "夜景"}}, "夜景"},
		{"空媒体节点", canvas.NodeConfig{}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := selectedNodeText(canvas.Node{Config: tc.config}); got != tc.want {
				t.Errorf("selectedNodeText() = %q, want %q", got, tc.want)
			}
		})
	}
}
