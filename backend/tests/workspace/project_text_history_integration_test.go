package workspace_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

type textHistoryRuntime struct {
	sessions        map[string]runtimeclient.SessionView
	runs            map[string]runtimeclient.RunSnapshot
	calls           map[string]int
	beforeNextFrame func()
}

// This runtime deliberately returns the stored, unredacted model output. The public
// Go handler must independently check the evidence before delivering each response.
func (r *textHistoryRuntime) Request(_ context.Context, operation string, params map[string]string, _ url.Values, _ any, _ string) (*http.Response, error) {
	r.calls[operation]++
	run := r.runs[params["rid"]]
	var output any
	switch operation {
	case "getAgentSession":
		output = r.sessions[params["sid"]]
	case "listAgentSessions":
		var sessions []runtimeclient.SessionView
		for _, sid := range r.sessions {
			sessions = append(sessions, sid)
		}
		output = runtimeclient.SessionPage{Items: sessions}
	case "getAgentRun":
		output = run
	case "getAgentMessage":
		output = run.MessagesPage.Items[0]
	case "listAgentMessages":
		output = run.MessagesPage
	case "listAgentRuns":
		var runs []runtimeclient.RunSummary
		for _, snapshot := range r.runs {
			if snapshot.SessionId == params["sid"] {
				runs = append(runs, runtimeclient.RunSummary{RootRunId: snapshot.RootRunId, SessionId: snapshot.SessionId, Status: snapshot.State.Status, InputExcerpt: snapshot.Goal})
			}
		}
		output = runtimeclient.RunPage{Items: runs}
	case "subscribeAgentEvents":
		frame := "data: " + run.Goal + "\n\n"
		var source io.Reader = strings.NewReader(frame)
		if r.beforeNextFrame != nil {
			before := r.beforeNextFrame
			r.beforeNextFrame = nil
			source = io.MultiReader(strings.NewReader("data: first-visible-frame\n\n"), &nextEvidenceFrame{before: before, frame: strings.NewReader(frame)})
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(source)}, nil
	default:
		return nil, fmt.Errorf("unexpected Agent operation %q", operation)
	}
	data, err := json.Marshal(output)
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(data))}, nil
}

type nextEvidenceFrame struct {
	before func()
	frame  *strings.Reader
}

func (f *nextEvidenceFrame) Read(b []byte) (int, error) {
	if f.before != nil {
		f.before()
		f.before = nil
	}
	return f.frame.Read(b)
}

func (r *textHistoryRuntime) save(run domain.Admission, body string) {
	rid, sid := run.RootRunID.String(), run.SessionID.String()
	snapshot := runtimeclient.RunSnapshot{RootRunId: rid, SessionId: sid, SubmissionId: run.SubmissionID.String(), Goal: body, SnapshotCursor: "2:0", Manifest: map[string]any{"compiled": body},
		State: runtimeclient.AgentState{Status: "completed", ExecutionRevision: 2}, Events: []runtimeclient.CommittedEvent{{EventType: "terminal", Payload: map[string]any{"text": body}}},
		MessagesPage: runtimeclient.MessagePage{Through: "2", Items: []runtimeclient.PublicMessage{{MessageId: "m1", Content: body, RunId: rid, Kind: "assistant", Sequence: "2"}}}}
	r.runs[rid] = snapshot
	r.sessions[sid] = runtimeclient.SessionView{Id: sid, ActorId: run.Scope.ActorID.String(), ScopeId: run.Scope.ScopeID.String(), OrgId: run.Scope.OrgID.String(), ProjectId: run.Scope.ProjectID.String(), Title: "私有会话", Run: &snapshot}
}

func TestProjectTextWithdrawalFiltersAgentHistoryAndLiveEvents(t *testing.T) {
	c, library := projectTextFixture(t)
	const secret = "撤回资料中月台交接的唯一对白"
	item := c.asset(library, "演员通告", secret)
	queued := c.register(item, 1, uuid.NewString())
	c.run(c.job(queued.CandidateVersionID))
	published := c.change(c.current(queued.ID), "publish")
	hits := c.search(secret)
	require.Len(t, hits.Items, 1)
	before := c.admit(uuid.New())
	cited := c.admit(before.SessionID)
	verify := c.readReceipt(cited, hits.Items[0].Reference)
	require.NoError(t, verify())
	after := c.admit(cited.SessionID)
	fresh := c.admit(uuid.New())
	runtime := &textHistoryRuntime{sessions: map[string]runtimeclient.SessionView{}, runs: map[string]runtimeclient.RunSnapshot{}, calls: map[string]int{}}
	runtime.save(before, "同一会话的早期独立运行")
	runtime.save(cited, secret)
	runtime.save(after, secret)
	runtime.save(fresh, "独立新会话的回复")
	boundary := agentwire.NewBoundary(c.db, nil)
	router := gin.New()
	router.Use(httpapi.Middleware(workspaceTestOrigin), func(g *gin.Context) { g.Set("principal", c.actor); g.Next() })
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).WithRunEvidence(boundary.RunEvidenceCurrent).Register(router.Group("/api"))
	base := "/api/projects/" + c.project.String() + "/agent/sessions"
	session := base + "/" + cited.SessionID.String()
	run := func(v domain.Admission) string {
		return base + "/" + v.SessionID.String() + "/runs/" + v.RootRunID.String()
	}
	get := func(path string, status int) string {
		t.Helper()
		r := projectHTTPRequest(c.ctx, router, http.MethodGet, path, "", nil)
		require.Equal(t, status, r.Code, "%s: %s", path, r.Body.String())
		return r.Body.String()
	}
	paths := []string{base, session, session + "/runs", run(cited), run(cited) + "/messages", run(cited) + "/messages/m1", run(cited) + "/events", run(after)}
	for _, path := range paths {
		require.Contains(t, get(path, 200), secret, path)
	}

	// Revoke between two complete SSE frames. The earlier frame was public before withdrawal.
	runtime.beforeNextFrame = func() { c.change(published, "withdraw") }
	stream := get(run(cited)+"/events", 200)
	require.Contains(t, stream, "first-visible-frame")
	require.NotContains(t, stream, secret)
	for _, path := range paths {
		want := http.StatusOK
		if strings.HasSuffix(path, "/messages/m1") {
			want = http.StatusNotFound
		}
		require.NotContains(t, get(path, want), secret, path)
	}
	var sanitized runtimeclient.RunSnapshot
	require.NoError(t, json.Unmarshal([]byte(get(run(cited), 200)), &sanitized))
	require.Equal(t, cited.RootRunID.String(), sanitized.RootRunId)
	require.Equal(t, "completed", sanitized.State.Status)
	require.Empty(t, sanitized.MessagesPage.Items)
	require.Empty(t, sanitized.Events)
	require.NotNil(t, sanitized.HistoryIncomplete)
	require.True(t, *sanitized.HistoryIncomplete)
	require.Contains(t, get(run(before), 200), "同一会话的早期独立运行")
	require.Contains(t, get(session+"/runs", 200), "同一会话的早期独立运行")
	require.Contains(t, get(run(fresh)+"/messages/m1", 200), "独立新会话的回复")
	for _, op := range []string{"getAgentSession", "getAgentRun", "listAgentMessages", "getAgentMessage", "listAgentRuns", "subscribeAgentEvents", "listAgentSessions"} {
		require.GreaterOrEqual(t, runtime.calls[op], 2, op)
	}
}
