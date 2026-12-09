package http

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

type canvasGrantKey struct{}

// NewCanvasServiceMCP serves the Canvas audience with structured tool results.
// The executor shares the existing canvas transaction and does not call Go MCP.
func NewCanvasServiceMCP(tools []app.Tool, resolve func(context.Context, uuid.UUID) (domain.Grant, error), execute func(context.Context, string, domain.CallInput) (domain.CallReceipt, error)) http.Handler {
	server := mcp.NewServer(&mcp.Implementation{Name: "glowloom-canvas", Version: "1.0.0"}, nil)
	for _, tool := range tools {
		desc := tool.Descriptor
		annotations := annotationsForTool(desc)
		if desc.Name == "delete_elements" {
			annotations.DestructiveHint = boolPtr(true)
		}
		server.AddTool(&mcp.Tool{
			Name: desc.Name, Description: desc.Description, InputSchema: desc.Parameters,
			Annotations: annotations,
			Meta:        mcp.Meta{"effect": desc.Effect, "roles": desc.Roles, "billable": false},
		}, func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			grant, ok := ctx.Value(canvasGrantKey{}).(domain.Grant)
			if !ok || grant.Scope.CanvasID == nil {
				return canvasToolError("canvas_grant_invalid", nil), nil
			}
			args := req.Params.Arguments
			if len(args) == 0 {
				args = json.RawMessage(`{}`)
			}
			var identity struct {
				OperationID string `json:"operation_id"`
			}
			if err := json.Unmarshal(args, &identity); err != nil || (desc.Effect == "write" && strings.TrimSpace(identity.OperationID) == "") {
				return canvasToolError("invalid_canvas_input", nil), nil
			}
			callID := resolveMCPCallID(args)
			result, err := execute(ctx, desc.Name, domain.CallInput{
				Grant: grant, Input: args,
				Call: domain.CallIdentity{TaskID: grant.RootRunID.String(), CallID: callID.String(), CheckpointID: grant.SubmissionID.String(), Attempt: 1, ContractVersion: desc.ContractVersion, InputHash: domain.Hash(args)},
			})
			if err != nil {
				switch {
				case errors.Is(err, domain.ErrConflict):
					return canvasToolError("canvas_conflict", nil), nil
				case errors.Is(err, domain.ErrNotFound), errors.Is(err, domain.ErrGrant), errors.Is(err, domain.ErrBlocked), errors.Is(err, domain.ErrTerminal):
					return canvasToolError("canvas_grant_invalid", nil), nil
				case errors.Is(err, domain.ErrInvalid):
					return canvasToolError("invalid_canvas_input", nil), nil
				default:
					return canvasToolError("canvas_unavailable", nil), nil
				}
			}
			if result.Status != domain.CallStatusCompleted {
				return canvasToolError("invalid_canvas_input", result.Result), nil
			}
			return &mcp.CallToolResult{Content: []mcp.Content{}, StructuredContent: result.Result}, nil
		})
	}
	stream := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true, DisableLocalhostProtection: true})
	concurrency := make(chan struct{}, 64)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != "" {
			http.Error(w, "Canvas MCP requires an internal client", http.StatusForbidden)
			return
		}
		auth := r.Header.Values("Authorization")
		if len(auth) != 1 || !strings.HasPrefix(auth[0], "Bearer ") {
			http.Error(w, "Canvas grant required", http.StatusUnauthorized)
			return
		}
		id, err := uuid.Parse(strings.TrimPrefix(auth[0], "Bearer "))
		if err != nil || id == uuid.Nil {
			http.Error(w, "Canvas grant required", http.StatusUnauthorized)
			return
		}
		select {
		case concurrency <- struct{}{}:
			defer func() { <-concurrency }()
		default:
			http.Error(w, "Canvas MCP is busy", http.StatusServiceUnavailable)
			return
		}
		grant, err := resolve(r.Context(), id)
		if err != nil {
			code := status.Code(err)
			if code == codes.PermissionDenied || code == codes.Unauthenticated || errors.Is(err, domain.ErrGrant) {
				http.Error(w, "Canvas grant denied", http.StatusUnauthorized)
				return
			}
			http.Error(w, "Canvas authority unavailable", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		stream.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), canvasGrantKey{}, grant)))
	})
}

func canvasToolError(code string, details json.RawMessage) *mcp.CallToolResult {
	result := map[string]any{"code": code}
	if len(details) != 0 {
		result["details"] = details
	}
	return &mcp.CallToolResult{IsError: true, Content: []mcp.Content{&mcp.TextContent{Text: code}}, StructuredContent: result}
}
