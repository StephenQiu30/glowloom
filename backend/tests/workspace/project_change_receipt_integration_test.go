package workspace_test

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"

	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
)

func TestProjectCoverPermanentZeroRowReceiptRollsBack(t *testing.T) {
	ctx, db, owner := coverTestDB(t)
	actor, project := lifecycleActorProject(ctx, t, owner)
	asset := seedCoverAsset(t, owner, project, "image")
	name := "cover_zero_" + uuid.New().String()[:8]
	lifecycleFixtureSQL(t, owner, fmt.Sprintf(`CREATE FUNCTION workspace.%s() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.actor_id='%s'::uuid THEN RETURN NULL;END IF;RETURN NEW;END;$$;CREATE TRIGGER %s BEFORE INSERT ON workspace.project_change_command FOR EACH ROW EXECUTE FUNCTION workspace.%s()`, name, actor.ID.String(), name, name))
	defer func() {
		lifecycleFixtureSQL(t, owner, fmt.Sprintf(`DROP TRIGGER %s ON workspace.project_change_command;DROP FUNCTION workspace.%s()`, name, name))
	}()
	if _, err := workspaceapp.NewProjectLifecycle(coverStore(db), time.Now).Change(ctx, actor, coverChange(project, 1, &asset)); err == nil {
		t.Fatal("zero row receipt accepted")
	}
	var row struct {
		Revision, Events, Receipts int64
		Cover                      *uuid.UUID
	}
	if err := db.Raw(`SELECT p.revision,p.cover_asset_id AS cover,(SELECT count(*) FROM infra.outbox WHERE partition_key=p.id::text)AS events,(SELECT count(*) FROM workspace.project_change_command WHERE project_id=p.id)AS receipts FROM workspace.project p WHERE id=?`, project).Scan(&row).Error; err != nil || row.Revision != 1 || row.Cover != nil || row.Events != 0 || row.Receipts != 0 {
		t.Fatal("zero row produced partial commit", row, err)
	}
}

func TestProjectCoverPermanentHTTPKeyMismatchIsConflictAndSchemaRetention(t *testing.T) {
	ctx, db, owner := coverTestDB(t)
	actor, project := lifecycleActorProject(ctx, t, owner)
	path := "/api/projects/" + project.String()
	key := uuid.NewString()
	first := projectHTTPRequest(ctx, coverRouter(db, actor), "PATCH", path, key, []byte(`{"expected_revision":1,"name":"first permanent result"}`))
	if first.Code != 200 {
		t.Fatal(first.Code, first.Body.String())
	}
	conflict := projectHTTPRequest(ctx, coverRouter(db, actor), "PATCH", path, key, []byte(`{"expected_revision":1,"name":"other input"}`))
	if conflict.Code != 409 {
		t.Fatal("permanent HTTP key reuse must conflict", conflict.Code, conflict.Body.String())
	}
	tx := owner.Begin()
	defer rollbackLifecycleTest(t, tx)
	for _, statement := range []string{
		`UPDATE workspace.project_change_command SET response_body='{}'::jsonb WHERE actor_id=? AND idem_key=?`,
		`DELETE FROM workspace.project_change_command WHERE actor_id=? AND idem_key=?`,
	} {
		if err := tx.Exec(`SAVEPOINT project_change_mutation_probe`).Error; err != nil {
			t.Fatal(err)
		}
		mutationErr := tx.Exec(statement, actor.ID, uuid.MustParse(key)).Error
		if err := tx.Exec(`ROLLBACK TO SAVEPOINT project_change_mutation_probe`).Error; err != nil {
			t.Fatal(err)
		}
		if err := tx.Exec(`RELEASE SAVEPOINT project_change_mutation_probe`).Error; err != nil {
			t.Fatal(err)
		}
		var pgErr *pgconn.PgError
		if !errors.As(mutationErr, &pgErr) || pgErr.Code != "42501" {
			t.Fatalf("permanent receipt mutation returned %v, want append-only denial", mutationErr)
		}
	}
	var exists bool
	if err := db.Raw(`SELECT EXISTS(SELECT 1 FROM workspace.project_change_command WHERE actor_id=? AND idem_key=?)`, actor.ID, uuid.MustParse(key)).Scan(&exists).Error; err != nil || !exists {
		t.Fatal("schema did not retain receipt", err)
	}
}
