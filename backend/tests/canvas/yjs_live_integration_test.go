package canvas_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	live "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/websocket"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

type yjsPacket struct {
	Delta *struct {
		Epoch   uuid.UUID         `json:"epoch"`
		From    canvas.Revision   `json:"fromSeq"`
		Updates []canvas.YjsDelta `json:"updates"`
	} `json:"yjs_delta"`
	Scene          json.RawMessage    `json:"scene"`
	SceneEpoch     uuid.UUID          `json:"scene_epoch"`
	Type           string             `json:"type"`
	Status         int                `json:"status"`
	State          canvas.YjsState    `json:"yjs_state"`
	Presence       []live.Presence    `json:"presence"`
	Permissions    canvas.Permissions `json:"permissions"`
	Code           string             `json:"code"`
	Receipt        *canvas.YjsReceipt `json:"yjs_receipt"`
	EditorCapacity struct {
		Count   int  `json:"count"`
		Limit   int  `json:"limit"`
		Waiting bool `json:"waiting"`
	} `json:"editor_capacity"`
}

func readYjsUntil(t *testing.T, socket *websocket.Conn, accept func(yjsPacket) bool) yjsPacket {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	for range 100 {
		var p yjsPacket
		if err := wsjson.Read(ctx, socket, &p); err != nil {
			t.Fatal(err)
		}
		if accept(p) {
			return p
		}
	}
	t.Fatal("expected Yjs packet not observed")
	return yjsPacket{}
}
func TestYjsTwoAccountsThreeSocketsPresenceRevocationAndNoBusinessWrites(t *testing.T) {
	address := canvasfixture.RuntimeURL(t)
	first, second, team, node := newTeamLiveFixtures(t, func(cfg *config.Config) {
		cfg.CanvasRuntimeURL = address
		cfg.CanvasRuntimeToken = canvasfixture.RuntimeToken
	})
	store := canvasStore(first.db)
	service := canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
	initial, err := service.Initialize(t.Context(), first.actor, first.doc.ID, 2)
	if err != nil {
		t.Fatal(err)
	}
	sockets := []*websocket.Conn{first.dial(t), second.dial(t), first.dial(t)}
	clients := []uuid.UUID{uuid.New(), uuid.New(), uuid.New()}
	for i, socket := range sockets {
		f := first
		if i == 1 {
			f = second
		}
		liveSend(t, socket, map[string]any{"type": "join", "protocol_version": 5, "client_id": clients[i], "scope_id": f.actor.ScopeID, "csrf_token": f.auth.CSRFToken})
		readYjsUntil(t, socket, func(p yjsPacket) bool { return p.Type == "yjs_snapshot" })
	}
	readYjsUntil(t, sockets[0], func(p yjsPacket) bool { return p.Type == "yjs_presence" && len(p.Presence) == 3 })
	liveSend(t, sockets[1], map[string]any{"type": "yjs_presence", "body": map[string]any{"cursor": map[string]any{"x": 125, "y": 240}, "activity": map[string]any{"kind": "move", "nodeIds": []string{node.String()}}}})
	observed := readYjsUntil(t, sockets[2], func(p yjsPacket) bool {
		for _, peer := range p.Presence {
			if peer.ClientID == clients[1] && peer.Cursor != nil {
				return true
			}
		}
		return false
	})
	for _, peer := range observed.Presence {
		if peer.ClientID == clients[1] && (peer.ActorID != second.actor.ID || peer.Cursor.X != 125 || peer.Cursor.Y != 240 || !peer.Writable || peer.Activity == nil || peer.Activity.Kind != "move" || !slices.Equal(peer.Activity.NodeIDs, []string{node.String()})) {
			t.Fatal("incorrect presence identity, position, or activity")
		}
	}
	current, err := service.Load(t.Context(), first.actor, first.doc.ID)
	if err != nil || current.CommitSeq != initial.CommitSeq || current.Document.Revision != initial.Document.Revision {
		t.Fatal("presence wrote business state", err)
	}
	if err = first.db.Exec(`UPDATE workspace.team_member SET status='removed' WHERE team_id=? AND user_id=?`, team, second.actor.ID).Error; err != nil {
		t.Fatal(err)
	}
	liveSend(t, sockets[1], map[string]any{"type": "sync"})
	denied := readYjsUntil(t, sockets[1], func(p yjsPacket) bool { return p.Type == "error" })
	if denied.Status != 404 || len(denied.Presence) > 0 {
		t.Fatal("revoked private delivery", denied)
	}
	readYjsUntil(t, sockets[0], func(p yjsPacket) bool { return p.Type == "yjs_presence" && len(p.Presence) == 2 })
	_ = sockets[2].Close(websocket.StatusNormalClosure, "test page closed")
	readYjsUntil(t, sockets[0], func(p yjsPacket) bool { return p.Type == "yjs_presence" && len(p.Presence) == 1 })
}

