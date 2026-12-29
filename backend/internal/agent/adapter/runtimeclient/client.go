// Package runtimeclient implements the authenticated HTTP boundary to the independent Agent runtime.
package runtimeclient

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpclient"
)

// VerifiedArchiveRequest is sent only after Go verifies the attached tasks.
type VerifiedArchiveRequest struct {
	UpdateSessionRequest
	VerifiedOperationCount int `json:"verified_operation_count"`
}

// UpsertMemoryPreferenceRequest updates or inserts one user memory preference in Agent.
type UpsertMemoryPreferenceRequest struct {
	Scope             string `json:"scope"`
	PrefKey           string `json:"pref_key"`
	PrefValue         string `json:"pref_value"`
	SourceRunID       string `json:"source_run_id,omitempty"`
	ExpectedID        string `json:"expected_id,omitempty"`
	ExpectedUpdatedAt string `json:"expected_updated_at,omitempty"`
	CreateOnly        bool   `json:"create_only,omitempty"`
}

// AttachOperationRequest links an already accepted direct creation. It is not a
// generation command and cannot authorize a payment or start a run.
type AttachOperationRequest struct {
	ActorID      string    `json:"actor_id"`
	OrgID        string    `json:"org_id"`
	ScopeID      string    `json:"scope_id"`
	ProjectID    string    `json:"project_id"`
	SessionID    string    `json:"session_id,omitempty"`
	OperationID  string    `json:"operation_id"`
	CreationType string    `json:"creation_type"`
	AcceptedAt   time.Time `json:"accepted_at"`
	Title        string    `json:"title"`
}

// RuntimeClient wraps the native Fastify HTTP+SSE transport to the Agent runtime.
type RuntimeClient struct {
	client     *Client
	httpOrigin string
	httpToken  string
	httpRaw    *http.Client
}

// New creates an authenticated HTTP+SSE runtime client.
func New(origin, token string) (*RuntimeClient, error) {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || u.Scheme != "http" && u.Scheme != "https" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || len(token) < 32 {
		return nil, fmt.Errorf("invalid Agent service configuration")
	}
	transport := runtimeTransport.Clone()
	transport.MaxConnsPerHost = 32
	transport.ResponseHeaderTimeout = 15 * time.Second
	httpClient := httpclient.NewHTTPClient(
		httpclient.WithTransport(transport),
		httpclient.WithNoTimeout(),
	)
	client, err := NewClient(strings.TrimRight(origin, "/"), WithHTTPClient(httpClient), WithRequestEditorFn(func(_ context.Context, req *http.Request) error {
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Agent-Audience", "agent")
		return nil
	}))
	if err != nil {
		return nil, err
	}
	return &RuntimeClient{
		client:     client,
		httpOrigin: strings.TrimRight(origin, "/"),
		httpToken:  token,
		httpRaw:    httpClient,
	}, nil
}

