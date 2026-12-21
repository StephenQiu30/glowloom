package canvas_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/config"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

type agentSessionTargetRuntime struct {
	agentpb.UnimplementedAgentRuntimeServer
	created atomic.Int32
	records sync.Map
}

func (r *agentSessionTargetRuntime) CreateSession(_ context.Context, in *agentpb.CreateSessionRequest) (*agentpb.SessionPayloadResponse, error) {
	r.created.Add(1)
	identity := in.GetIdentity()
	session := runtimeclient.SessionView{
		Id: uuid.NewSHA1(uuid.NameSpaceOID, []byte(in.GetRequestId())).String(), ActorId: identity.GetActorId(),
		OrgId: identity.GetOrgId(), ScopeId: identity.GetScopeId(), ProjectId: identity.GetProjectId(), Title: in.GetTitle(),
	}
	if canvasID := in.GetCanvasId(); canvasID != "" {
		session.CanvasId = &canvasID
	}
	raw, err := json.Marshal(session)
	if err != nil {
		return nil, err
	}
	r.records.Store(session.Id, raw)
	return &agentpb.SessionPayloadResponse{StatusCode: http.StatusCreated, PayloadJson: raw}, nil
}

func (r *agentSessionTargetRuntime) GetSession(_ context.Context, in *agentpb.GetSessionRequest) (*agentpb.SessionPayloadResponse, error) {
	raw, ok := r.records.Load(in.GetSessionId())
	if !ok {
		return &agentpb.SessionPayloadResponse{StatusCode: http.StatusNotFound}, nil
	}
	return &agentpb.SessionPayloadResponse{StatusCode: http.StatusOK, PayloadJson: raw.([]byte)}, nil
}

