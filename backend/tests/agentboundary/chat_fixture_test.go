package agentboundary_test

import (
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

// The browser can release the rest of the text or interrupt a paused response.
// Gates belong to one private server, never to a shared process.
type chatStreamGate struct {
	prefix  string
	resume  <-chan struct{}
	aborted chan<- struct{}
}

// registerChatFixture adapts the Agent SDK's current chat endpoint to these
// tests' scripted model callbacks. No provider, catalog route or paid settlement
// is tested here. Admission, grants and call receipts use the real business store.
func registerChatFixture(router *gin.Engine, token string, store app.BusinessStore, model app.ModelCapability, gates ...chatStreamGate) {
	router.POST("/api/ai/chat/completions", func(c *gin.Context) {
		if len(token) < 32 || subtle.ConstantTimeCompare([]byte(c.GetHeader("Authorization")), []byte("Bearer "+token)) != 1 || c.GetHeader("X-Agent-Audience") != "agent-business" {
			c.Status(http.StatusUnauthorized)
			return
		}
		ctx := c.Request.Context()
		run, err := uuid.Parse(c.GetHeader("X-Glowloom-Run-Id"))
		if err != nil || run == uuid.Nil {
			c.Status(http.StatusBadRequest)
			return
		}
		current, err := store.CurrentAuthority(ctx, run)
		if err != nil || !matchesChatScope(c, current) {
			c.Status(http.StatusForbidden)
			return
		}
		var chat gateway.CanonicalChatRequest
		if err := c.ShouldBindJSON(&chat); err != nil || len(chat.Messages) == 0 {
			c.Status(http.StatusBadRequest)
			return
		}
		raw, err := chatFixtureInput(chat, current.ModelSelection)
		if err != nil {
			c.Status(http.StatusBadRequest)
			return
		}
		grant, err := store.RegisterGrant(ctx, domain.GrantRequest{
			RootRunID: run, SubmissionID: current.SubmissionID, OwnerEpoch: max(1, current.OwnerEpoch),
			AuthorizationRevision: current.AuthorizationRevision, LeaseUntil: time.Now().Add(30 * time.Second),
		})
		if err != nil {
			c.Status(http.StatusForbidden)
			return
		}
		id := uuid.NewString()
		receipt, err := store.ExecuteGatewayModel(ctx, domain.CallInput{
			Grant: grant, Input: raw,
			Call: domain.CallIdentity{TaskID: run.String(), CallID: id, CheckpointID: grant.SubmissionID.String(), Attempt: 1, ContractVersion: "v1", InputHash: domain.Hash(raw)},
		}, model)
		if err != nil || receipt.Status != domain.CallStatusCompleted {
			c.Status(http.StatusBadGateway)
			return
		}
		writeChatFixtureResponse(c, id, chat.Model, receipt.Result, chat.Stream, gates)
	})
}

func matchesChatScope(c *gin.Context, current domain.Authority) bool {
	s := current.Scope
	return s.Valid() && c.GetHeader("X-Glowloom-Actor-Id") == s.ActorID.String() &&
		c.GetHeader("X-Glowloom-Org-Id") == s.OrgID.String() &&
		c.GetHeader("X-Glowloom-Scope-Id") == s.ScopeID.String() &&
		c.GetHeader("X-Glowloom-Project-Id") == s.ProjectID.String() &&
		c.GetHeader("X-Glowloom-Session-Id") == current.SessionID.String()
}

func chatFixtureInput(chat gateway.CanonicalChatRequest, raw json.RawMessage) (json.RawMessage, error) {
	var selection struct {
		ModelKey  string          `json:"model_key"`
		ReleaseID uuid.UUID       `json:"release_id"`
		Params    json.RawMessage `json:"params"`
		MaxTokens int             `json:"max_tokens"`
	}
	if json.Unmarshal(raw, &selection) != nil || selection.ModelKey != chat.Model || selection.MaxTokens <= 0 {
		return nil, domain.ErrInvalid
	}
	functions := make([]json.RawMessage, 0, len(chat.Tools))
	for _, data := range chat.Tools {
		var tool struct {
			Type     string
			Function json.RawMessage
		}
		if json.Unmarshal(data, &tool) != nil || tool.Type != "function" || len(tool.Function) == 0 {
			return nil, domain.ErrInvalid
		}
		functions = append(functions, tool.Function)
	}
	return json.Marshal(gin.H{"protocol": "openai-chat", "model_key": chat.Model, "messages": chat.Messages, "tools": functions,
		"release_id": selection.ReleaseID, "params": selection.Params, "max_tokens": selection.MaxTokens})
}

func writeChatFixtureResponse(c *gin.Context, id, model string, raw json.RawMessage, stream bool, gates []chatStreamGate) {
	var resp struct {
		Output string        `json:"output"`
		Usage  gateway.Usage `json:"usage"`
		Calls  []struct {
			ID        string
			Name      string
			Arguments json.RawMessage
		} `json:"tool_calls"`
	}
	if json.Unmarshal(raw, &resp) != nil {
		c.Status(http.StatusBadGateway)
		return
	}
	msg := gin.H{"role": "assistant", "content": resp.Output}
	reason := "stop"
	if len(resp.Calls) > 0 {
		reason = "tool_calls"
		var calls []gateway.ToolCall
		for _, call := range resp.Calls {
			calls = append(calls, gateway.ToolCall{ID: call.ID, Type: "function", Function: gateway.ToolCallFunction{Name: call.Name, Arguments: string(call.Arguments)}})
		}
		msg["tool_calls"] = calls
	}
	if stream {
		c.Header("Content-Type", "text/event-stream")
		chunk := func(delta gin.H, finish any, usage any) {
			data, _ := json.Marshal(gin.H{"id": id, "object": "chat.completion.chunk", "model": model, "created": time.Now().Unix(),
				"choices": []gin.H{{"index": 0, "delta": delta, "finish_reason": finish}}, "usage": usage})
			_, _ = c.Writer.WriteString("data: " + string(data) + "\n\n")
			c.Writer.Flush()
		}
		if calls, ok := msg["tool_calls"].([]gateway.ToolCall); ok {
			withIndex := make([]gin.H, len(calls))
			for i, call := range calls {
				withIndex[i] = gin.H{"index": i, "id": call.ID, "type": call.Type, "function": call.Function}
			}
			msg["tool_calls"] = withIndex
		} else {
			for _, gate := range gates {
				rest, ok := strings.CutPrefix(resp.Output, gate.prefix)
				if !ok {
					continue
				}
				chunk(gin.H{"role": "assistant", "content": gate.prefix}, nil, nil)
				select {
				case <-gate.resume:
					msg = gin.H{"content": rest}
				case <-c.Request.Context().Done():
					select {
					case gate.aborted <- struct{}{}:
					default:
					}
					return
				case <-time.After(20 * time.Second):
					return
				}
				break
			}
		}
		chunk(msg, nil, nil)
		chunk(gin.H{}, reason, gin.H{"prompt_tokens": resp.Usage.InputTokens, "completion_tokens": resp.Usage.OutputTokens, "total_tokens": resp.Usage.InputTokens + resp.Usage.OutputTokens})
		_, _ = c.Writer.WriteString("data: [DONE]\n\n")
		return
	}
	c.JSON(http.StatusOK, gin.H{"id": id, "object": "chat.completion", "model": model, "created": time.Now().Unix(),
		"choices": []gin.H{{"index": 0, "message": msg, "finish_reason": reason}},
		"usage":   gin.H{"prompt_tokens": resp.Usage.InputTokens, "completion_tokens": resp.Usage.OutputTokens, "total_tokens": resp.Usage.InputTokens + resp.Usage.OutputTokens}})
}
