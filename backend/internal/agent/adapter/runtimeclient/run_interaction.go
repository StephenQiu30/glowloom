package runtimeclient

import (
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/google/uuid"

	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

// InteractionAnswer supplies a non-billable choice scoped to one saved question.
// It cannot contain tool arguments, a replacement plan or a purchase approval.
type InteractionAnswer struct {
	InteractionID uuid.UUID `json:"interaction_id" binding:"required"`
	DecisionID    uuid.UUID `json:"decision_id" binding:"required"`
	Action        string    `json:"action" binding:"required" enums:"approve,edit,provide_input,reject_with_feedback,cancel"`
	Answer        string    `json:"answer,omitempty"`
	OmitStepIDs   []string  `json:"omit_step_ids,omitempty"`
}

// RunInteraction is the public question and the latest saved resolution.
type RunInteraction struct {
	ID               string            `json:"id" binding:"required"`
	RunID            string            `json:"run_id" binding:"required"`
	Kind             string            `json:"kind" binding:"required" enums:"clarification,plan_review,action_approval,checkpoint_handoff"`
	Status           string            `json:"status" binding:"required" enums:"pending,resolved,cancelled,expired"`
	Title            string            `json:"title" binding:"required"`
	Actions          []string          `json:"allowed_actions" binding:"required"`
	ExpiresAt        string            `json:"expires_at" binding:"required"`
	Steps            []InteractionStep `json:"steps" binding:"required"`
	ResolutionAction string            `json:"resolution_action,omitempty"`
	DecisionID       string            `json:"decision_id,omitempty"`
}

// InteractionStep intentionally excludes prompts, outputs, tools and capabilities.
type InteractionStep struct {
	StepID  string `json:"step_id" binding:"required"`
	Title   string `json:"title" binding:"required"`
	CanOmit bool   `json:"can_omit" binding:"required"`
}

func interactionResult(res *agentpb.RunInteractionResponse, runID string, answer *InteractionAnswer) (*http.Response, error) {
	if res.GetStatusCode() >= 400 && res.GetStatusCode() <= 599 {
		data, err := json.Marshal(map[string]string{"code": res.GetErrorCode()})
		if err != nil {
			return nil, err
		}
		return jsonResponse(res.GetStatusCode(), data), nil
	}
	v := res.GetInteraction()
	if res.GetStatusCode() != http.StatusOK || v == nil || v.GetRunId() != runID || v.GetId() == "" ||
		(answer != nil && (v.GetId() != answer.InteractionID.String() || v.GetDecisionId() != answer.DecisionID.String() || v.GetResolutionAction() != answer.Action)) {
		return nil, fmt.Errorf("agent returned inconsistent interaction receipt")
	}
	view := RunInteraction{ID: v.GetId(), RunID: runID, Kind: v.GetKind(), Status: v.GetStatus(), Title: v.GetTitle(),
		Actions: append([]string{}, v.GetAllowedActions()...), ExpiresAt: v.GetExpiresAt(), Steps: []InteractionStep{}, ResolutionAction: v.GetResolutionAction(), DecisionID: v.GetDecisionId()}
	for _, step := range v.GetSteps() {
		view.Steps = append(view.Steps, InteractionStep{StepID: step.GetStepId(), Title: step.GetTitle(), CanOmit: step.GetCanOmit()})
	}
	data, err := json.Marshal(view)
	if err != nil {
		return nil, err
	}
	return jsonResponse(http.StatusOK, data), nil
}
