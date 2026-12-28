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

type canvasReceiptReader func(context.Context, domain.Grant, domain.CallIdentity) (domain.CallReceipt, error)

// NewCanvasServiceMCP serves the Canvas audience with structured tool results.
func NewCanvasServiceMCP(
	tools []app.Tool,
	resolve func(context.Context, uuid.UUID) (domain.Grant, error),
	execute func(context.Context, string, domain.CallInput) (domain.CallReceipt, error),
	read canvasReceiptReader,
) http.Handler {
	server := mcp.NewServer(&mcp.Implementation{Name: "glowloom-canvas", Version: "1.0.0"}, nil)
	writes := make(map[string]bool)
	for _, tool := range tools {
		desc := tool.Descriptor
		writes[desc.Name] = desc.Effect == "write"
		meta := mcp.Meta{
			"effect":     desc.Effect,
			"roles":      desc.Roles,
			"billable":   false,
			"idempotent": desc.Replay == "idempotent",
			"rebasable":  desc.Effect == "write" && desc.Name != "delete_elements" && desc.Name != "document_commit",
		}
		if desc.Replay != "" && desc.ContractVersion != "" {
			meta[capabilityMeta] = capabilityContract(desc)
		}
		annotations := annotationsForTool(desc)
		if desc.Name == "delete_elements" {
			annotations.DestructiveHint = boolPtr(true)
		}
		server.AddTool(&mcp.Tool{
			Name: desc.Name, Description: desc.Description, InputSchema: desc.Parameters,
			Annotations: annotations,
			Meta:        meta,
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
			callID, contractErr := resolveVersionedCall(grant.RootRunID, desc, req.Params, args)
			if contractErr != nil {
				return canvasToolError("capability_contract_mismatch", nil), nil
			}
			inputHash := domain.Hash(args)
			result, err := execute(ctx, desc.Name, domain.CallInput{
				Grant: grant, Input: args,
				Call: domain.CallIdentity{TaskID: grant.RootRunID.String(), CallID: callID.String(), CheckpointID: grant.SubmissionID.String(), Attempt: 1, ContractVersion: desc.ContractVersion, InputHash: inputHash},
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
			out := &mcp.CallToolResult{Content: []mcp.Content{}, StructuredContent: result.Result}
			if desc.Effect == "write" {
				out.Meta = verifiedToolReceipt(result, grant, desc.Name, callID, inputHash)
				if out.Meta == nil {
					return nil, errors.New("canvas_receipt_unconfirmed")
				}
			}
			return out, nil
		})
	}
	if read != nil {
		registerCanvasReceipts(server, read, writes)
	}
	stream := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true, DisableLocalhostProtection: true})
	return withCanvasGrant(resolve, stream)
}

// Both protocols require a short-lived Canvas grant. The caller's project
// credentials are never accepted by either service.
func withCanvasGrant(resolve func(context.Context, uuid.UUID) (domain.Grant, error), next http.Handler) http.Handler {
	concurrency := make(chan struct{}, 64)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != "" {
			http.Error(w, "Canvas requires an internal client", http.StatusForbidden)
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
			http.Error(w, "Canvas service is busy", http.StatusServiceUnavailable)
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
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), canvasGrantKey{}, grant)))
	})
}

// A receipt is a resource for recovery, not an executable tool for the model.
func registerCanvasReceipts(server *mcp.Server, read canvasReceiptReader, writes map[string]bool) {
	const prefix = "glowloom://canvas/receipts/"
	server.AddResourceTemplate(&mcp.ResourceTemplate{Name: "canvas_receipt", URITemplate: prefix + "{call_id}/{input_hash}", MIMEType: "application/json"}, func(ctx context.Context, req *mcp.ReadResourceRequest) (*mcp.ReadResourceResult, error) {
		grant, ok := ctx.Value(canvasGrantKey{}).(domain.Grant)
		uri := req.Params.URI
		id, digest, found := strings.Cut(strings.TrimPrefix(uri, prefix), "/")
		parsed, err := uuid.Parse(id)
		if !ok || grant.Scope.CanvasID == nil || !found || err != nil || parsed == uuid.Nil || parsed.String() != id || len(digest) != 64 || strings.Trim(digest, "0123456789abcdef") != "" {
			return nil, mcp.ResourceNotFoundError(uri)
		}
		call := domain.CallIdentity{TaskID: grant.RootRunID.String(), CallID: id, CheckpointID: grant.SubmissionID.String(), Attempt: 1, ContractVersion: "v1", InputHash: digest}
		receipt, err := read(ctx, grant, call)
		if err != nil || receipt.Kind != "tool" || !writes[receipt.Name] || receipt.Status != domain.CallStatusCompleted || receipt.Call != call || receipt.RootRunID != grant.RootRunID || receipt.SubmissionID != grant.SubmissionID || receipt.ReceiptID == uuid.Nil {
			return nil, mcp.ResourceNotFoundError(uri)
		}
		var target struct {
			CanvasID uuid.UUID `json:"canvas_id"`
		}
		if json.Unmarshal(receipt.Result, &target) != nil || target.CanvasID != *grant.Scope.CanvasID {
			return nil, mcp.ResourceNotFoundError(uri)
		}
		body, err := json.Marshal(receipt)
		if err != nil {
			return nil, err
		}
		return &mcp.ReadResourceResult{Contents: []*mcp.ResourceContents{{URI: uri, MIMEType: "application/json", Text: string(body)}}}, nil
	})
}

func canvasToolError(code string, details json.RawMessage) *mcp.CallToolResult {
	result := map[string]any{"code": code}
	if len(details) != 0 {
		result["details"] = details
	}
	return &mcp.CallToolResult{IsError: true, Content: []mcp.Content{&mcp.TextContent{Text: code}}, StructuredContent: result}
}