func TestYjsProjectEditorCapacityKeepsReadersAndFencesWrites(t *testing.T) {
	t.Run("journal", func(t *testing.T) { checkProjectEditorCapacity(t, false) })
	t.Run("tldraw", func(t *testing.T) { checkProjectEditorCapacity(t, true) })
}

func checkProjectEditorCapacity(t *testing.T, withScene bool) {
	address := canvasfixture.RuntimeURL(t)
	var fixtureConfig config.Config
	first, second, team, node := newTeamLiveFixtures(t, func(cfg *config.Config) {
		cfg.CanvasRuntimeURL = address
		cfg.CanvasRuntimeToken = canvasfixture.RuntimeToken
		fixtureConfig = *cfg
	})
	join := func(f liveFixture) (*websocket.Conn, uuid.UUID, canvas.YjsState) {
		t.Helper()
		query := "?yjs_delta=1"
		if withScene {
			query = sceneQuery
		}
		socket := f.dialQuery(t, query)
		client := uuid.New()
		liveSend(t, socket, map[string]any{"type": "join", "protocol_version": 5, "client_id": client, "scope_id": f.actor.ScopeID, "csrf_token": f.auth.CSRFToken})
		snapshot := readYjsUntil(t, socket, func(p yjsPacket) bool { return p.Type == "yjs_snapshot" })
		return socket, client, snapshot.State
	}
	// Seated clients must keep reading so the WebSocket handles server pings
	// while the remaining test accounts are created and join the room.
	seat := func(f liveFixture) (*websocket.Conn, canvas.YjsState) {
		t.Helper()
		socket, _, snapshot := join(f)
		if withScene {
			require.False(t, connectScene(t, socket, snapshot.Epoch).ReadOnly)
		}
		ctx := t.Context()
		go func() {
			for {
				if _, _, err := socket.Read(ctx); err != nil {
					return
				}
			}
		}()
		return socket, snapshot
	}
	_, initial := seat(first)
	if !initial.Document.Permissions.Write {
		t.Fatal("project owner should have an editor seat")
	}
	releasable, _ := seat(second)
	newMember := func(name string) liveFixture {
		t.Helper()
		f := first
		f.auth = identityfixture.Create(t, first.db, fixtureConfig, name, uuid.NewString()+"Aa!")
		if err := first.db.Exec(`INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'member','active',now(),'invited')`, team, f.auth.User.ID).Error; err != nil {
			t.Fatal(err)
		}
		return f
	}
	for i := 0; i < 6; i++ {
		_, state := seat(newMember("Capacity editor"))
		if !state.Document.Permissions.Write {
			t.Fatalf("editor %d did not get a seat", i+3)
		}
	}
	waiting, client, baseline := join(newMember("Waiting editor"))
	if !baseline.Document.Permissions.Read || baseline.Document.Permissions.Write {
		t.Fatal("ninth editor should receive the current canvas in read-only mode")
	}
	capacity := readYjsUntil(t, waiting, func(p yjsPacket) bool { return p.Type == "yjs_presence" }).EditorCapacity
	if capacity.Count != 8 || capacity.Limit != 8 || !capacity.Waiting {
		t.Fatalf("wrong capacity report: %+v", capacity)
	}
	if withScene {
		require.True(t, connectScene(t, waiting, baseline.Epoch).ReadOnly)
	}
	input := yjsEdit(t, baseline, node, "席位释放后保存", false)
	input.SessionID = client
	input.Guard = &canvas.YjsWriteGuard{BaseSeq: baseline.CommitSeq}
	submit := map[string]any{"type": "yjs_submit", "op_id": input.UpdateID.String(), "body": input}
	if withScene {
		submit["type"] = "tldraw_commit"
	}
	liveSend(t, waiting, submit)
	denied := readYjsUntil(t, waiting, func(p yjsPacket) bool { return p.Type == "error" })
	if denied.Code != "canvas_read_only" {
		t.Fatalf("over-capacity write was not fenced: %+v", denied)
	}
	if err := releasable.Close(websocket.StatusNormalClosure, "released editor seat"); err != nil {
		t.Fatal(err)
	}
	readYjsUntil(t, waiting, func(p yjsPacket) bool {
		return p.Type == "heartbeat" && p.Permissions.Write
	})
	if withScene {
		notice := sceneUntil(t, waiting, baseline.Epoch, "custom")
		require.JSONEq(t, `{"type":"scene_access","writable":true}`, string(notice.Data))
		require.False(t, connectScene(t, waiting, baseline.Epoch).ReadOnly)
	}
	liveSend(t, waiting, submit)
	saved := readYjsUntil(t, waiting, func(p yjsPacket) bool { return p.Type == "yjs_ack" })
	if saved.Receipt == nil || saved.Receipt.Status != canvas.YjsReceiptStatusAccepted {
		t.Fatalf("write after receiving a seat was not accepted: %+v", saved.Receipt)
	}
}

