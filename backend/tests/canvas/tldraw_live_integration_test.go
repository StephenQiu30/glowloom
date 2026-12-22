package canvas_test

import (
	"encoding/json"
	"os/exec"
	"testing"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

const sceneQuery = "?tldraw=1&yjs_delta=1&yjs_positions=1&presence_echo=0"

type sceneFrame struct {
	ReadOnly bool                       `json:"isReadonly"`
	Type     string                     `json:"type"`
	Action   json.RawMessage            `json:"action"`
	Clock    int                        `json:"clientClock"`
	Diff     map[string]json.RawMessage `json:"diff"`
	Data     json.RawMessage            `json:"data"`
}

func sceneUntil(t *testing.T, socket *websocket.Conn, epoch uuid.UUID, kind string) sceneFrame {
	t.Helper()
	var result sceneFrame
	readYjsUntil(t, socket, func(p yjsPacket) bool {
		require.NotEqual(t, "error", p.Type, p.Code)
		if p.Type != "tldraw" {
			return false
		}
		require.Equal(t, epoch, p.SceneEpoch)
		var event sceneFrame
		require.NoError(t, json.Unmarshal(p.Scene, &event))
		if event.Type == kind {
			result = event
			return true
		}
		if event.Type != "data" {
			return false
		}
		var items []sceneFrame
		require.NoError(t, json.Unmarshal(event.Data, &items))
		for _, item := range items {
			if item.Type == kind {
				result = item
				return true
			}
		}
		return false
	})
	return result
}

func connectScene(t *testing.T, socket *websocket.Conn, epoch uuid.UUID) sceneFrame {
	t.Helper()
	raw, err := exec.CommandContext(t.Context(), "node", "../../../canvas/tests/scene-connect-fixture.mjs").Output()
	require.NoError(t, err)
	require.True(t, json.Valid(raw))
	liveSend(t, socket, map[string]any{"type": "tldraw", "scene_epoch": epoch, "body": json.RawMessage(raw)})
	return sceneUntil(t, socket, epoch, "connect")
}

func TestTldrawSocketUsesOnlyCommittedGeometryAndFencesRestore(t *testing.T) {
	address := canvasfixture.RuntimeURL(t)
	first, second, _, node := newTeamLiveFixtures(t, func(cfg *config.Config) {
		cfg.CanvasRuntimeURL = address
		cfg.CanvasRuntimeToken = canvasfixture.RuntimeToken
	})
	ctx := t.Context()
	service := canvas.NewYjsService(canvasStore(first.db), canvasfixture.RuntimeClient(t))
	initial, err := service.Initialize(ctx, first.actor, first.doc.ID, 2)
	require.NoError(t, err)
	versions, err := service.Versions(ctx, first.actor, first.doc.ID, 0)
	require.NoError(t, err)
	require.NotEmpty(t, versions)
	require.Len(t, initial.Document.Nodes, 2)
	xPosition := func(s canvas.YjsState) float64 {
		t.Helper()
		for _, candidate := range s.Document.Nodes {
			if candidate.ID == node {
				return candidate.X
			}
		}
		t.Fatal("missing node in committed projection")
		return 0
	}
	original := xPosition(initial)
	key := "shape:" + node.String()
	join := func(f liveFixture) (*websocket.Conn, uuid.UUID) {
		t.Helper()
		socket, client := f.dialQuery(t, sceneQuery), uuid.New()
		liveSend(t, socket, map[string]any{"type": "join", "protocol_version": canvas.ProtocolVersion, "client_id": client, "scope_id": f.actor.ScopeID, "csrf_token": f.auth.CSRFToken})
		state := readYjsUntil(t, socket, func(p yjsPacket) bool { return p.Type == "yjs_snapshot" }).State
		require.Equal(t, initial.Epoch, state.Epoch)
		require.Contains(t, connectScene(t, socket, state.Epoch).Diff, key)
		return socket, client
	}
	socket, client := join(first)
	peer, _ := join(second)
	patch := func(clock int, x float64) map[string]any {
		return map[string]any{"type": "push", "clientClock": clock, "diff": map[string]any{key: []any{"patch", map[string]any{"x": []any{"put", x}}}}}
	}
	// An SDK push alone conveys no write permission.
	liveSend(t, socket, map[string]any{"type": "tldraw", "scene_epoch": initial.Epoch, "body": patch(0, 999)})
	result := sceneUntil(t, socket, initial.Epoch, "push_result")
	require.JSONEq(t, `"discard"`, string(result.Action))
	submit := func(update canvas.YjsUpdate, base canvas.Revision, clock int, x float64) canvas.YjsState {
		t.Helper()
		update.Epoch, update.SessionID, update.UpdateID = initial.Epoch, client, uuid.New()
		update.Guard = &canvas.YjsWriteGuard{BaseSeq: base}
		liveSend(t, socket, map[string]any{"type": "tldraw_commit", "op_id": update.UpdateID, "body": update, "scene": patch(clock, x)})
		var own *uuid.UUID
		ack := readYjsUntil(t, socket, func(p yjsPacket) bool {
			if p.Type == "yjs_delta" && p.Delta != nil {
				require.Len(t, p.Delta.Updates, 1)
				own = p.Delta.Updates[0].OwnUpdateID
			}
			return p.Type == "yjs_ack" || p.Type == "error"
		})
		require.Equal(t, &update.UpdateID, own)
		require.NotNil(t, ack.Receipt, ack.Code)
		require.Equal(t, canvas.YjsReceiptStatusAccepted, ack.Receipt.Status)
		updated, err := service.Load(ctx, first.actor, first.doc.ID)
		require.NoError(t, err)
		require.Equal(t, ack.Receipt.CommitSeq, updated.CommitSeq)
		return updated
	}
	moved := submit(generatePerformanceUpdates(t, initial, node, "drag", 1)[0], initial.CommitSeq, 1, original+1)
	require.Equal(t, original+1, xPosition(moved))
	result = sceneUntil(t, socket, initial.Epoch, "push_result")
	require.Equal(t, 1, result.Clock)
	// Another subscriber can materialize the durable revision first. In
	// either ordering both clients must converge on the same coordinate.
	require.Contains(t, []string{`"commit"`, `"discard"`}, string(result.Action))
	remote := sceneUntil(t, peer, initial.Epoch, "patch")
	expected, err := json.Marshal(patch(1, original+1)["diff"])
	require.NoError(t, err)
	got, err := json.Marshal(remote.Diff)
	require.NoError(t, err)
	require.JSONEq(t, string(expected), string(got))
	resume := func(base canvas.YjsState) yjsPacket {
		t.Helper()
		s := second.dialQuery(t, sceneQuery)
		defer func() { require.NoError(t, s.CloseNow()) }()
		liveSend(t, s, map[string]any{"type": "join", "protocol_version": canvas.ProtocolVersion, "client_id": uuid.New(), "scope_id": second.actor.ScopeID, "csrf_token": second.auth.CSRFToken,
			"resume": map[string]any{"epoch": base.Epoch, "commitSeq": base.CommitSeq, "revision": base.Document.Revision, "graphHash": base.GraphHash}})
		return readYjsUntil(t, s, func(p yjsPacket) bool {
			return p.Type == "tldraw_resume" || p.Type == "yjs_snapshot" || p.Type == "error"
		})
	}
	reconnect := resume(initial)
	require.Equal(t, "tldraw_resume", reconnect.Type)
	require.Empty(t, reconnect.State.State)
	require.NotNil(t, reconnect.Delta)
	require.Equal(t, initial.CommitSeq, reconnect.Delta.From)
	require.Len(t, reconnect.Delta.Updates, 1)
	require.Equal(t, moved.GraphHash, reconnect.Delta.Updates[0].GraphHash)
	require.NotEmpty(t, reconnect.Delta.Updates[0].Positions)
	require.Nil(t, reconnect.Delta.Updates[0].OwnUpdateID)
	// Knowing the session id of a different member or opening another tab
	// on the same account must not expose the originating update id.
	span := canvas.YjsDeltaRange{
		Epoch: initial.Epoch, FromSeq: initial.CommitSeq, FromRevision: initial.Document.Revision,
		Positions: true, SessionID: client,
		Head: canvas.YjsHead{Epoch: moved.Epoch, CommitSeq: moved.CommitSeq, Revision: moved.Document.Revision},
	}
	own, err := service.Deltas(ctx, first.actor, first.doc.ID, span)
	require.NoError(t, err)
	require.Len(t, own, 1)
	require.NotNil(t, own[0].OwnUpdateID)
	foreign, err := service.Deltas(ctx, second.actor, first.doc.ID, span)
	require.NoError(t, err)
	require.Len(t, foreign, 1)
	require.Nil(t, foreign[0].OwnUpdateID)
	span.SessionID = uuid.New()
	otherTab, err := service.Deltas(ctx, first.actor, first.doc.ID, span)
	require.NoError(t, err)
	require.Len(t, otherTab, 1)
	require.Nil(t, otherTab[0].OwnUpdateID)
	current := resume(moved)
	require.Equal(t, "tldraw_resume", current.Type)
	require.NotNil(t, current.Delta)
	require.Empty(t, current.Delta.Updates)
	tampered := moved
	tampered.GraphHash = "not-the-current-base"
	require.Equal(t, "yjs_snapshot", resume(tampered).Type)
	// A separate, valid text operation cannot smuggle an unrelated position.
	edited := submit(yjsEdit(t, moved, node, "协作", false), moved.CommitSeq, 2, 777)
	result = sceneUntil(t, socket, initial.Epoch, "push_result")
	require.Equal(t, 2, result.Clock)
	require.JSONEq(t, `"discard"`, string(result.Action))
	require.Equal(t, original+1, xPosition(edited))
	restore := canvas.YjsRestore{ID: uuid.New(), SessionID: client, VersionID: versions[0].ID, Epoch: initial.Epoch, CommitSeq: edited.CommitSeq}
	liveSend(t, socket, map[string]any{"type": "yjs_restore", "op_id": restore.ID, "body": restore})
	var restored canvas.YjsState
	ack := readYjsUntil(t, socket, func(p yjsPacket) bool {
		if p.Type == "yjs_snapshot" {
			restored = p.State
		}
		return p.Type == "yjs_restore_ack" || p.Type == "error"
	})
	require.Equal(t, "yjs_restore_ack", ack.Type, ack.Code)
	if restored.Epoch == uuid.Nil {
		restored = readYjsUntil(t, socket, func(p yjsPacket) bool { return p.Type == "yjs_snapshot" }).State
	}
	require.NotEqual(t, initial.Epoch, restored.Epoch)
	require.Equal(t, restored.Epoch, resume(edited).State.Epoch)
	require.Equal(t, original, xPosition(restored))
	// This frame was queued before restore. The new room must not even see it.
	liveSend(t, socket, map[string]any{"type": "tldraw", "scene_epoch": initial.Epoch, "body": patch(3, 999)})
	require.Contains(t, connectScene(t, socket, restored.Epoch).Diff, key)
	liveSend(t, socket, map[string]any{"type": "tldraw", "scene_epoch": restored.Epoch, "body": map[string]string{"type": "ping"}})
	sceneUntil(t, socket, restored.Epoch, "pong")
}
