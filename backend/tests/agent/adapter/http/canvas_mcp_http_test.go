package http_test

import (
	"context"
	"encoding/json"
	stdhttp "net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

func TestInternalCanvasMCPEndpointBelongsToCanvas(t *testing.T) {
	gin.SetMode(gin.TestMode)
	const path = "/internal/canvas-mcp"
	token, document := uuid.New(), uuid.New()
	canvas := agenthttp.NewCanvasServiceMCP([]app.Tool{{Descriptor: app.ToolDescriptor{
		Name: "create_scene", Effect: "write", ContractVersion: "v1",
		Parameters: json.RawMessage(`{"type":"object","properties":{"operation_id":{"type":"string"}}}`),
	}}}, func(_ context.Context, id uuid.UUID) (domain.Grant, error) {
		if id != token {
			return domain.Grant{}, domain.ErrGrant
		}
		return domain.Grant{GrantID: id, RootRunID: uuid.New(), SubmissionID: uuid.New(), Scope: domain.Scope{CanvasID: &document}}, nil
	}, func(_ context.Context, tool string, in domain.CallInput) (domain.CallReceipt, error) {
		require.Equal(t, "create_scene", tool)
		require.Equal(t, token, in.Grant.GrantID)
		require.Equal(t, &document, in.Grant.Scope.CanvasID)
		return domain.CallReceipt{CallResult: domain.CallResult{
			Status: domain.CallStatusFailed,
			Result: json.RawMessage(`{"code":"scene_validation_failed","errors":[{"path":"edges[0]","code":"sticky_note_cannot_connect"}]}`),
		}}, nil
	}, nil)
	backend := gin.New()
	agenthttp.
		NewBusinessHandler(nil, app.Capabilities{}, strings.Repeat("b", 32)).Register(backend)

	send := func(service stdhttp.Handler, bearer, body string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequestWithContext(t.Context(), stdhttp.MethodPost, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json, text/event-stream")
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		res := httptest.NewRecorder()
		service.ServeHTTP(res, req)
		return res
	}
	const list = `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`
	require.Equal(t, stdhttp.StatusNotFound, send(backend, token.String(), list).Code)
	require.Equal(t, stdhttp.StatusUnauthorized, send(canvas, "", list).Code)
	require.Equal(t, stdhttp.StatusUnauthorized, send(canvas, uuid.NewString(), list).Code)

	listed := send(canvas, token.String(), list)
	require.Equal(t, stdhttp.StatusOK, listed.Code, listed.Body.String())
	require.Contains(t, listed.Body.String(), `"create_scene"`)
	call := send(canvas, token.String(), `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_scene","arguments":{"operation_id":"`+uuid.NewString()+`"}}}`)
	require.Equal(t, stdhttp.StatusOK, call.Code, call.Body.String())
	require.Contains(t, call.Body.String(), `"isError":true`)
	require.Contains(t, call.Body.String(), `"structuredContent":`)
	require.Contains(t, call.Body.String(), "sticky_note_cannot_connect")
}