func TestYjsTeamHistoryRestoreThroughAuthenticatedSocket(t *testing.T) {
	address := canvasfixture.RuntimeURL(t)
	first, _, _, node := newTeamLiveFixtures(t, func(cfg *config.Config) {
		cfg.CanvasRuntimeURL = address
		cfg.CanvasRuntimeToken = canvasfixture.RuntimeToken
	})
	service := canvas.NewYjsService(canvasStore(first.db), canvasfixture.RuntimeClient(t))
	initial, err := service.Initialize(t.Context(), first.actor, first.doc.ID, 2)
	if err != nil {
		t.Fatal(err)
	}
	versions, err := service.Versions(t.Context(), first.actor, first.doc.ID, 0)
	if err != nil {
		t.Fatal(err)
	}
	edited, err := service.Submit(t.Context(), first.actor, first.doc.ID, yjsEdit(t, initial, node, "历史恢复", false))
	if err != nil || edited.Status != "accepted" {
		t.Fatal(edited, err)
	}
	socket := first.dial(t)
	client := uuid.New()
	liveSend(t, socket, map[string]any{"type": "join", "protocol_version": 5, "client_id": client, "scope_id": first.actor.ScopeID, "csrf_token": first.auth.CSRFToken})
	readYjsUntil(t, socket, func(p yjsPacket) bool { return p.Type == "yjs_snapshot" })
	command := canvas.YjsRestore{ID: uuid.New(), SessionID: client, VersionID: versions[0].ID, Epoch: initial.Epoch, CommitSeq: edited.CommitSeq}
	liveSend(t, socket, map[string]any{"type": "yjs_restore", "op_id": command.ID.String(), "body": command})
	response := readYjsUntil(t, socket, func(p yjsPacket) bool { return p.Type == "yjs_restore_ack" || p.Type == "error" })
	if response.Type != "yjs_restore_ack" {
		t.Fatal(response)
	}
	current, err := service.Load(t.Context(), first.actor, first.doc.ID)
	if err != nil || current.Epoch == initial.Epoch {
		t.Fatal("epoch not restored", err)
	}
}

func TestYjsPrivateCanvasResponsesAreNotCacheable(t *testing.T) {
	first, _, _, _ := newTeamLiveFixtures(t)
	for _, authenticated := range []bool{true, false} {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, first.server.URL+"/api/canvases/"+first.doc.ID.String(), nil)
		if err != nil {
			t.Fatal(err)
		}
		if authenticated {
			req.Header.Set("Cookie", "glowloom_session="+first.auth.Token)
			req.Header.Set("X-Creation-Scope", first.actor.ScopeID.String())
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		directives := strings.Split(res.Header.Get("Cache-Control"), ",")
		for i := range directives {
			directives[i] = strings.TrimSpace(directives[i])
		}
		if !slices.Contains(directives, "no-store") {
			t.Fatal("private API may be cached", res.StatusCode, res.Header)
		}
		if authenticated && res.StatusCode != 200 {
			t.Fatal("authorized read failed", res.StatusCode)
		}
		if !authenticated && res.StatusCode != 401 {
			t.Fatal("anonymous read allowed", res.StatusCode)
		}
	}
}

