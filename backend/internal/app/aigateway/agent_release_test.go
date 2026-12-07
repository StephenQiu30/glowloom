package aigateway

import (
	"encoding/json"
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestAgentReleaseLimits(t *testing.T) {
	var input agentInput
	if err := json.Unmarshal([]byte(`{"model_key":"test","max_tokens":8192,"messages":[{"role":"user","content":"分镜"}],"tools":[{"name":"example","parameters":{"type":"object"}}]}`), &input); err != nil {
		t.Fatal(err)
	}
	m := domain.Model{Protocol: "chat", MaxOutput: 4096}
	raw, err := input.forRelease(m)
	var result map[string]any
	if err != nil || json.Unmarshal(raw, &result) != nil || result["max_tokens"] != float64(4096) || result["tools"] != nil || len(input.Tools) != 1 || input.MaxTokens != 8192 {
		t.Fatalf("incorrect release limits %s %v", raw, err)
	}
	input.Messages = append(input.Messages, json.RawMessage(`{"role":"tool","content":"result"}`))
	if _, err = input.forRelease(m); err == nil {
		t.Fatal("dropped tool history")
	}
}