func TestTeamAgentSessionKeepsConversationPrivateAndSharesNewCanvas(t *testing.T) {
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	runtime := &agentSessionTargetRuntime{}
	server := grpc.NewServer()
	agentpb.RegisterAgentRuntimeServer(server, runtime)
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.Serve(listener) }()
	t.Cleanup(func() {
		server.Stop()
		require.NoError(t, <-serveDone)
	})

	owner, member, team, _ := newTeamLiveFixtures(t, func(cfg *config.Config) {
		cfg.AgentOrigin = "grpc://" + listener.Addr().String()
		cfg.AgentBusinessToken = uuid.NewString()
		cfg.AgentServiceToken = uuid.NewString()
	})
	call := func(f liveFixture, method, path string, input any, want int) []byte {
		t.Helper()
		raw, err := json.Marshal(input)
		require.NoError(t, err)
		req, err := http.NewRequestWithContext(t.Context(), method, f.server.URL+path, bytes.NewReader(raw))
		require.NoError(t, err)
		req.AddCookie(&http.Cookie{Name: "glowloom_session", Value: f.auth.Token})
		req.Header.Set("Origin", liveOrigin)
		req.Header.Set("X-CSRF-Token", f.auth.CSRFToken)
		req.Header.Set("Content-Type", "application/json")
		if method == http.MethodPost {
			key := uuid.New()
			if body, ok := input.(map[string]any); ok {
				if id, ok := body["request_id"].(uuid.UUID); ok {
					key = id
				}
			}
			req.Header.Set("Idempotency-Key", key.String())
		}
		req.Header.Set("X-Creation-Scope", f.actor.ScopeID.String())
		resp, err := f.server.Client().Do(req)
		require.NoError(t, err)
		defer func() { require.NoError(t, resp.Body.Close()) }()
		result, err := io.ReadAll(resp.Body)
		require.NoError(t, err)
		require.Equal(t, want, resp.StatusCode, string(result))
		return result
	}

	sessions := "/api/projects/" + owner.doc.ProjectID.String() + "/agent/sessions"
	canvas := "/api/canvases/" + owner.doc.ID.String()
	original := call(owner, http.MethodGet, canvas, nil, 200)
	create := map[string]any{"request_id": uuid.New(), "title": "私人草稿", "create_private_canvas": true}
	var session, replay runtimeclient.SessionView
	require.NoError(t, json.Unmarshal(call(member, http.MethodPost, sessions, create, 201), &session))
	require.NotNil(t, session.CanvasId)
	require.NoError(t, json.Unmarshal(call(member, http.MethodPost, sessions, create, 201), &replay))
	require.Equal(t, session, replay)
	var reopened runtimeclient.SessionView
	require.NoError(t, json.Unmarshal(call(member, http.MethodGet, sessions+"/"+session.Id, nil, 200), &reopened))
	require.Equal(t, session.CanvasId, reopened.CanvasId)
	require.Equal(t, member.actor.ID.String(), session.ActorId)
	require.Equal(t, owner.doc.ProjectID.String(), session.ProjectId)
	require.Equal(t, member.actor.ScopeID.String(), session.ScopeId)
	sharedID := uuid.MustParse(*session.CanvasId)
	location := "/api/canvas-locations/" + sharedID.String()
	var target canvasapp.Location
	require.NoError(t, json.Unmarshal(call(member, http.MethodGet, location, nil, 200), &target))
	require.Equal(t, member.actor.ScopeID, target.ScopeID)
	require.Equal(t, owner.doc.ProjectID, target.ProjectID)
	require.NotEqual(t, owner.doc.ID, sharedID)
	personal := member
	personal.actor.ScopeID, personal.actor.OrgID = identityfixture.Scope(t, member.db, member.actor.ID), member.auth.User.OrgID
	sharedPath := "/api/canvases/" + sharedID.String()
	call(personal, http.MethodGet, sharedPath, nil, 404)
	call(owner, http.MethodGet, sessions+"/"+session.Id, nil, 404)
	empty := call(owner, http.MethodGet, sharedPath, nil, 200)
	require.Contains(t, string(empty), "对话画布")
	require.NotContains(t, string(empty), "私人草稿")
	require.NotContains(t, string(empty), "协同文本")

	// The grant keeps its source and payer; the free host tool resolves a new canvas in that project.
	dbURL, err := url.Parse(os.Getenv("GLOWLOOM_TEST_CANVAS_DB_DSN"))
	require.NoError(t, err)
	limited := agentfixture.BusinessDatabase(t, dbURL)
	b := agentwire.NewBoundary(limited, nil).WithCanvasRuntime(canvasfixture.RuntimeClient(t))
	source := domain.Scope{ActorID: member.actor.ID, OrgID: member.actor.OrgID, ScopeID: member.actor.ScopeID, ProjectID: owner.doc.ProjectID, CanvasID: &sharedID}
	admission := domain.Admission{RootRunID: uuid.New(), SessionID: uuid.MustParse(session.Id), SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: domain.Hash([]byte("team draft")), Scope: source}
	require.NoError(t, b.Store.AdmitRun(t.Context(), admission))
	grant, err := b.Store.RegisterGrant(t.Context(), domain.GrantRequest{RootRunID: admission.RootRunID, SubmissionID: admission.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(t, err)
	require.Equal(t, source, grant.Scope)
	snapshot, err := b.Capabilities.RunSnapshot(t.Context(), grant)
	require.NoError(t, err)
	projectFacts, err := json.Marshal(snapshot.(map[string]any)["project"])
	require.NoError(t, err)
	require.Contains(t, string(projectFacts), source.ProjectID.String())
	targetFacts, err := json.Marshal(snapshot.(map[string]any)["active_canvas"])
	require.NoError(t, err)
	require.Contains(t, string(targetFacts), sharedID.String())
	cards, err := json.Marshal(map[string]any{"operation_id": uuid.New(), "source_run_id": admission.RootRunID, "cards": []map[string]string{{"kind": "script", "title": "团队手稿", "text": "只在新建的团队画布写一张卡。"}}})
	require.NoError(t, err)
	input := domain.CallInput{Grant: grant, Call: domain.CallIdentity{TaskID: "host", CallID: "append", CheckpointID: "draft", Attempt: 1, ContractVersion: "v1", InputHash: domain.Hash(cards)}, Input: cards}
	_, err = b.AtomicTool(t.Context(), "canvas_append_drafts", input)
	require.NoError(t, err)
	var draft canvasapp.DocumentDTO
	require.NoError(t, json.Unmarshal(call(member, http.MethodGet, sharedPath, nil, 200), &draft))
	require.Len(t, draft.Nodes, 1)
	edit := canvasfixture.Field(draft.Nodes[0].ID, []string{"title"}, "作者改写的标题")
	edit.Expected, err = json.Marshal(draft.Nodes[0].Title)
	require.NoError(t, err)
	present := true
	edit.ExpectedExists = &present
	_, err = canvasfixture.NewEditService(canvasStore(limited)).Edit(t.Context(), member.actor, sharedID, uuid.NewString(), canvasfixture.EditInput{
		Operations: []canvasdomain.Operation{edit},
	})
	require.NoError(t, err)
	_, err = b.AtomicTool(t.Context(), "canvas_append_drafts", input)
	require.NoError(t, err)
	work := call(owner, http.MethodGet, sharedPath, nil, 200)
	require.Contains(t, string(work), "作者改写的标题")
	require.JSONEq(t, string(original), string(call(member, http.MethodGet, canvas, nil, 200)))

	var shared runtimeclient.SessionView
	require.NoError(t, json.Unmarshal(call(member, http.MethodPost, sessions, map[string]any{"request_id": uuid.New(), "title": "已有团队画布", "canvas_id": owner.doc.ID}, 201), &shared))
	require.NotNil(t, shared.CanvasId)
	require.Equal(t, owner.doc.ID.String(), *shared.CanvasId)
	require.EqualValues(t, 3, runtime.created.Load())

	call(owner, http.MethodPost, "/api/teams/"+team.String()+"/members/"+member.actor.ID.String()+"/remove",
		map[string]string{"expected_revision": "1", "reason": "本次团队合作已经结束"}, 204)
	call(member, http.MethodGet, "/api/canvas-locations/"+owner.doc.ID.String(), nil, 404)
	call(member, http.MethodGet, sessions+"/"+session.Id, nil, 404)
	_, err = b.Capabilities.RunSnapshot(t.Context(), grant)
	require.Error(t, err)
	require.JSONEq(t, string(original), string(call(owner, http.MethodGet, canvas, nil, 200)))
	call(member, http.MethodGet, sharedPath, nil, 404)
	require.JSONEq(t, string(work), string(call(owner, http.MethodGet, sharedPath, nil, 200)))
}
