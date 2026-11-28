package prompt_test

import (
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

func TestInputOwnerKeepsPersistedSlotKeyAcrossRevisions(t *testing.T) {
	draft, canvas, node := uuid.New(), uuid.New(), uuid.New()
	for _, tc := range []struct {
		name   string
		owner  domain.InputOwner
		source domain.InputSource
		key    string
	}{
		{"draft", domain.InputOwner{Kind: "prompt_draft", DraftID: draft},
			domain.InputSource{Kind: "prompt_draft", DraftID: draft, Revision: 7}, "draft/" + draft.String()},
		{"canvas", domain.InputOwner{Kind: "canvas_input", CanvasID: canvas, NodeID: node},
			domain.InputSource{Kind: "canvas_input", CanvasID: canvas, NodeID: node, CanvasRevision: 3, InputRevision: 2},
			"canvas/" + canvas.String() + "/" + node.String()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if !tc.owner.Valid() || !tc.source.Valid() || tc.source.Owner() != tc.owner || tc.owner.Key() != tc.key {
				t.Fatalf("owner contract changed for %v", tc.source)
			}
			withoutVersions := tc.source
			withoutVersions.Revision, withoutVersions.CanvasRevision, withoutVersions.InputRevision = 0, 0, 0
			if withoutVersions.Valid() || withoutVersions.Owner() != tc.owner {
				t.Fatal("owner and saved input have different revision requirements")
			}
		})
	}
}
