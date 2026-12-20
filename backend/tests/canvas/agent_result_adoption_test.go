package canvas_test

import (
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

// The selected result is applied as an ordinary guarded editor update. It
// must respect the same media, field and actor fences as a manual replacement.
func TestTeamAssistantCandidateAdoptionAndReceiptRecovery(t *testing.T) {
	owner, member, team, other := newTeamLiveFixtures(t)
	ctx := t.Context()
	project, id := owner.doc.ProjectID, owner.doc.ID
	asset := func() uuid.UUID { return seedCanvasMedia(t, owner.db, project, "image") }
	original, generated, manual, unavailable := asset(), asset(), asset(), asset()
	target := resourceNode("image")
	target.RefID = &original
	target.Title = "海报定稿"
	store := canvasStore(owner.db)
	seed, err := canvasfixture.NewLegacySeeder(owner.db, store).Submit(ctx, owner.actor, id, uuid.NewString(), canvasfixture.EditInput{
		ClientID: canvasfixture.ClientID, OperationVersion: 1, BaseRevision: 2, Operations: []domain.Operation{{Type: "create_node", Node: &target}},
	})
	require.NoError(t, err)
	require.EqualValues(t, "accepted", seed.Status)
	svc := canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
	base, err := svc.Initialize(ctx, owner.actor, id, canvas.Revision(seed.Revision))
	require.NoError(t, err)
	load := func() canvas.YjsState {
		t.Helper()
		state, e := svc.Load(ctx, owner.actor, id)
		require.NoError(t, e)
		return state
	}
	current := func(s canvas.YjsState, nodeID uuid.UUID) canvas.NodeDTO {
		t.Helper()
		for _, n := range s.Document.Nodes {
			if n.ID == nodeID {
				return n
			}
		}
		t.Fatal("missing original canvas node")
		return canvas.NodeDTO{}
	}
	clientA, clientB := uuid.New(), uuid.New()
	edit := func(state canvas.YjsState, node, client uuid.UUID, change map[string]any) canvas.YjsUpdate {
		t.Helper()
		return guardedNodeUpdate(t, state, node, client, map[string]any{"nodeEdit": change})
	}
	replacement := func(state canvas.YjsState, client, candidate uuid.UUID) canvas.YjsUpdate {
		t.Helper()
		return edit(state, target.ID, client, map[string]any{"native": map[string]any{
			"node_type": "image", "node_action": "resource", "media_ref": map[string]any{"asset_id": candidate}, "config": map[string]any{},
		}})
	}
	// Reference selection alone cannot write. A concurrent move is unrelated.
	replace := replacement(base, clientB, generated)
	require.Equal(t, base.CommitSeq, load().CommitSeq)
	require.Equal(t, original, current(base, target.ID).MediaRef.AssetID)
	moved, err := svc.Submit(ctx, owner.actor, id, edit(base, other, clientA, map[string]any{"position": map[string]int{"x": 315, "y": 83}}))
	require.NoError(t, err)
	require.EqualValues(t, "accepted", moved.Status)
	accepted, err := svc.Submit(ctx, member.actor, id, replace)
	require.NoError(t, err)
	require.EqualValues(t, "accepted", accepted.Status, accepted.Code)
	// Discard the response and recreate the service before resolving the request.
	svc = canvas.NewYjsService(canvasStore(owner.db), canvasfixture.RuntimeClient(t))
	receipt, err := svc.Resolve(ctx, member.actor, id, replace)
	require.NoError(t, err)
	require.NotNil(t, receipt)
	require.Equal(t, accepted.CommitSeq, receipt.CommitSeq)
	replay, err := svc.Submit(ctx, member.actor, id, replace)
	require.NoError(t, err)
	require.Equal(t, accepted.CommitSeq, replay.CommitSeq)
	latest := load()
	require.Len(t, latest.Document.Nodes, len(base.Document.Nodes))
	require.Equal(t, accepted.CommitSeq, latest.CommitSeq)
	require.EqualValues(t, 315, current(latest, other).X)
	require.Equal(t, generated, current(latest, target.ID).MediaRef.AssetID)
	require.Equal(t, target.Title, current(latest, target.ID).Title)
	late := replacement(latest, clientB, original)
	saved, err := svc.Submit(ctx, owner.actor, id, replacement(latest, clientA, manual))
	require.NoError(t, err)
	require.EqualValues(t, "accepted", saved.Status, saved.Code)
	conflict, err := svc.Submit(ctx, member.actor, id, late)
	require.NoError(t, err)
	require.EqualValues(t, "rejected", conflict.Status)
	require.Equal(t, "FIELD_CONFLICT", conflict.Code)
	after := load()
	require.Equal(t, manual, current(after, target.ID).MediaRef.AssetID)
	revokedAsset := replacement(after, clientB, unavailable)
	require.NoError(t, owner.db.Exec("UPDATE media.media_asset SET status='rejected', moderation_status='rejected' WHERE id=?", unavailable).Error)
	invalid, err := svc.Submit(ctx, member.actor, id, revokedAsset)
	require.NoError(t, err)
	require.EqualValues(t, "rejected", invalid.Status)
	require.Equal(t, "source_unavailable", invalid.Code)
	pending := replacement(after, clientB, generated)
	require.NoError(t, owner.db.Exec("UPDATE workspace.team_member SET status='removed' WHERE team_id=? AND user_id=?", team, member.actor.ID).Error)
	_, err = svc.Submit(ctx, member.actor, id, pending)
	require.Error(t, err)
	_, err = svc.Resolve(ctx, member.actor, id, replace)
	require.Error(t, err)
	final := load()
	require.Equal(t, saved.CommitSeq, final.CommitSeq)
	require.Equal(t, manual, current(final, target.ID).MediaRef.AssetID)
}
