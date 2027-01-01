package canvas_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

func cinemaFixture(t *testing.T) (domain.Document, domain.Node, domain.Node) {
	t.Helper()
	source := domain.Node{ID: uuid.New(), NodeType: "cinema_studio", NodeAction: "tool", Title: "相机 1", Config: domain.NodeConfig{CinemaKit: &prompt.CinemaKit{Version: 1, Camera: &prompt.CinemaCamera{Body: "现代数字", Lens: "自动", FocalLength: "35mm", Aperture: "自动"}}}}
	target := composerNode(t)
	edge := domain.Edge{ID: uuid.New(), SourceNodeID: source.ID, TargetNodeID: target.ID, EdgeType: "annotation", Binding: raw(`{"schemaVersion":1,"fromPortId":"camera","toPortId":"camera","purpose":"CINEMA_CAMERA","order":0,"binding":{"kind":"NODE_VALUE"}}`)}
	return domain.Document{ID: uuid.New(), ProjectID: uuid.New(), Nodes: []domain.Node{source, target}, Edges: []domain.Edge{edge}}, source, target
}
func TestCinemaKitFreezeAndUpstreamInvalidation(t *testing.T) {
	doc, source, target := cinemaFixture(t)
	if err := domain.ValidateGraph(doc); err != nil {
		t.Fatal(err)
	}
	input, err := domain.GenerationInput(doc, target)
	if err != nil || input.Composer.CinemaKit == nil || input.Composer.CinemaKit.Camera.FocalLength != "35mm" || len(input.Composer.CinemaKit.Sources) != 1 {
		t.Fatal(input, err)
	}
	compiled, err := input.Composer.Compile()
	if err != nil || !strings.Contains(compiled.Prompt, "焦距：35mm") {
		t.Fatal(compiled, err)
	}
	updated := *source.Config.CinemaKit
	camera := *updated.Camera
	camera.FocalLength = "85mm"
	updated.Camera = &camera
	before, _ := json.Marshal(map[string]any{"cinema_kit": source.Config.CinemaKit})
	value, _ := json.Marshal(map[string]any{"cinema_kit": updated})
	out, err := domain.ApplyOperations(doc, []domain.Operation{{Type: "set", NodeID: source.ID, Path: []string{"config", "cinema_kit"}, Expected: before, ExpectedExists: ptr(true), Value: value}})
	if err != nil || len(out.Inputs) != 1 || out.Inputs[0].NodeID != target.ID || out.Inputs[0].Revision != 2 || out.Inputs[0].Draft.Composer.CinemaKit.Camera.FocalLength != "85mm" {
		t.Fatal(out, err)
	}
	if out.Document.Nodes[1].Config.Draft.Composer.CinemaKit != nil {
		t.Fatal("derived settings overwritten user composer")
	}
}
func TestCinemaKitRejectsWrongTypeAndForgedChoice(t *testing.T) {
	doc, _, _ := cinemaFixture(t)
	doc.Nodes[1].NodeType = "video_generation"
	if err := domain.ValidateGraph(doc); err == nil {
		t.Fatal("camera connected to unsupported video")
	}
	doc, _, _ = cinemaFixture(t)
	doc.Nodes[0].Config.CinemaKit.Camera.Body = "unknown"
	if err := domain.ValidateGraph(doc); err == nil {
		t.Fatal("unknown camera admitted")
	}
	doc, _, _ = cinemaFixture(t)
	duplicate := doc.Edges[0]
	duplicate.ID = uuid.New()
	doc.Edges = append(doc.Edges, duplicate)
	if err := domain.ValidateGraph(doc); err == nil {
		t.Fatal("duplicate slot admitted")
	}
}

