package application

import "testing"

func TestTranslationBrief(t *testing.T) {
	b := StudioBrief{Mode: "translation", NeedsFile: true, SourceLanguage: "zh", TargetLanguage: "en"}
	if !b.valid() {
		t.Fatal("expected valid translation")
	}
	for _, change := range []func(*StudioBrief){
		func(b *StudioBrief) { b.NeedsFile = false },
		func(b *StudioBrief) { b.SourceLanguage = "ja" },
		func(b *StudioBrief) { b.TargetLanguage = "zh" },
		func(b *StudioBrief) { b.TargetLanguage = "unknown" },
		func(b *StudioBrief) { b.Mode = "redraw" },
		func(b *StudioBrief) { b.Text = "unexpected" },
	} {
		invalid := b
		change(&invalid)
		if invalid.valid() {
			t.Errorf("accepted %+v", invalid)
		}
	}
}
