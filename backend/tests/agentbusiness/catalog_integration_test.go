package agentbusiness_test

import (
	"testing"
	"time"

	"github.com/google/uuid"

	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
)

func TestPublishedSkillCatalogIsVersionedAndProjectScoped(t *testing.T) {
	db := agentBusinessDB(t)
	tx := db.Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	t.Cleanup(func() { _ = tx.Rollback() })
	store := agentwire.NewBusinessStore(tx, nil, time.Now)

	projectID, otherProject := uuid.New(), uuid.New()
	skillID := uuid.New()
	now := time.Now().UTC()
	rows := []struct {
		id                    uuid.UUID
		name, version, source string
		projectID             *uuid.UUID
		enabled               bool
		published, revoked    *time.Time
	}{
		{skillID, "catalog-probe", "9.9.0", "builtin", nil, true, timestamp(now.Add(-time.Hour)), nil},
		{skillID, "catalog-probe", "10.0.0", "builtin", nil, true, &now, nil},
		{skillID, "catalog-probe", "11.0.0", "builtin", nil, false, &now, nil},
		{uuid.New(), "catalog-probe", "1.0.0", "project", &projectID, true, &now, nil},
		{uuid.New(), "foreign-probe", "1.0.0", "project", &otherProject, true, &now, nil},
		{uuid.New(), "private-probe", "1.0.0", "private", &projectID, true, &now, nil},
		{uuid.New(), "draft-probe", "1.0.0", "marketplace", nil, true, nil, nil},
		{uuid.New(), "revoked-probe", "1.0.0", "marketplace", nil, true, &now, &now},
	}
	for _, row := range rows {
		err := tx.Table("agent_business.skill_version").Create(map[string]any{
			"skill_id": row.id, "name": row.name, "version": row.version,
			"source_kind": row.source, "project_id": row.projectID, "enabled": row.enabled,
			"published_at": row.published, "revoked_at": row.revoked, "resource_hash": "digest",
			"description": "Probe", "body": "# Probe", "metadata": `{"entries":["studio"]}`,
			"org_id": uuid.Nil, "scope_id": uuid.Nil, "owner_actor_id": uuid.Nil,
		}).Error
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		projectID     uuid.UUID
		entry         string
		kind, version string
	}{
		{uuid.Nil, "", "builtin", "10.0.0"},
		{projectID, "studio", "project", "1.0.0"},
		{projectID, "canvas", "", ""},
	} {
		got, err := store.ListPublishedCatalogSkills(t.Context(), tc.projectID, tc.entry)
		if err != nil {
			t.Fatal(err)
		}
		if tc.kind == "" {
			if len(got) != 0 {
				t.Fatalf("unexpected Skills for entry %q: %+v", tc.entry, got)
			}
		} else if len(got) != 1 || got[0].SourceKind != tc.kind || got[0].Version != tc.version {
			t.Fatalf("project %s, entry %q: got %+v, want %s %s", tc.projectID, tc.entry, got, tc.kind, tc.version)
		}
	}
}

func timestamp(value time.Time) *time.Time { return &value }
