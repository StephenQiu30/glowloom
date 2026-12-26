package http

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// The agent card advertises the internal A2A endpoint for Canvas target resolution.
const (
	CanvasAgentCardPath = "/.well-known/agent-card.json"
	CanvasAgentPath     = "/internal/canvas-a2a"
	canvasSkill         = "resolve-image-target"
	canvasExtension     = "https://glowloom.dev/extensions/canvas-image-target/v1"
	a2aJSON             = "application/a2a+json"
)

type imageTargetReader func(context.Context, domain.Grant, domain.CallIdentity) (domain.CanvasImageTarget, error)

// NewCanvasImageAgent implements the synchronous read-only A2A 1.0 HTTP+JSON
// binding. A task is the projection of one accepted scene, recoverable on any replica.
func NewCanvasImageAgent(resolve func(context.Context, uuid.UUID) (domain.Grant, error), read imageTargetReader) http.Handler {
	return withCanvasGrant(resolve, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		grant, ok := r.Context().Value(canvasGrantKey{}).(domain.Grant)
		if !ok || grant.Scope.CanvasID == nil || grant.RootRunID == uuid.Nil || grant.SubmissionID == uuid.Nil {
			canvasAgentError(w, 403, "PERMISSION_DENIED", "CANVAS_GRANT_REQUIRED")
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == CanvasAgentCardPath {
			serveCanvasCard(w, r)
			return
		}
		if r.Header.Get("A2A-Version") != "1.0" {
			canvasAgentError(w, 400, "FAILED_PRECONDITION", "VERSION_NOT_SUPPORTED")
			return
		}
		if r.Header.Get("A2A-Extensions") != canvasExtension {
			canvasAgentError(w, 400, "FAILED_PRECONDITION", "EXTENSION_SUPPORT_REQUIRED")
			return
		}
		w.Header().Set("A2A-Extensions", canvasExtension)
		mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if r.Method == http.MethodPost && mediaType != a2aJSON {
			canvasAgentError(w, 400, "INVALID_ARGUMENT", "CONTENT_TYPE_NOT_SUPPORTED")
			return
		}
		send := r.Method == http.MethodPost && r.URL.Path == CanvasAgentPath+"/message:send"
		var id string
		cancel := false
		switch {
		case send:
			id = readCanvasMessage(r, grant)
		case strings.HasPrefix(r.URL.Path, CanvasAgentPath+"/tasks/"):
			id = strings.TrimPrefix(r.URL.Path, CanvasAgentPath+"/tasks/")
			if r.Method == http.MethodPost && strings.HasSuffix(id, ":cancel") {
				cancel = true
				id = strings.TrimSuffix(id, ":cancel")
			} else if r.Method != http.MethodGet {
				id = ""
			}
		default:
			canvasAgentError(w, 400, "FAILED_PRECONDITION", "UNSUPPORTED_OPERATION")
			return
		}
		callID, digest, found := strings.Cut(id, ".")
		parsed, err := uuid.Parse(callID)
		if !found || err != nil || parsed == uuid.Nil || parsed.String() != callID || len(digest) != 64 || strings.Trim(digest, "0123456789abcdef") != "" {
			canvasAgentError(w, 400, "INVALID_ARGUMENT", "INVALID_CANVAS_REFERENCE")
			return
		}
		call := domain.CallIdentity{TaskID: grant.RootRunID.String(), CheckpointID: grant.SubmissionID.String(), CallID: callID, InputHash: digest, Attempt: 1, ContractVersion: "v1"}
		target, err := read(r.Context(), grant, call)
		switch {
		case errors.Is(err, domain.ErrNotFound), errors.Is(err, domain.ErrConflict), errors.Is(err, domain.ErrGrant), errors.Is(err, domain.ErrBlocked), errors.Is(err, domain.ErrTerminal):
			canvasAgentError(w, 404, "NOT_FOUND", "TASK_NOT_FOUND")
		case err != nil:
			canvasAgentError(w, 503, "UNAVAILABLE", "CANVAS_UNAVAILABLE")
		case cancel:
			// A receipt is already terminal. A cancel cannot roll back a scene.
			canvasAgentError(w, 400, "FAILED_PRECONDITION", "TASK_NOT_CANCELABLE")
		default:
			task := map[string]any{
				"id": id, "contextId": grant.RootRunID,
				"status": map[string]string{"state": "TASK_STATE_COMPLETED"},
				"artifacts": []any{map[string]any{
					"artifactId": target.ReceiptID, "name": canvasSkill,
					"parts": []any{map[string]any{"data": target, "mediaType": "application/json"}},
				}},
			}
			w.Header().Set("Content-Type", a2aJSON)
			if send {
				task = map[string]any{"task": task}
			}
			_ = json.NewEncoder(w).Encode(task)
		}
	}))
}

func readCanvasMessage(r *http.Request, grant domain.Grant) string {
	var request struct {
		Message struct {
			MessageID string `json:"messageId"`
			ContextID string `json:"contextId"`
			Role      string `json:"role"`
			Parts     []struct {
				Data struct {
					Skill     string    `json:"skill"`
					CanvasID  uuid.UUID `json:"canvasId"`
					InputHash string    `json:"inputHash"`
				} `json:"data"`
				MediaType string `json:"mediaType"`
			} `json:"parts"`
		} `json:"message"`
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if decoder.Decode(&request) != nil || decoder.Decode(new(any)) != io.EOF {
		return ""
	}
	msg := request.Message
	if msg.Role != "ROLE_USER" || msg.ContextID != grant.RootRunID.String() || len(msg.Parts) != 1 {
		return ""
	}
	part := msg.Parts[0]
	if part.MediaType != "application/json" || part.Data.Skill != canvasSkill || part.Data.CanvasID != *grant.Scope.CanvasID {
		return ""
	}
	return msg.MessageID + "." + part.Data.InputHash
}

func serveCanvasCard(w http.ResponseWriter, r *http.Request) {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	base := url.URL{Scheme: scheme, Host: r.Host, Path: CanvasAgentPath}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"name": "Glowloom Canvas", "version": "1.0.0", "description": "解析当前画布已提交的图片草稿和上游文本。",
		"supportedInterfaces": []any{map[string]string{"url": base.String(), "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0"}},
		"capabilities":        map[string]any{"extensions": []any{map[string]any{"uri": canvasExtension, "required": true, "params": map[string]any{"readOnly": true, "version": 1}}}},
		"securitySchemes":     map[string]any{"bearer": map[string]any{"httpAuthSecurityScheme": map[string]string{"scheme": "Bearer"}}},
		"security":            []any{map[string][]string{"bearer": {}}},
		"defaultInputModes":   []string{"application/json"}, "defaultOutputModes": []string{"application/json"},
		"skills": []any{map[string]any{"id": canvasSkill, "name": "核对生图节点", "description": "根据已授权的画布回执核对唯一生图目标及修订号。", "tags": []string{"canvas", "image", "read-only"}}},
	})
}

func canvasAgentError(w http.ResponseWriter, code int, status, reason string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
		"code": code, "status": status, "message": reason,
		"details": []any{map[string]string{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": reason, "domain": "a2a-protocol.org"}},
	}})
}
