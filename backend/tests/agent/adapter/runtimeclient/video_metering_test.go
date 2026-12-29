package runtimeclient_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestNewVideoTokenMeterHTTP(t *testing.T) {
	token := strings.Repeat("v", 32)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/gateway/video/estimate-tokens" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer "+token || r.Header.Get("X-Agent-Audience") != "ai-gateway" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		var body struct {
			DurationSeconds int64 `json:"duration_seconds"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.DurationSeconds <= 0 {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"tokens": body.DurationSeconds * 1000})
	}))
	defer srv.Close()

	meter, err := runtimeclient.NewVideoTokenMeter(srv.URL, token)
	if err != nil {
		t.Fatalf("NewVideoTokenMeter: %v", err)
	}
	tokens, err := meter(context.Background(), domain.VideoTokenTerms{Seconds: 5})
	if err != nil || tokens != 5000 {
		t.Fatalf("expected 5000 tokens, got %d, err=%v", tokens, err)
	}
	if _, err := meter(context.Background(), domain.VideoTokenTerms{Seconds: 0}); !errors.Is(err, domain.ErrInvalid) {
		t.Fatalf("expected ErrInvalid for 0s, got %v", err)
	}
}