// Request dispatches to generated operations while preserving the raw response for streaming and bounded consumers.
func (c *RuntimeClient) Request(ctx context.Context, operation string, params map[string]string, query url.Values, body any, lastEventID string) (*http.Response, error) {
	var required []string
	switch operation {
	case "getAgentSession", "listSessionOperationIDs", "updateAgentSession", "createAgentRun", "listAgentRuns", "getCurrentAgentSubmission":
		required = []string{"sid"}
	case "getRunInteraction", "respondRunInteraction", "submitRunInput", "withdrawRunInput":
		required = []string{"sid", "rid"}
	case "getAgentSubmission":
		required = []string{"sid", "requestId"}
	case "getAgentRun", "listAgentMessages", "applyAgentDecision", "subscribeAgentEvents":
		required = []string{"rid"}
	case "getAgentMessage":
		required = []string{"rid", "messageId"}
	}
	for _, name := range required {
		if params[name] == "" {
			return nil, fmt.Errorf("missing Agent operation parameter %q", name)
		}
	}
	requestCtx := ctx
	cancel := func() {}
	if operation != "subscribeAgentEvents" {
		requestCtx, cancel = context.WithTimeout(ctx, 30*time.Second)
	}
	actor, project := query.Get("actor_id"), query.Get("project_id")
	optional := func(key string) *string {
		v := query.Get(key)
		if v == "" {
			return nil
		}
		return &v
	}
	var limit *int64
	if value := query.Get("limit"); value != "" {
		n, err := strconv.ParseInt(value, 10, 64)
		if err == nil {
			limit = &n
		}
	}
	// Preserve the caller's query verbatim, including invalid values that the
	// Agent validates and reports as a client error.
	queryEditor := func(_ context.Context, req *http.Request) error {
		req.URL.RawQuery = query.Encode()
		return nil
	}
	var response *http.Response
	var err error
	switch operation {
	case "attachAgentOperation":
		input, ok := body.(AttachOperationRequest)
		if !ok {
			err = fmt.Errorf("invalid Agent request body for %s", operation)
			break
		}
		response, err = c.httpDoJSON(requestCtx, http.MethodPost, "/internal/agent/conversation-operations", nil, input)
	case "createAgentSession":
		input, ok := body.(CreateSessionRequest)
		if !ok {
			err = fmt.Errorf("invalid Agent request body for %s", operation)
			break
		}
		response, err = c.client.CreateAgentSession(requestCtx, &CreateAgentSessionParams{XAgentAudience: "agent"}, input)
	case "listAgentHistory":
		response, err = c.httpDoJSON(requestCtx, http.MethodGet, "/internal/agent/session-history", query, nil)
	case "listAgentSessions":
		response, err = c.client.ListAgentSessions(requestCtx, &ListAgentSessionsParams{ActorId: actor, ProjectId: project, XAgentAudience: "agent", Limit: limit, Cursor: optional("cursor")}, queryEditor)
	case "getAgentSession":
		response, err = c.client.GetAgentSession(requestCtx, params["sid"], &GetAgentSessionParams{ActorId: actor, ProjectId: project, XAgentAudience: "agent"}, queryEditor)
	case "listSessionOperationIDs":
		response, err = c.httpDoJSON(requestCtx, http.MethodGet, "/internal/agent/sessions/"+url.PathEscape(params["sid"])+"/operation-ids", query, nil)
	case "updateAgentSession":
		if input, ok := body.(VerifiedArchiveRequest); ok {
			response, err = c.httpDoJSON(requestCtx, http.MethodPatch, "/internal/agent/sessions/"+url.PathEscape(params["sid"]), nil, input)
			break
		}
		input, ok := body.(UpdateSessionRequest)
		if !ok {
			err = fmt.Errorf("invalid Agent request body for %s", operation)
			break
		}
		response, err = c.client.UpdateAgentSession(requestCtx, params["sid"], &UpdateAgentSessionParams{XAgentAudience: "agent"}, input)
	case "createAgentRun":
		input, ok := body.(AuthorizedRunRequest)
		if !ok {
			err = fmt.Errorf("invalid Agent request body for %s", operation)
			break
		}
		raw, marshalErr := json.Marshal(input)
		if marshalErr != nil {
			err = marshalErr
			break
		}
		response, err = c.client.CreateAgentRunWithBody(requestCtx, params["sid"], &CreateAgentRunParams{XAgentAudience: "agent"}, "application/json", bytes.NewReader(raw))
	case "listAgentRuns":
		response, err = c.client.ListAgentRuns(requestCtx, params["sid"], &ListAgentRunsParams{ActorId: actor, ProjectId: project, XAgentAudience: "agent", Limit: limit, Cursor: optional("cursor")}, queryEditor)
	case "getCurrentAgentSubmission":
		response, err = c.client.GetCurrentAgentSubmission(requestCtx, params["sid"], &GetCurrentAgentSubmissionParams{ActorId: actor, ProjectId: project, XAgentAudience: "agent"}, queryEditor)
	case "getAgentSubmission":
		response, err = c.client.GetAgentSubmission(requestCtx, params["sid"], params["requestId"], &GetAgentSubmissionParams{ActorId: actor, ProjectId: project, XAgentAudience: "agent"}, queryEditor)
	case "getAgentRun":
		response, err = c.client.GetAgentRun(requestCtx, params["rid"], &GetAgentRunParams{ActorId: actor, ProjectId: project, XAgentAudience: "agent"}, queryEditor)
	case "listAgentMessages":
		response, err = c.client.ListAgentMessages(requestCtx, params["rid"], &ListAgentMessagesParams{ActorId: actor, ProjectId: project, XAgentAudience: "agent", Limit: limit, Before: optional("before"), Through: query.Get("through")}, queryEditor)
	case "getAgentMessage":
		response, err = c.client.GetAgentMessage(requestCtx, params["rid"], params["messageId"], &GetAgentMessageParams{ActorId: actor, ProjectId: project, XAgentAudience: "agent"}, queryEditor)
	case "applyAgentDecision":
		input, ok := body.(ControlRequest)
		if !ok {
			err = fmt.Errorf("invalid Agent request body for %s", operation)
			break
		}
		response, err = c.client.ApplyAgentDecision(requestCtx, params["rid"], &ApplyAgentDecisionParams{XAgentAudience: "agent"}, input)
	case "subscribeAgentEvents":
		var cursor *string
		if lastEventID != "" {
			cursor = &lastEventID
		}
		response, err = c.client.SubscribeAgentEvents(requestCtx, params["rid"], &SubscribeAgentEventsParams{ActorId: actor, ProjectId: project, XAgentAudience: "agent", LastEventID: cursor}, queryEditor)
	case "submitRunInput":
		in, ok := body.(RunInput)
		if !ok {
			err = fmt.Errorf("invalid Agent request body for %s", operation)
			break
		}
		response, err = c.httpDoJSON(requestCtx, http.MethodPost, fmt.Sprintf("/internal/agent/sessions/%s/runs/%s/inputs", url.PathEscape(params["sid"]), url.PathEscape(params["rid"])), nil, map[string]any{
			"actor_id":    actor,
			"org_id":      query.Get("org_id"),
			"scope_id":    query.Get("scope_id"),
			"project_id":  project,
			"attempt":     in.Attempt.String(),
			"request_id":  in.RequestID.String(),
			"mode":        in.Mode,
			"content":     in.Content,
			"replay_only": in.ReplayOnly,
		})
	case "withdrawRunInput":
		in, ok := body.(RunInputWithdrawal)
		if !ok {
			err = fmt.Errorf("invalid Agent request body for %s", operation)
			break
		}
		response, err = c.httpDoJSON(requestCtx, http.MethodPost, fmt.Sprintf("/internal/agent/sessions/%s/runs/%s/inputs/withdraw", url.PathEscape(params["sid"]), url.PathEscape(params["rid"])), nil, map[string]any{
			"actor_id":    actor,
			"org_id":      query.Get("org_id"),
			"scope_id":    query.Get("scope_id"),
			"project_id":  project,
			"attempt":     in.Attempt.String(),
			"request_id":  in.RequestID.String(),
			"replay_only": in.ReplayOnly,
		})
	case "getRunInteraction":
		response, err = c.httpDoJSON(requestCtx, http.MethodGet, fmt.Sprintf("/internal/agent/sessions/%s/runs/%s/interaction", url.PathEscape(params["sid"]), url.PathEscape(params["rid"])), query, nil)
	case "respondRunInteraction":
		in, ok := body.(InteractionAnswer)
		if !ok {
			err = fmt.Errorf("invalid Agent request body for %s", operation)
			break
		}
		response, err = c.httpDoJSON(requestCtx, http.MethodPost, fmt.Sprintf("/internal/agent/sessions/%s/runs/%s/interaction", url.PathEscape(params["sid"]), url.PathEscape(params["rid"])), nil, struct {
			InteractionAnswer
			ActorID   string `json:"actor_id"`
			OrgID     string `json:"org_id"`
			ScopeID   string `json:"scope_id"`
			ProjectID string `json:"project_id"`
		}{
			InteractionAnswer: in,
			ActorID:           actor, OrgID: query.Get("org_id"), ScopeID: query.Get("scope_id"), ProjectID: project,
		})
	case "listAgentMemoryPreferences":
		response, err = c.httpDoJSON(requestCtx, http.MethodGet, "/internal/agent/memory/preferences", query, nil)
	case "upsertAgentMemoryPreference":
		in, ok := body.(UpsertMemoryPreferenceRequest)
		if !ok {
			err = fmt.Errorf("invalid Agent request body for %s", operation)
			break
		}
		response, err = c.httpDoJSON(requestCtx, http.MethodPut, "/internal/agent/memory/preferences", nil, map[string]any{
			"actor_id":            actor,
			"org_id":              query.Get("org_id"),
			"scope_id":            query.Get("scope_id"),
			"project_id":          project,
			"scope":               in.Scope,
			"pref_key":            in.PrefKey,
			"pref_value":          in.PrefValue,
			"source_run_id":       in.SourceRunID,
			"expected_id":         in.ExpectedID,
			"expected_updated_at": in.ExpectedUpdatedAt,
			"create_only":         in.CreateOnly,
		})
	case "deleteAgentMemoryPreference":
		q := cloneValues(query)
		q.Set("preference_id", params["prefId"])
		response, err = c.httpDoJSON(requestCtx, http.MethodDelete, "/internal/agent/memory/preferences", q, nil)
	default:
		err = fmt.Errorf("unknown Agent operation %q", operation)
	}
	if err != nil {
		cancel()
		return nil, err
	}
	response.Body = &cancelBody{ReadCloser: response.Body, cancel: cancel}
	return response, nil
}

type cancelBody struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (b *cancelBody) Close() error { defer b.cancel(); return b.ReadCloser.Close() }
