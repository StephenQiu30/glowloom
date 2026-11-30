package subject_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	pgsubject "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/adapter/postgres"
	subject "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestVoiceJobInputRejectsMalformedIntentBeforeStorage(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*subject.CreateVoiceJobInput)
	}{
		{"missing draft", func(in *subject.CreateVoiceJobInput) { in.DraftIntentID = uuid.Nil }},
		{"missing release", func(in *subject.CreateVoiceJobInput) { in.ReleaseID = uuid.Nil }},
		{"untrimmed name", func(in *subject.CreateVoiceJobInput) { in.Name = " sample" }},
		{"name UTF-16 limit", func(in *subject.CreateVoiceJobInput) { in.Name = strings.Repeat("🎵", 11) }},
		{"malformed name UTF-8", func(in *subject.CreateVoiceJobInput) { in.Name = "\xff" }},
		{"blank text", func(in *subject.CreateVoiceJobInput) { in.Text = " \u00a0" }},
		{"text scalar limit", func(in *subject.CreateVoiceJobInput) { in.Text = strings.Repeat("🎵", 501) }},
		{"text NUL", func(in *subject.CreateVoiceJobInput) { in.Text = "sample\x00text" }},
		{"empty speaker", func(in *subject.CreateVoiceJobInput) { in.VoiceKey = "" }},
		{"speaker byte limit", func(in *subject.CreateVoiceJobInput) { in.VoiceKey = strings.Repeat("音", 43) }},
		{"speaker control character", func(in *subject.CreateVoiceJobInput) { in.VoiceKey = "speaker\nother" }},
		{"rate below minimum", func(in *subject.CreateVoiceJobInput) { in.SpeechRate = new(-51) }},
		{"rate above maximum", func(in *subject.CreateVoiceJobInput) { in.SpeechRate = new(101) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			in := subject.CreateVoiceJobInput{DraftIntentID: uuid.New(), ReleaseID: uuid.New(), Name: "sample", Text: "sample text", VoiceKey: "speaker"}
			tc.change(&in)
			actor, key := identity.Principal{}, uuid.New()
			legacy := pgsubject.NewVoiceStore(nil, pgsubject.VoiceFactories{})
			if _, err := legacy.Create(t.Context(), actor, key, in); !errors.Is(err, subject.ErrInvalidVoiceJob) {
				t.Fatalf("legacy admission: %v", err)
			}
			gateway := aigateway.NewVoiceJobs(nil)
			if _, err := gateway.Create(t.Context(), actor, key, in); !errors.Is(err, subject.ErrInvalidVoiceJob) {
				t.Fatalf("gateway admission: %v", err)
			}
		})
	}
}

func TestVoiceJobInputAcceptsInclusiveUnicodeAndRateLimits(t *testing.T) {
	for _, rate := range []*int{nil, new(-50), new(100)} {
		in := subject.CreateVoiceJobInput{
			DraftIntentID: uuid.New(), ReleaseID: uuid.New(), Name: strings.Repeat("🎵", 10),
			Text: " " + strings.Repeat("🎵", 498) + " ", VoiceKey: strings.Repeat("音", 42) + "ab", SpeechRate: rate,
		}
		if err := in.Validate(); err != nil {
			t.Fatalf("reject inclusive limits: %v", err)
		}
	}
}
