package http

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

// WithRunEvidence binds public output to the live sources used in a private run.
func (h *PublicHandler) WithRunEvidence(check func(context.Context, domain.Scope, uuid.UUID, uuid.UUID) (bool, error)) *PublicHandler {
	h.evidenceCurrent = check
	return h
}

func (h *PublicHandler) filterEvidenceHistory(ctx context.Context, operation string, scope domain.Scope, params map[string]string, data []byte) ([]byte, error) {
	sid, _ := uuid.Parse(params["sid"])
	check := func(session, run string) (bool, error) {
		s, err := uuid.Parse(session)
		if err != nil || s == uuid.Nil || (sid != uuid.Nil && s != sid) {
			return false, domain.ErrNotFound
		}
		r, err := uuid.Parse(run)
		if err != nil || r == uuid.Nil {
			return false, domain.ErrNotFound
		}
		return h.evidenceCurrent(ctx, scope, s, r)
	}
	restrict := func(raw json.RawMessage) (json.RawMessage, error) {
		if len(raw) == 0 || string(raw) == "null" {
			return raw, nil
		}
		var identity struct {
			RunID     string `json:"root_run_id"`
			SessionID string `json:"session_id"`
		}
		if err := json.Unmarshal(raw, &identity); err != nil {
			return nil, err
		}
		if params["rid"] != "" && params["rid"] != identity.RunID {
			return nil, domain.ErrNotFound
		}
		current, err := check(identity.SessionID, identity.RunID)
		if err != nil || current {
			return raw, err
		}
		// The runtime can put derived text in messages, events, proposals and the
		// compiled goal. Return only identity, status and watermarks for this run.
		var run runtimeclient.RunSnapshot
		if err := json.Unmarshal(raw, &run); err != nil {
			return nil, err
		}
		incomplete := true
		run = runtimeclient.RunSnapshot{HistoryIncomplete: &incomplete,
			RootRunId: run.RootRunId, SessionId: run.SessionId, SubmissionId: run.SubmissionId,
			SnapshotCursor: run.SnapshotCursor, Manifest: map[string]any{}, Events: []runtimeclient.CommittedEvent{},
			MessagesPage: runtimeclient.MessagePage{Items: []runtimeclient.PublicMessage{}, Through: run.MessagesPage.Through},
			State:        runtimeclient.AgentState{ExecutionRevision: run.State.ExecutionRevision, Status: run.State.Status, Failure: &map[string]any{"code": "project_evidence_changed"}},
		}
		return json.Marshal(run)
	}
	switch operation {
	case "getAgentRun":
		return restrict(data)
	case "getAgentMessage", "listAgentMessages":
		current, err := check(params["sid"], params["rid"])
		if err != nil || current {
			return data, err
		}
		if operation == "getAgentMessage" {
			return nil, domain.ErrNotFound
		}
		var page runtimeclient.MessagePage
		if err := json.Unmarshal(data, &page); err != nil {
			return nil, err
		}
		return json.Marshal(runtimeclient.MessagePage{Through: page.Through, Items: []runtimeclient.PublicMessage{}})
	case "getAgentSession", "createAgentSession", "updateAgentSession", "attachAgentOperation":
		var session map[string]json.RawMessage
		if err := json.Unmarshal(data, &session); err != nil {
			return nil, err
		}
		if len(session["run"]) == 0 || string(session["run"]) == "null" {
			return data, nil
		}
		run, err := restrict(session["run"])
		if err != nil {
			return nil, err
		}
		session["run"] = run
		return json.Marshal(session)
	case "listAgentRuns":
		// Check per-turn access to input excerpts only when the session has stale evidence.
		current, err := h.evidenceCurrent(ctx, scope, sid, uuid.Nil)
		if err != nil || current {
			return data, err
		}
		var page struct {
			Items    []json.RawMessage   `json:"items"`
			Next     string              `json:"next_cursor,omitempty"`
			Timeline []ConversationEntry `json:"timeline,omitempty"`
		}
		if err := json.Unmarshal(data, &page); err != nil {
			return nil, err
		}
		for i, item := range page.Items {
			var summary runtimeclient.RunSummary
			if err := json.Unmarshal(item, &summary); err != nil {
				return nil, err
			}
			ok, err := check(summary.SessionId, summary.RootRunId)
			if err != nil {
				return nil, err
			}
			if !ok {
				summary.InputExcerpt = ""
				page.Items[i], err = json.Marshal(summary)
				if err != nil {
					return nil, err
				}
			}
		}
		return json.Marshal(page)
	}
	return data, nil
}
