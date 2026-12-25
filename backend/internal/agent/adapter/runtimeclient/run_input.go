package runtimeclient

import (
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/google/uuid"

	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

// RunInput cannot change tools, budget, reference scope or approval state.
type RunInput struct {
	RequestID  uuid.UUID `json:"request_id" binding:"required"`
	Attempt    uuid.UUID `json:"attempt" binding:"required"`
	Mode       string    `json:"mode" binding:"required" enums:"steer,follow_up"`
	Content    string    `json:"content" binding:"required"`
	ReplayOnly bool      `json:"-"`
}

// RunInputReceipt acknowledges durable enqueue only. The event stream confirms inclusion.
type RunInputReceipt struct {
	RunID     string `json:"run_id" binding:"required"`
	RequestID string `json:"request_id" binding:"required"`
	Attempt   string `json:"attempt" binding:"required"`
	Sequence  int64  `json:"sequence" binding:"required"`
}

func runInputResult(res *agentpb.SubmitRunInputResponse, runID string, in RunInput) (*http.Response, error) {
	if res.GetStatusCode() >= 400 && res.GetStatusCode() <= 599 {
		data, err := json.Marshal(map[string]string{"code": res.GetErrorCode()})
		if err != nil {
			return nil, err
		}
		return jsonResponse(res.GetStatusCode(), data), nil
	}
	if res.GetStatusCode() != http.StatusAccepted || res.GetRunId() != runID || res.GetRequestId() != in.RequestID.String() || res.GetAttempt() != in.Attempt.String() || res.GetSequence() < 1 {
		return nil, fmt.Errorf("agent returned inconsistent live input receipt")
	}
	data, err := json.Marshal(RunInputReceipt{RunID: runID, RequestID: res.GetRequestId(), Attempt: res.GetAttempt(), Sequence: res.GetSequence()})
	if err != nil {
		return nil, err
	}
	return jsonResponse(http.StatusAccepted, data), nil
}
