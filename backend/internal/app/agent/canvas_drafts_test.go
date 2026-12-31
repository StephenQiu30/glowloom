package agent

import (
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

func TestRecoverDraftCommandFromUnchangedLargeCanvas(t *testing.T) {
	doc := emptyCanvasDocument()
	doc.Revision = 30
	for i := range 261 {
		doc.Nodes = append(doc.Nodes, graph.Node{ID: uuid.New(), X: float64(i%3) * 380, Y: float64(i/3) * 380})
	}
	cards := []draftCard{{Kind: "character", Title: "Mina", Text: "A traveller."}, {Kind: "scene", Title: "Dusk", Text: "Pier at sunset."}}
	command, session := uuid.New(), uuid.New()
	ops := draftCardOperations(cards, doc.Nodes, command)
	seq := canvas.Revision(29)
	want := canvas.YjsCommandInput{SessionID: session, CommandID: command, ExpectedRevision: doc.Revision, ExpectedCommitSeq: &seq, Operations: ops}
	doc.Revision++
	for _, op := range ops {
		doc.Nodes = append(doc.Nodes, *op.Node)
	}
	replay, err := replayDraftCommand(doc, seq+1, cards, session, command)
	require.NoError(t, err)
	require.Equal(t, want, replay)
	require.Len(t, doc.Nodes, 263)
	other := append([]draftCard(nil), cards...)
	other[0].Text = "Different"
	_, err = replayDraftCommand(doc, seq+1, other, session, command)
	require.Error(t, err)
	_, err = replayDraftCommand(doc, seq+1, cards[:1], session, command)
	require.Error(t, err)
	doc.Nodes = doc.Nodes[:262]
	_, err = replayDraftCommand(doc, seq+1, cards, session, command)
	require.Error(t, err)
}
