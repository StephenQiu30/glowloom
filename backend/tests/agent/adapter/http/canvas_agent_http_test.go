package http_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

func TestCanvasAgentVersionIdentityRetryAndTerminalTask(t *testing.T) {
	board, id := uuid.New(), uuid.NewString()
	digest := strings.Repeat("b", 64)
	grant := domain.Grant{GrantID: uuid.New(), RootRunID: uuid.New(), SubmissionID: uuid.New(), Scope: domain.Scope{CanvasID: &board}}
	target := domain.CanvasImageTarget{CanvasID: board, PromptNodeID: uuid.New(), NodeID: uuid.New(), Revision: 3, CommitSeq: 5, ReceiptID: uuid.New()}
	reads := 0
	handler := agenthttp.NewCanvasImageAgent(func(_ context.Context, credential uuid.UUID) (domain.Grant, error) {
		if credential != grant.GrantID {
			return domain.Grant{}, domain.ErrGrant
		}
		return grant, nil
	}, func(_ context.Context, got domain.Grant, call domain.CallIdentity) (domain.CanvasImageTarget, error) {
		require.Equal(t, grant, got)
		require.Equal(t, grant.RootRunID.String(), call.TaskID)
		require.Equal(t, grant.SubmissionID.String(), call.CheckpointID)
		reads++
		if call.CallID != id || call.InputHash != digest {
			return domain.CanvasImageTarget{}, domain.ErrConflict
		}
		return target, nil
	})
	request := func(method, path, body string, change func(http.Header)) *httptest.ResponseRecorder {
		r := httptest.NewRequestWithContext(t.Context(), method, "http://canvas:4410"+path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+grant.GrantID.String())
		r.Header.Set("A2A-Version", "1.0")
		r.Header.Set("A2A-Extensions", "https://glowloom.dev/extensions/canvas-image-target/v1")
		r.Header.Set("Content-Type", "application/a2a+json")
		if change != nil {
			change(r.Header)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	card := request("GET", agenthttp.CanvasAgentCardPath, "", nil)
	require.Equal(t, 200, card.Code)
	require.Contains(t, card.Body.String(), "http://canvas:4410/internal/canvas-a2a")
	send := agenthttp.CanvasAgentPath + "/message:send"
	body := fmt.Sprintf(`{"message":{"messageId":"%s","contextId":"%s","role":"ROLE_USER","parts":[{"mediaType":"application/json","data":{"skill":"resolve-image-target","canvasId":"%s","inputHash":"%s"}}]}}`, id, grant.RootRunID, board, digest)
	for _, test := range []struct {
		change func(http.Header)
		code   int
		reason string
	}{
		{func(h http.Header) { h.Set("Authorization", "Bearer "+uuid.NewString()) }, 401, "denied"},
		{func(h http.Header) { h.Set("Origin", "https://example.org") }, 403, "internal client"},
		{func(h http.Header) { h.Set("A2A-Version", "0.3") }, 400, "VERSION_NOT_SUPPORTED"},
		{func(h http.Header) { h.Del("A2A-Extensions") }, 400, "EXTENSION_SUPPORT_REQUIRED"},
		{func(h http.Header) { h.Set("Content-Type", "text/plain") }, 400, "CONTENT_TYPE_NOT_SUPPORTED"},
	} {
		w := request("POST", send, body, test.change)
		require.Equal(t, test.code, w.Code)
		require.Contains(t, w.Body.String(), test.reason)
	}
	for _, bad := range []string{
		strings.Replace(body, board.String(), uuid.NewString(), 1),
		strings.Replace(body, grant.RootRunID.String(), uuid.NewString(), 1),
		strings.Replace(body, "resolve-image-target", "operation_confirm", 1),
		body + "{}",
		strings.Replace(body, "inputHash\":", "nodeId\":\"untrusted\",\"inputHash\":", 1),
	} {
		require.Equal(t, 400, request("POST", send, bad, nil).Code)
	}
	require.Zero(t, reads)
	first := request("POST", send, body, nil)
	require.Equal(t, 200, first.Code)
	require.Equal(t, "application/a2a+json", first.Header().Get("Content-Type"))
	replay := request("POST", send, body, nil)
	require.JSONEq(t, first.Body.String(), replay.Body.String())
	var out struct {
		Task json.RawMessage `json:"task"`
	}
	require.NoError(t, json.Unmarshal(first.Body.Bytes(), &out))
	path := agenthttp.CanvasAgentPath + "/tasks/" + id + "." + digest
	recovered := request("GET", path, "", nil)
	require.JSONEq(t, string(out.Task), recovered.Body.String())
	require.Contains(t, recovered.Body.String(), target.NodeID.String())
	require.NotContains(t, recovered.Body.String(), grant.GrantID.String())
	require.Contains(t, request("POST", path+":cancel", "{}", nil).Body.String(), "TASK_NOT_CANCELABLE")
	require.JSONEq(t, string(out.Task), request("GET", path, "", nil).Body.String())
	mismatch := request("POST", send, strings.Replace(body, digest, strings.Repeat("c", 64), 1), nil)
	require.Equal(t, 404, mismatch.Code)
	require.Contains(t, mismatch.Body.String(), "TASK_NOT_FOUND")
}
