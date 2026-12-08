package canvas_test

import (
	"bytes"
	"encoding/json"
	"os/exec"
	"reflect"
	"strings"
	"testing"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

func guardedNodeUpdate(t *testing.T, state canvas.YjsState, node, client uuid.UUID, change map[string]any) canvas.YjsUpdate {
	t.Helper()
	change["state"], change["nodeId"] = state.State, node
	body, err := json.Marshal(change)
	if err != nil {
		t.Fatal(err)
	}
	command := exec.CommandContext(t.Context(), "node", "../../../canvas/tests/service-fixture.mjs")
	command.Stdin = bytes.NewReader(body)
	output, err := command.Output()
	if err != nil {
		t.Fatal(err)
	}
	update := canvas.YjsUpdate{
		Epoch: state.Epoch, SessionID: client, UpdateID: uuid.New(),
		Guard: &canvas.YjsWriteGuard{BaseSeq: state.CommitSeq},
	}
	if err := json.Unmarshal(output, &update); err != nil {
		t.Fatal(err)
	}
	return update
}

func TestYjsTwoAccountsGuardConflictingWritesAndRetryOriginal(t *testing.T) {
	address := canvasfixture.RuntimeURL(t)
	first, second, _, node := newTeamLiveFixtures(t, func(cfg *config.Config) {
		cfg.CanvasRuntimeURL, cfg.CanvasRuntimeToken = address, canvasfixture.RuntimeToken
	})
	clientA, clientB := uuid.New(), uuid.New()
	join := func(f liveFixture, client uuid.UUID, protocol int) (*websocket.Conn, canvas.YjsState) {
		t.Helper()
		socket := f.dialQuery(t, "?yjs_delta=1")
		liveSend(t, socket, map[string]any{"type": "join", "protocol_version": protocol, "client_id": client, "scope_id": f.actor.ScopeID, "csrf_token": f.auth.CSRFToken})
		p := readYjsUntil(t, socket, func(p yjsPacket) bool { return p.Type == "yjs_snapshot" })
		return socket, p.State
	}
	a, initial := join(first, clientA, canvas.ProtocolVersion)
	b, _ := join(second, clientB, canvas.ProtocolVersion)
	s := canvas.NewYjsService(canvasStore(first.db), canvasfixture.RuntimeClient(t))
	load := func() canvas.YjsState {
		t.Helper()
		state, err := s.Load(t.Context(), first.actor, first.doc.ID)
		if err != nil {
			t.Fatal(err)
		}
		return state
	}
	findNode := func(state canvas.YjsState) *canvas.NodeDTO {
		for _, item := range state.Document.Nodes {
			if item.ID == node {
				return &item
			}
		}
		return nil
	}
	request := func(socket *websocket.Conn, op string, update canvas.YjsUpdate, status, code string) canvas.YjsReceipt {
		t.Helper()
		liveSend(t, socket, map[string]any{"type": op, "op_id": update.UpdateID.String(), "body": update})
		p := readYjsUntil(t, socket, func(p yjsPacket) bool {
			return p.Type == "yjs_ack" || p.Type == "error" || p.Type == "yjs_not_found"
		})
		if p.Receipt == nil || string(p.Receipt.Status) != status || p.Receipt.Code != code {
			t.Fatalf("wanted %s %s, got %s %s %+v", status, code, p.Type, p.Code, p.Receipt)
		}
		if p.Receipt.UpdateID != update.UpdateID || p.Receipt.PayloadHash != update.PayloadHash {
			t.Fatal("receipt changed request identity", p.Receipt)
		}
		return *p.Receipt
	}
	edit := func(state canvas.YjsState, client uuid.UUID, fields map[string]any) canvas.YjsUpdate {
		t.Helper()
		return guardedNodeUpdate(t, state, node, client, map[string]any{"nodeEdit": fields})
	}
	changeTitle := func(state canvas.YjsState, client uuid.UUID, title string) canvas.YjsUpdate {
		return edit(state, client, map[string]any{"title": title})
	}
	move := func(state canvas.YjsState, client uuid.UUID, x, y int) canvas.YjsUpdate {
		return edit(state, client, map[string]any{"position": map[string]int{"x": x, "y": y}})
	}

	withoutGuard := changeTitle(initial, clientA, "未提供基线")
	withoutGuard.Guard = nil
	request(a, "yjs_submit", withoutGuard, "rejected", "WRITE_BASE_REQUIRED")

	titleA, titleB := changeTitle(initial, clientA, "甲的标题"), changeTitle(initial, clientB, "乙的标题")
	firstReceipt := request(a, "yjs_submit", titleA, "accepted", "")
	rejectedTitle := request(b, "yjs_submit", titleB, "rejected", "FIELD_CONFLICT")
	afterTitle := load()
	if afterTitle.CommitSeq != firstReceipt.CommitSeq || findNode(afterTitle).Title != "甲的标题" {
		t.Fatal("mutually exclusive title did not settle on the first commit")
	}
	if err := first.db.Exec(`UPDATE canvas.collab_document SET commit_seq=commit_seq+1 WHERE document_id=?`, first.doc.ID).Error; err == nil || !strings.Contains(err.Error(), "guarded Yjs acceptance") {
		t.Fatalf("unguarded old write path was not fenced: %v", err)
	}
	// A queued action may depend on the exact preceding write from its own browser.
	follow := changeTitle(afterTitle, clientA, "甲继续输入")
	follow.Guard = &canvas.YjsWriteGuard{BaseSeq: initial.CommitSeq, AfterUpdateID: &titleA.UpdateID}
	request(a, "yjs_submit", follow, "accepted", "")

	dragBase := load()
	moveB := move(dragBase, clientB, 320, 180)
	request(b, "yjs_submit", moveB, "accepted", "")
	afterDrag := load()
	// The second Yjs delta is built after observing the new CRDT values, but its
	// intended position was chosen at pointer-down against the older version.
	moveA := edit(afterDrag, clientA, map[string]any{
		"position": map[string]int{"x": 560, "y": 260},
		"title":    "不应部分提交",
	})
	moveA.Guard.BaseSeq = dragBase.CommitSeq
	request(a, "yjs_submit", moveA, "rejected", "FIELD_CONFLICT")
	if landed := load(); landed.CommitSeq != afterDrag.CommitSeq || findNode(landed).X != 320 || findNode(landed).Y != 180 || findNode(landed).Title != findNode(afterDrag).Title {
		t.Fatal("stale drag overwrote the accepted position")
	}

	// Compatible writes merge even from the same prefix, with ABA detected for
	// the protected field independently of its current value.
	titleBefore := load()
	late := changeTitle(titleBefore, clientB, "旧基线准备的标题")
	request(a, "yjs_submit", changeTitle(titleBefore, clientA, "中间标题"), "accepted", "")
	request(a, "yjs_submit", changeTitle(load(), clientA, findNode(titleBefore).Title), "accepted", "")
	request(b, "yjs_submit", late, "rejected", "FIELD_CONFLICT")
	compatible := move(titleBefore, clientB, 360, 200)
	request(b, "yjs_submit", compatible, "accepted", "")

	beforeDelete := load()
	lateEdit := changeTitle(beforeDelete, clientB, "被删节点上的修改")
	lateErase := guardedNodeUpdate(t, beforeDelete, node, clientB, map[string]any{"eraseText": true})
	deleteNode := edit(beforeDelete, clientA, map[string]any{"remove": true})
	request(b, "yjs_submit", changeTitle(beforeDelete, clientB, "删除之前已保存"), "accepted", "")
	deleted := request(a, "yjs_submit", deleteNode, "accepted", "")
	request(b, "yjs_submit", lateEdit, "rejected", "TARGET_DELETED")
	request(b, "yjs_submit", lateErase, "rejected", "TARGET_DELETED")

	_ = a.Close(websocket.StatusNormalClosure, "retry accepted update")
	_ = b.Close(websocket.StatusNormalClosure, "retry rejected update")
	a, snapshot := join(first, clientA, canvas.ReadOnlyProtocolVersion)
	if snapshot.Document.Permissions.Write || findNode(snapshot) != nil {
		t.Fatal("old protocol should only receive the committed read view")
	}
	cannotWrite := deleteNode
	cannotWrite.UpdateID = uuid.New()
	liveSend(t, a, map[string]any{"type": "yjs_submit", "op_id": cannotWrite.UpdateID, "body": cannotWrite})
	if denied := readYjsUntil(t, a, func(p yjsPacket) bool { return p.Type == "error" }); denied.Code != "canvas_read_only" {
		t.Fatal("old protocol admitted a new write", denied.Code)
	}
	b, snapshot = join(second, clientB, canvas.ProtocolVersion)
	replayedDelete := request(a, "yjs_resolve", deleteNode, "accepted", "")
	replayedRejection := request(b, "yjs_submit", titleB, "rejected", "FIELD_CONFLICT")
	if !reflect.DeepEqual(replayedDelete, deleted) || !reflect.DeepEqual(replayedRejection, rejectedTitle) {
		t.Fatal("reconnect changed durable receipts")
	}
	head := load()
	if head.CommitSeq != deleted.CommitSeq || snapshot.CommitSeq != head.CommitSeq || findNode(head) != nil || !bytes.Equal(snapshot.State, head.State) {
		t.Fatal("database, reconnect snapshot and committed deletion diverged")
	}
}

func TestYjsGuardsSecondaryCanvasTitle(t *testing.T) {
	address := canvasfixture.RuntimeURL(t)
	first, second, _, _ := newTeamLiveFixtures(t, func(cfg *config.Config) {
		cfg.CanvasRuntimeURL, cfg.CanvasRuntimeToken = address, canvasfixture.RuntimeToken
	})
	store := canvasStore(first.db)
	doc, err := canvas.NewService(store).Create(t.Context(), first.actor, first.doc.ProjectID, uuid.NewString(), canvas.CreateInput{Name: "共享副画布"})
	if err != nil {
		t.Fatal(err)
	}
	service := canvas.NewYjsService(store, canvasfixture.RuntimeClient(t))
	base, err := service.Initialize(t.Context(), first.actor, doc.ID, canvas.Revision(doc.Revision))
	if err != nil {
		t.Fatal(err)
	}
	a := guardedNodeUpdate(t, base, uuid.Nil, uuid.New(), map[string]any{"title": "甲的画布名"})
	b := guardedNodeUpdate(t, base, uuid.Nil, uuid.New(), map[string]any{"title": "乙的画布名"})
	if receipt, err := service.Submit(t.Context(), first.actor, doc.ID, a); err != nil || receipt.Status != "accepted" {
		t.Fatal(receipt, err)
	}
	if receipt, err := service.Submit(t.Context(), second.actor, doc.ID, b); err != nil || receipt.Status != "rejected" || receipt.Code != "FIELD_CONFLICT" {
		t.Fatal(receipt, err)
	}
	confirmed, err := service.Load(t.Context(), second.actor, doc.ID)
	if err != nil || confirmed.Document.Name != "甲的画布名" || confirmed.CommitSeq != 1 {
		t.Fatal(confirmed.Document.Name, confirmed.CommitSeq, err)
	}
}
