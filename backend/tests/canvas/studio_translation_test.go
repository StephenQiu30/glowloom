package canvas_test

import (
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
)

func TestTranslationBrief(t *testing.T) {
	b := application.StudioBrief{Mode: "translation", NeedsFile: true, SourceLanguage: "zh", TargetLanguage: "en"}
	if _, err := application.NormalizeAssetCreation(application.AssetCreationInput{Kind: "short_drama", Studio: &b}); err != nil {
		t.Fatal("expected valid translation")
	}
	for _, change := range []func(*application.StudioBrief){
		func(b *application.StudioBrief) { b.NeedsFile = false },
		func(b *application.StudioBrief) { b.SourceLanguage = "ja" },
		func(b *application.StudioBrief) { b.TargetLanguage = "zh" },
		func(b *application.StudioBrief) { b.TargetLanguage = "unknown" },
		func(b *application.StudioBrief) { b.Mode = "redraw" },
		func(b *application.StudioBrief) { b.Text = "unexpected" },
	} {
		invalid := b
		change(&invalid)
		if _, err := application.NormalizeAssetCreation(application.AssetCreationInput{Kind: "short_drama", Studio: &invalid}); err == nil {
			t.Errorf("accepted %+v", invalid)
		}
	}
}
