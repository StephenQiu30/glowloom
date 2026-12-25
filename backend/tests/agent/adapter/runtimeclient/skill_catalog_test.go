package runtimeclient_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

func TestListBuiltinSkillsHTTP(t *testing.T) {
	token := strings.Repeat("s", 32)
	projectID := uuid.New()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/agent/skills" {
			t.Fatalf("unexpected path %s", r.URL.Path)
		}
		if r.URL.Query().Get("project_id") != projectID.String() {
			t.Fatalf("unexpected project_id %q", r.URL.Query().Get("project_id"))
		}
		if r.Header.Get("Authorization") != "Bearer "+token || r.Header.Get("X-Agent-Audience") != "agent" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"skills": []contract.BuiltinSkill{
				{
					Name:        "storyboard-skill",
					Title:       "Storyboard",
					Description: "Builds storyboards",
					Version:     "1.0.0",
					SourceKind:  "builtin",
				},
			},
		})
	}))
	defer srv.Close()

	client, err := runtimeclient.New(srv.URL, token)
	if err != nil {
		t.Fatalf("runtimeclient.New: %v", err)
	}
	skills, err := client.ListBuiltinSkills(context.Background(), projectID)
	if err != nil {
		t.Fatalf("ListBuiltinSkills: %v", err)
	}
	if len(skills) != 1 || skills[0].BuiltinName != "storyboard-skill" || skills[0].Version != "1.0.0" {
		t.Fatalf("unexpected skills: %+v", skills)
	}
}
