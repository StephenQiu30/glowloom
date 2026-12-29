package runtimeclient

import (
	"context"
	"encoding/json"
	"io"
	"net/url"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// AuthorizedRunRequest keeps the exact input that admission validated and
// hashed. Projecting it through the legacy generated AuthorizedInput discards
// fields such as quote.shot and changes the meaning of a follow-up.
type AuthorizedRunRequest struct {
	CreateRunRequest
	Input app.AuthorizedConversationInput `json:"input"`
}

// ReadConversationQuote reads and verifies an authorized public message for quoting.
func (c *RuntimeClient) ReadConversationQuote(ctx context.Context, a identity.Principal, pid, sid uuid.UUID, ref app.QuoteRef) (app.ConversationQuote, error) {
	var out app.ConversationQuote
	scope := domain.Scope{ActorID: a.ID, OrgID: a.OrgID, ScopeID: a.ScopeID, ProjectID: pid}
	if !scope.Valid() || sid == uuid.Nil || ref.RunID == uuid.Nil || ref.MessageID == "" {
		return out, domain.ErrNotFound
	}
	query := url.Values{
		"actor_id": {a.ID.String()}, "org_id": {a.OrgID.String()},
		"scope_id": {a.ScopeID.String()}, "project_id": {pid.String()},
	}
	response, err := c.Request(ctx, "getAgentRun", map[string]string{"rid": ref.RunID.String()}, query, nil, "")
	if err != nil {
		return out, err
	}
	raw, readErr := io.ReadAll(io.LimitReader(response.Body, 8<<20))
	_ = response.Body.Close()
	var run RunSnapshot
	if readErr != nil || response.StatusCode != 200 || json.Unmarshal(raw, &run) != nil || run.RootRunId != ref.RunID.String() || run.SessionId != sid.String() {
		return out, domain.ErrNotFound
	}
	response, err = c.Request(ctx, "getAgentMessage", map[string]string{"rid": ref.RunID.String(), "messageId": ref.MessageID}, query, nil, "")
	if err != nil {
		return out, err
	}
	// Closing the read-only response cannot change the received result.
	defer func() { _ = response.Body.Close() }()
	raw, err = io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return out, err
	}
	var message PublicMessage
	if response.StatusCode != 200 || json.Unmarshal(raw, &message) != nil || message.RunId != ref.RunID.String() || message.MessageId != ref.MessageID || message.Kind != "assistant" || len(message.Content) > 65536 {
		return out, domain.ErrNotFound
	}
	return app.ConversationQuote{QuoteRef: ref, Text: message.Content, ContentHash: domain.Hash([]byte(message.Content))}, nil
}
