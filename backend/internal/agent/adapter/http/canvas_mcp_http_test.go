package http

import (
	"bytes"
	"context"
	"encoding/json"
	stdhttp "net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

func TestInternalCanvasMCPEndpoint(t *testing.T) {
	gin.SetMode(gin.TestMode)
	token := strings.Repeat("c", 32)
	canvasTools := []app.Tool{
		{
			Descriptor: app.ToolDescriptor{
				Name:        "read_guide",
				Description: "Read canvas guide",
				Effect:      "read",
				Roles:       []string{"producer"},
				Parameters:  json.RawMessage(`{"type":"object","properties":{"topics":{"type":"array","items":{"type":"string"}}}}`),
			},
			Execute: func(_ context.Context, _ domain.Scope, _ uuid.UUID, _ json.RawMessage) (domain.CallResult, error) {
				return domain.CallResult{Status: domain.CallStatusCompleted, Result: json.RawMessage(`{"topics":["quickstart"],"guide":"ok"}`)}, nil
			},
		},
		{
			Descriptor: app.ToolDescriptor{
				Name:        "create_scene",
				Description: "Create declarative canvas scene",
				Effect:      "write",
				Roles:       []string{"producer"},
				Parameters:  json.RawMessage(`{"type":"object","properties":{"nodes":{"type":"array"}}}`),
			},
			Execute: func(_ context.Context, _ domain.Scope, _ uuid.UUID, _ json.RawMessage) (domain.CallResult, error) {
				return domain.CallResult{
					Status: domain.CallStatusFailed,
					Result: json.RawMessage(`{"ok":false,"code":"scene_validation_failed","errors":[{"path":"edges[0]","code":"sticky_note_cannot_connect","message":"便签不可连线"}]}`),
				}, nil
			},
		},
	}

	router := gin.New()
	NewBusinessHandler(nil, app.Capabilities{}, token).WithCanvasMCP(canvasTools, nil).Register(router)

	// 1. Unauthorized call rejected
	unauth := httptest.NewRequestWithContext(t.Context(), stdhttp.MethodPost, "/internal/canvas-mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	unauthRec := httptest.NewRecorder()
	router.ServeHTTP(unauthRec, unauth)
	if unauthRec.Code != stdhttp.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", unauthRec.Code)
	}

	// 2. Authorized tools/list returns Canvas MCP tools with _meta
	listReq := httptest.NewRequestWithContext(t.Context(), stdhttp.MethodPost, "/internal/canvas-mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	listReq.Header.Set("Authorization", "Bearer "+token)
	listReq.Header.Set("X-Agent-Audience", "agent-business")
	listReq.Header.Set("Content-Type", "application/json")
	listReq.Header.Set("Accept", "application/json, text/event-stream")
	listReq.Header.Set("X-Glowloom-Actor-Id", uuid.New().String())
	listReq.Header.Set("X-Glowloom-Org-Id", uuid.New().String())
	listReq.Header.Set("X-Glowloom-Scope-Id", uuid.New().String())
	listReq.Header.Set("X-Glowloom-Project-Id", uuid.New().String())
	listRec := httptest.NewRecorder()
	router.ServeHTTP(listRec, listReq)
	if listRec.Code != stdhttp.StatusOK {
		t.Fatalf("expected 200 for canvas-mcp tools/list, got %d: %s", listRec.Code, listRec.Body.String())
	}
	if !strings.Contains(listRec.Body.String(), `"read_guide"`) || !strings.Contains(listRec.Body.String(), `"create_scene"`) {
		t.Fatalf("expected canvas tools in tools/list response: %s", listRec.Body.String())
	}

	// 3. Validation error returned with isError=true and structured report for LLM self-repair
	callReq := httptest.NewRequestWithContext(t.Context(), stdhttp.MethodPost, "/internal/canvas-mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_scene","arguments":{"nodes":[]}}}`))
	callReq.Header.Set("Authorization", "Bearer "+token)
	callReq.Header.Set("X-Agent-Audience", "agent-business")
	callReq.Header.Set("Content-Type", "application/json")
	callReq.Header.Set("Accept", "application/json, text/event-stream")
	callReq.Header.Set("X-Glowloom-Actor-Id", uuid.New().String())
	callReq.Header.Set("X-Glowloom-Org-Id", uuid.New().String())
	callReq.Header.Set("X-Glowloom-Scope-Id", uuid.New().String())
	callReq.Header.Set("X-Glowloom-Project-Id", uuid.New().String())
	callRec := httptest.NewRecorder()
	router.ServeHTTP(callRec, callReq)
	if callRec.Code != stdhttp.StatusOK {
		t.Fatalf("expected 200 JSON-RPC envelope, got %d: %s", callRec.Code, callRec.Body.String())
	}
	if !strings.Contains(callRec.Body.String(), `"isError":true`) || !strings.Contains(callRec.Body.String(), `sticky_note_cannot_connect`) {
		t.Fatalf("expected structured validation error in tool result: %s", callRec.Body.String())
	}
}