func TestYjsOptInDeltaPrecedesReceiptAndMissingHistoryFallsBack(t *testing.T) {
	address := canvasfixture.RuntimeURL(t)
	first, second, _, node := newTeamLiveFixtures(t, func(cfg *config.Config) {
		cfg.CanvasRuntimeURL = address
		cfg.CanvasRuntimeToken = canvasfixture.RuntimeToken
	})
	service := canvas.NewYjsService(canvasStore(first.db), canvasfixture.RuntimeClient(t))
	writer, reader, legacy := first.dialQuery(t, "?yjs_delta=1"), second.dialQuery(t, "?yjs_delta=1"), first.dial(t)
	client := uuid.New()
	for i, f := range []liveFixture{first, second, first} {
		id := uuid.New()
		if i == 0 {
			id = client
		}
		liveSend(t, []*websocket.Conn{writer, reader, legacy}[i], map[string]any{"type": "join", "protocol_version": 5, "client_id": id, "scope_id": f.actor.ScopeID, "csrf_token": f.auth.CSRFToken})
	}
	initial := readYjsUntil(t, writer, func(p yjsPacket) bool { return p.Type == "yjs_snapshot" }).State
	for _, socket := range []*websocket.Conn{reader, legacy} {
		readYjsUntil(t, socket, func(p yjsPacket) bool { return p.Type == "yjs_snapshot" })
	}
	input := yjsEdit(t, initial, node, "连续增量", false)
	input.SessionID = client
	input.Guard = &canvas.YjsWriteGuard{BaseSeq: initial.CommitSeq}
	liveSend(t, writer, map[string]any{"type": "yjs_submit", "op_id": input.UpdateID.String(), "body": input})
	for _, socket := range []*websocket.Conn{writer, reader} {
		p := readYjsUntil(t, socket, func(p yjsPacket) bool {
			return p.Type == "yjs_delta" || p.Type == "yjs_snapshot" || p.Type == "yjs_ack" || p.Type == "error"
		})
		if p.Type != "yjs_delta" {
			t.Fatalf("first collaboration payload = %q, want delta", p.Type)
		}
	}
	readYjsUntil(t, writer, func(p yjsPacket) bool { return p.Type == "yjs_ack" })
	full := readYjsUntil(t, legacy, func(p yjsPacket) bool { return p.Type == "yjs_snapshot" })
	if full.State.CommitSeq != initial.CommitSeq+1 {
		t.Fatal("legacy snapshot did not advance")
	}
	legacyInput := yjsEdit(t, full.State, node, "升级前的接受回执", false)
	legacyInput.SessionID = client
	if _, err := service.Submit(t.Context(), first.actor, first.doc.ID, legacyInput); err != nil {
		t.Fatal(err)
	}
	if err := first.db.Exec(`UPDATE canvas.collab_receipt SET response_body=response_body-'projection_delta'
WHERE document_id=? AND epoch=? AND actor_id=? AND session_id=? AND update_id=?`,
		first.doc.ID, legacyInput.Epoch, first.actor.ID, client, legacyInput.UpdateID).Error; err != nil {
		t.Fatal(err)
	}
	liveSend(t, writer, map[string]any{"type": "yjs_resolve", "op_id": legacyInput.UpdateID.String(), "body": legacyInput})
	fallback := readYjsUntil(t, writer, func(p yjsPacket) bool {
		return p.Type == "yjs_snapshot" || p.Type == "yjs_delta" || p.Type == "yjs_ack" || p.Type == "error"
	})
	if fallback.Type != "yjs_snapshot" || fallback.State.CommitSeq != full.State.CommitSeq+1 {
		t.Fatalf("missing legacy projection should force full snapshot, got %s", fallback.Type)
	}
	readYjsUntil(t, writer, func(p yjsPacket) bool { return p.Type == "yjs_ack" })
	liveSend(t, reader, map[string]any{"type": "sync"})
	readYjsUntil(t, reader, func(p yjsPacket) bool { return p.Type == "yjs_snapshot" })
}

