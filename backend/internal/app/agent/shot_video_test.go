package agent

import (
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

func TestShotDeliveryReadsAdoptedVideoAndFrozenInput(t *testing.T) {
	asset := media.MediaAsset{ID: uuid.New(), Revision: 3}
	draft := prompt.NewTextDraft("对白：在这里等我。")
	node := canvas.Node{NodeType: canvas.NodeTypeVideo, Config: canvas.NodeConfig{
		Draft:  &canvas.Draft{Composer: &draft},
		Editor: &canvas.EditorConfig{SchemaVersion: 1, Files: []canvas.EditorFileReference{{Purpose: "CONTENT", FileID: asset.ID, Version: "3"}}},
	}}
	quoted := draft
	task := operation.TaskDetail{EditorDraft: &quoted}
	require.NoError(t, checkShotSource(t.Context(), nil, node, task, asset))
	asset.Revision = 4
	require.ErrorIs(t, checkShotSource(t.Context(), nil, node, task, asset), domain.ErrConflict)
	asset.Revision = 3
	node.Config.Editor.Files[0].FileID = uuid.New()
	require.ErrorIs(t, checkShotSource(t.Context(), nil, node, task, asset), domain.ErrConflict)
	node.Config.Editor.Files[0].FileID = asset.ID
	modified := prompt.NewTextDraft("对白：等一下。")
	node.Config.Draft.Composer = &modified
	require.ErrorIs(t, checkShotSource(t.Context(), nil, node, task, asset), domain.ErrConflict)
}
