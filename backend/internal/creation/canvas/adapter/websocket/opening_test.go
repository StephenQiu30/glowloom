package websocket

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

func TestSceneOpeningUsesAuthorizedViewport(t *testing.T) {
	a, b, c := uuid.New(), uuid.New(), uuid.New()
	s := application.YjsState{YjsBinding: application.YjsBinding{Epoch: uuid.New(), CommitSeq: 12}, GraphHash: "hash", Document: application.DocumentDTO{
		Permissions: application.Permissions{Read: true, Write: true},
		Nodes:       []application.NodeDTO{{ID: a, X: 100, Y: 100}, {ID: b, X: 500, Y: 250}, {ID: c, X: 50000, Y: 800}},
		Edges:       []domain.Edge{{ID: uuid.New(), SourceNodeID: a, TargetNodeID: b}, {ID: uuid.New(), SourceNodeID: b, TargetNodeID: c}},
	}}
	for i := 0; i < 500; i++ {
		s.Document.Nodes = append(s.Document.Nodes, application.NodeDTO{ID: uuid.New(), X: 9000, Y: float64(i * 100)})
	}
	original := len(s.Document.Nodes)
	hint := json.RawMessage(`{"viewport":{"x":0,"y":0,"width":1400,"height":900}}`)
	preview := openingFor(s, hint)
	require.NotNil(t, preview)
	require.Equal(t, s.Epoch, preview.Epoch)
	require.Equal(t, s.CommitSeq, preview.CommitSeq)
	require.Equal(t, original, preview.Count)
	require.Equal(t, s.Document.Nodes[:2], preview.Document.Nodes)
	require.Equal(t, s.Document.Edges[:1], preview.Document.Edges)
	require.True(t, preview.Movable)
	require.Len(t, s.Document.Nodes, original)
	require.Len(t, s.Document.Edges, 2)
	for _, bad := range []string{"", "{}", `{"viewport":{"width":-100,"height":100}}`, `{"viewport":{"width":1400,"height":1e99}}`, `{"viewport":{"width":1400,"height":1200,"x":3400}}`} {
		require.Nil(t, openingFor(s, []byte(bad)))
	}
	s.Document.Permissions.Write = false
	require.False(t, openingFor(s, hint).Movable)
	s.Document.Permissions.Read = false
	require.Nil(t, openingFor(s, hint))
	s.Document.Permissions.Read = true
	s.Document.Nodes[0].Title = strings.Repeat("x", 1<<16)
	require.Nil(t, openingFor(s, hint))
	s.Document.Nodes[0].Title = "first"
	s.Document.Nodes[0].ParentID = &c
	preview = openingFor(s, hint)
	require.Len(t, preview.Document.Nodes, 3)
	require.False(t, preview.Movable)
	for i := 3; i < 110; i++ {
		s.Document.Nodes[i].X = 200
		s.Document.Nodes[i].Y = 200
	}
	require.Nil(t, openingFor(s, hint))
}