func TestCinemaKitEffectiveInputOwnsItsFrozenValues(t *testing.T) {
	doc, _, target := cinemaFixture(t)
	input, err := domain.GenerationInput(doc, target)
	if err != nil {
		t.Fatal(err)
	}
	doc.Nodes[0].Config.CinemaKit.Camera.FocalLength = "135mm"
	if input.Composer.CinemaKit.Camera.FocalLength != "35mm" {
		t.Fatal("frozen values alias mutable canvas config")
	}
}
func TestCinemaKitCompilerPreservesAuthoredDocumentAndRejectsInvalidTypedIntent(t *testing.T) {
	doc, _, target := cinemaFixture(t)
	input, err := domain.GenerationInput(doc, target)
	if err != nil {
		t.Fatal(err)
	}
	authored, _ := json.Marshal(input.Composer.Document)
	first, err := input.Composer.Compile()
	if err != nil {
		t.Fatal(err)
	}
	input.Composer.CinemaKit.Camera.FocalLength = "85mm"
	second, err := input.Composer.Compile()
	if err != nil {
		t.Fatal(err)
	}
	after, _ := json.Marshal(input.Composer.Document)
	if string(authored) != string(after) || first.Prompt == second.Prompt {
		t.Fatal("compiler rewrote authored document or omitted intent")
	}
	for _, kit := range []prompt.CinemaKit{
		{Version: 1, Motion: "迎面跟拍"},
		{Version: 1, Style: "复古对称美学"},
		{Version: 1, Palette: &prompt.CinemaPalette{Name: "自定义", Colors: []string{"#4B90E2", "#FFFFFF"}}},
	} {
		if err := kit.Validate(); err != nil {
			t.Fatal(err)
		}
		if !kit.Supports("video.generate") || kit.Supports("text.generate") || kit.Supports("audio.generate") {
			t.Fatal("wrong compiler capability", kit)
		}
	}
	for _, kit := range []prompt.CinemaKit{{Version: 2, Style: "复古对称美学"}, {Version: 1, Style: "unknown"}, {Version: 1, Motion: "unknown"}, {Version: 1, Palette: &prompt.CinemaPalette{Name: " ", Colors: []string{"#FFFFFF"}}}, {Version: 1, Palette: &prompt.CinemaPalette{Name: "A", Colors: []string{"#ffffff"}}}, {Version: 1, Palette: &prompt.CinemaPalette{Name: "A", Preset: "unknown", Colors: []string{"#FFFFFF"}}}} {
		if kit.Validate() == nil {
			t.Fatal("invalid intent accepted", kit)
		}
	}
}

func TestCinemaKitOmniReferenceCompilesVisualPresetsWithoutPreviewMedia(t *testing.T) {
	target := composerNode(t)
	target.NodeType = "video_generation"
	mode := "omni_reference"
	target.Config.Draft.Composer.Mode = &mode
	target.Config.Draft.Composer.Document.Content[0].Content = []prompt.Inline{{Type: "text", Text: "白色陶瓷杯"}}
	target.Config.CinemaKit = &prompt.CinemaKit{
		Version: 1,
		Palette: &prompt.CinemaPalette{Name: "自定义配色", Colors: []string{"#FFFFFF", "#112233"}},
		Style:   "复古对称美学",
		Motion:  "迎面跟拍",
	}
	doc := domain.Document{ID: uuid.New(), ProjectID: uuid.New(), Nodes: []domain.Node{target}}
	input, err := domain.GenerationInput(doc, target)
	if err != nil {
		t.Fatal(err)
	}
	compiled, err := input.Composer.Compile()
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"白色陶瓷杯", "#FFFFFF", "#112233", "复古对称美学", "迎面跟拍"} {
		if !strings.Contains(compiled.Prompt, want) {
			t.Fatalf("compiled prompt omitted %q", want)
		}
	}
	if *input.Composer.Mode != mode || len(compiled.Media) != 0 || len(input.Composer.References) != 0 || target.Config.Draft.Composer.CinemaKit != nil {
		t.Fatal("visual presets changed mode, introduced preview media, or rewrote the authored draft")
	}
	target.Config.CinemaKit.Palette.Colors[0] = "#000000"
	if input.Composer.CinemaKit.Palette.Colors[0] != "#FFFFFF" {
		t.Fatal("compiled input did not freeze the selected palette")
	}
}

func TestParsedImageSettingsOnlyAffectGeneration(t *testing.T) {
	d := prompt.NewTextDraft("腕表")
	d.Params = map[string]any{"size": "1K"}
	values := map[string]json.RawMessage{"assetEvidence": raw(`"原句"`), "assetStyle": raw(`{"name":"电影","prompt_fragment":"自然光"}`), "assetRatio": raw(`"9:16"`)}
	n := domain.Node{NodeType: domain.NodeTypeImage, Config: domain.NodeConfig{Editor: &domain.EditorConfig{Parameters: &domain.EditorParameters{Values: values}}, Draft: &domain.Draft{Composer: &d}}}
	input, err := domain.GenerationInput(domain.Document{}, n)
	if err != nil || len(input.Composer.Document.Content) != 2 || len(d.Document.Content) != 1 {
		t.Fatalf("style/ratio snapshot %v %v", input, err)
	}
	text := input.Composer.Document.Content[1].Content[0].Text
	if !strings.Contains(text, "9:16") || !strings.Contains(text, "自然光") || strings.Contains(text, "原句") {
		t.Fatal(text)
	}
	delete(values, "assetStyle")
	d.Params["size"] = "3840x2160"
	input, err = domain.GenerationInput(domain.Document{}, n)
	if err != nil || len(input.Composer.Document.Content) != 1 {
		t.Fatal("removed style or old ratio was retained")
	}
}
