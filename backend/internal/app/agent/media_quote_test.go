package agent

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

func TestQuoteInputDecodesAndForwardsMediaInputs(t *testing.T) {
	t.Parallel()

	firstFrameID := uuid.New()
	lastFrameID := uuid.New()
	subjectBindingID := uuid.New()

	raw := json.RawMessage(`{
		"model_key": "doubao-seedance-2-5-pro",
		"capability": "video.generate",
		"mode": "image2video",
		"prompt": "Slow dolly-in toward the protagonist",
		"params": {"duration": 5, "ratio": "adaptive"},
		"output_count": 1,
		"media_inputs": [
			{"role": "first_frame", "media_asset_id": "` + firstFrameID.String() + `"},
			{"role": "last_frame", "media_asset_id": "` + lastFrameID.String() + `", "subject_binding_id": "` + subjectBindingID.String() + `"}
		]
	}`)

	var input quoteInput
	if err := decode(raw, &input); err != nil {
		t.Fatalf("decode quoteInput with media_inputs failed: %v", err)
	}
	if len(input.MediaInputs) != 2 {
		t.Fatalf("expected 2 media_inputs, got %d", len(input.MediaInputs))
	}
	if input.MediaInputs[0].Role != "first_frame" || input.MediaInputs[0].MediaAssetID != firstFrameID {
		t.Fatalf("unexpected first media_input: %+v", input.MediaInputs[0])
	}
	if input.MediaInputs[1].SubjectBindingID == nil || *input.MediaInputs[1].SubjectBindingID != subjectBindingID {
		t.Fatalf("unexpected second media_input subject_binding_id: %+v", input.MediaInputs[1])
	}

	item, err := input.gatewayItem(context.Background(), nil, domain.Scope{}, nil)
	if err != nil {
		t.Fatalf("gatewayItem failed: %v", err)
	}
	if len(item.MediaInputs) != 2 || item.MediaInputs[0].MediaAssetID != firstFrameID || item.MediaInputs[1].MediaAssetID != lastFrameID {
		t.Fatalf("gatewayItem did not forward media_inputs: %+v", item.MediaInputs)
	}

	schema := commandSchema(quoteInput{})
	var parsed map[string]any
	if err := json.Unmarshal([]byte(schema), &parsed); err != nil {
		t.Fatalf("invalid generated schema: %v", err)
	}
	props, _ := parsed["properties"].(map[string]any)
	if _, ok := props["media_inputs"]; !ok {
		t.Fatalf("expected media_inputs in operation_quote schema, got: %s", schema)
	}
}