func TestYjsTeamDowngradeStopsLiveWritesButPausePreservesEditing(t *testing.T) {
	t.Run("journal", func(t *testing.T) { checkLiveDowngrade(t, false) })
	t.Run("tldraw", func(t *testing.T) { checkLiveDowngrade(t, true) })
}
func checkLiveDowngrade(t *testing.T, withScene bool) {
	address := canvasfixture.RuntimeURL(t)
	owner, member, team, node := newTeamLiveFixtures(t, func(cfg *config.Config) {
		cfg.CanvasRuntimeURL = address
		cfg.CanvasRuntimeToken = canvasfixture.RuntimeToken
	})
	ctx := t.Context()
	require.NoError(t, owner.db.Exec("UPDATE identity.user_session SET reauth_at=clock_timestamp(),reauth_epoch=credential_revision WHERE id=?", owner.actor.SessionID).Error)
	change := func(endpoint, body string) {
		t.Helper()
		path := owner.server.URL + "/api/teams/" + team.String() + "/members/" + member.actor.ID.String() + "/" + endpoint
		req, err := http.NewRequestWithContext(ctx, http.MethodPatch, path, strings.NewReader(body))
		require.NoError(t, err)
		req.AddCookie(&http.Cookie{Name: "glowloom_session", Value: owner.auth.Token})
		req.Header.Set("X-CSRF-Token", owner.auth.CSRFToken)
		req.Header.Set("Origin", liveOrigin)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", uuid.NewString())
		resp, err := owner.server.Client().Do(req)
		require.NoError(t, err)
		defer func() { require.NoError(t, resp.Body.Close()) }()
		raw, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		require.Equal(t, http.StatusNoContent, resp.StatusCode, string(raw))
	}
	service := canvas.NewYjsService(canvasStore(owner.db), canvasfixture.RuntimeClient(t))
	_, err := service.Initialize(ctx, owner.actor, owner.doc.ID, 2)
	require.NoError(t, err)
	join := func() (*websocket.Conn, uuid.UUID, canvas.YjsState) {
		t.Helper()
		query := "?yjs_delta=1"
		if withScene {
			query = sceneQuery
		}
		socket, client := member.dialQuery(t, query), uuid.New()
		liveSend(t, socket, map[string]any{"type": "join", "protocol_version": 5, "client_id": client, "scope_id": member.actor.ScopeID, "csrf_token": member.auth.CSRFToken})
		state := readYjsUntil(t, socket, func(p yjsPacket) bool { return p.Type == "yjs_snapshot" }).State
		if withScene {
			connectScene(t, socket, state.Epoch)
		}
		return socket, client, state
	}
	socket, client, initial := join()
	require.True(t, initial.Document.Permissions.Write)
	submit := func(base canvas.YjsState, title string) yjsPacket {
		t.Helper()
		input := yjsEdit(t, base, node, title, false)
		input.SessionID = client
		input.Guard = &canvas.YjsWriteGuard{BaseSeq: base.CommitSeq}
		kind := "yjs_submit"
		if withScene {
			kind = "tldraw_commit"
		}
		liveSend(t, socket, map[string]any{"type": kind, "op_id": input.UpdateID.String(), "body": input})
		return readYjsUntil(t, socket, func(p yjsPacket) bool { return p.Type == "yjs_ack" || p.Type == "error" })
	}
	change("credits", `{"expected_revision":"0","member_revision":"1","action":"pause","reason":"暂停付费保留协同"}`)
	accepted := submit(initial, "暂停付费仍可编辑")
	require.NotNil(t, accepted.Receipt, accepted.Code)
	require.Equal(t, canvas.YjsReceiptStatusAccepted, accepted.Receipt.Status)
	edited, err := service.Load(ctx, owner.actor, owner.doc.ID)
	require.NoError(t, err)
	require.Greater(t, edited.CommitSeq, initial.CommitSeq)
	change("role", `{"expected_revision":"1","role":"viewer","reason":"交付后仅可预览"}`)
	denied := submit(edited, "降级后不可写")
	require.Equal(t, "canvas_read_only", denied.Code)
	_, _, reopened := join()
	require.True(t, reopened.Document.Permissions.Read)
	require.False(t, reopened.Document.Permissions.Write)
	require.Equal(t, edited.CommitSeq, reopened.CommitSeq)
}
