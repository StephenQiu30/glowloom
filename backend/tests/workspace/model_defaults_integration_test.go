package workspace_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	workspacedomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gatewaydomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestGatewayModelDefaultsAuditsAndReplaysOnce(t *testing.T) {
	ctx, db := workspaceMigrationDB(t)
	actor, project := lifecycleActorProject(ctx, t, db)
	service := workspace.NewModelDefaultsService(aigateway.Defaults{Runtime: &aigateway.Runtime{DB: db}}, time.Now)
	input := workspace.ModelDefaultsChange{
		ProjectID: project, ExpectedRevision: 1, DefaultModels: map[string]string{},
		IdempotencyKey: uuid.New(), RequestID: uuid.NewString(),
	}
	saved, err := service.Save(ctx, actor, input)
	require.NoError(t, err)
	require.EqualValues(t, 2, saved.Revision)
	countAudits := func() int64 {
		var count int64
		require.NoError(t, db.Raw(`SELECT count(*) FROM infra.outbox WHERE partition_key=? AND payload->'data'->>'action'='project.defaults_changed'`, project.String()).Scan(&count).Error)
		return count
	}
	require.EqualValues(t, 1, countAudits())
	input.RequestID = uuid.NewString()
	replay, err := service.Save(ctx, actor, input)
	require.NoError(t, err)
	require.Equal(t, saved, replay)
	require.EqualValues(t, 1, countAudits())

	changed := input
	changed.DefaultModels = map[string]string{"image.generate": "other"}
	_, err = service.Save(ctx, actor, changed)
	require.ErrorIs(t, err, workspacesource.ErrIdempotencyConflict)
	changed.IdempotencyKey = uuid.New()
	_, err = service.Save(ctx, actor, changed)
	require.ErrorIs(t, err, workspacedomain.ErrProjectRevisionConflict)
	other, _ := lifecycleActorProject(ctx, t, db)
	_, err = service.Read(ctx, other, project)
	require.ErrorIs(t, err, workspacesource.ErrProjectNotFound)
	require.NoError(t, db.Exec(`UPDATE workspace.project SET status='archived' WHERE id=?`, project).Error)
	archived, err := service.Read(ctx, actor, project)
	require.NoError(t, err)
	require.Equal(t, saved, archived)
	changed.ExpectedRevision = 2
	_, err = service.Save(ctx, actor, changed)
	require.ErrorIs(t, err, workspacedomain.ErrProjectStateConflict)
	require.NoError(t, db.Exec(`UPDATE workspace.project SET default_models='{"text.generate":42}' WHERE id=?`, project).Error)
	_, err = service.Read(ctx, actor, project)
	var invalidType *json.UnmarshalTypeError
	require.ErrorAs(t, err, &invalidType)
	require.NotErrorIs(t, err, workspace.ErrInvalidModelDefaults)
}

func TestGatewayModelDefaultsRuntimeRoleUsesAvailableModels(t *testing.T) {
	ctx, db := workspaceMigrationDB(t)
	actor, project := lifecycleActorProject(ctx, t, db)
	admin := gatewaypg.New(db, actor, func(context.Context, *gorm.DB, identity.Principal, uuid.UUID, uuid.UUID, bool) error { return nil })
	price := gatewaydomain.Price{Input: 1000, Output: 1000, Currency: "CNY", FX: "1", Multiplier: "1", Discount: "1"}
	model := gatewaydomain.Model{ID: uuid.New(), Name: "defaults-" + project.String(), Protocol: "chat", MaxInput: 8192, MaxOutput: 1000, Price: price, PurchaseCap: 10000}
	route := gatewaydomain.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: project.String(), Protocol: model.Protocol, BaseURL: "https://8.8.8.8/v1", UpstreamModel: "fixture-model", Purchase: price}
	require.NoError(t, admin.PublishModel(ctx, model))
	selectModel := func(tx *gorm.DB, revision int64) error {
		service := workspace.NewModelDefaultsService(aigateway.Defaults{Runtime: &aigateway.Runtime{DB: tx}}, time.Now)
		_, err := service.Save(ctx, actor, workspace.ModelDefaultsChange{
			ProjectID: project, ExpectedRevision: revision, DefaultModels: map[string]string{"text.generate": model.Name},
			IdempotencyKey: uuid.New(), RequestID: uuid.NewString(),
		})
		return err
	}
	require.ErrorIs(t, selectModel(db, 1), workspace.ErrDefaultModelUnavailable)
	require.NoError(t, admin.PublishRoute(ctx, route, []byte("synthetic"), "fixture", 2, 100))
	duplicate := model
	duplicate.ID, duplicate.Protocol = uuid.New(), "responses"
	duplicateRoute := route
	duplicateRoute.ID, duplicateRoute.ModelID, duplicateRoute.Credential, duplicateRoute.Group, duplicateRoute.Protocol = uuid.New(), duplicate.ID, uuid.New(), uuid.NewString(), duplicate.Protocol
	require.NoError(t, admin.PublishModel(ctx, duplicate))
	require.NoError(t, admin.PublishRoute(ctx, duplicateRoute, []byte("synthetic"), "fixture", 2, 100))
	require.ErrorIs(t, selectModel(db, 1), workspace.ErrDefaultModelUnavailable)
	require.NoError(t, db.Exec(`UPDATE ai.credential SET state='disabled' WHERE id=?`, duplicateRoute.Credential).Error)
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`SET LOCAL ROLE glowloom_app`).Error; err != nil {
			return err
		}
		return selectModel(tx, 1)
	}))
	require.NoError(t, db.Exec(`UPDATE ai.credential SET state='disabled' WHERE id=?`, route.Credential).Error)
	require.ErrorIs(t, selectModel(db, 2), workspace.ErrDefaultModelUnavailable)
	service := workspace.NewModelDefaultsService(aigateway.Defaults{Runtime: &aigateway.Runtime{DB: db}}, time.Now)
	saved, err := service.Read(ctx, actor, project)
	require.NoError(t, err)
	require.EqualValues(t, 2, saved.Revision)
	require.Equal(t, map[string]string{"text.generate": model.Name}, saved.DefaultModels)
}

func TestGatewayModelDefaultsReplaysEarlierReceipts(t *testing.T) {
	for _, storage := range []string{"gateway", "workspace"} {
		t.Run(storage, func(t *testing.T) {
			ctx, db := workspaceMigrationDB(t)
			actor, project := lifecycleActorProject(ctx, t, db)
			service := workspace.NewModelDefaultsService(aigateway.Defaults{Runtime: &aigateway.Runtime{DB: db}}, time.Now)
			input := workspace.ModelDefaultsChange{
				ProjectID: project, ExpectedRevision: 1, DefaultModels: map[string]string{"text.generate": "prior-model"},
				IdempotencyKey: uuid.New(), RequestID: uuid.NewString(),
			}
			stored := workspace.ModelDefaults{ProjectID: project, Revision: 2, DefaultModels: input.DefaultModels}
			response, err := json.Marshal(stored)
			require.NoError(t, err)
			models, err := json.Marshal(stored.DefaultModels)
			require.NoError(t, err)
			require.NoError(t, db.Exec(`UPDATE workspace.project SET revision=2,default_models=?::jsonb WHERE id=?`, string(models), project).Error)
			if storage == "gateway" {
				body, err := json.Marshal(input)
				require.NoError(t, err)
				normalized, err := gatewaydomain.CanonicalJSON(body)
				require.NoError(t, err)
				require.NoError(t, db.Exec(`INSERT INTO ai.project_command(actor_id,command_key,input_hash,response) VALUES(?,?,?,?::jsonb)`, actor.ID, input.IdempotencyKey, gatewaydomain.Digest(normalized), string(response)).Error)
			} else {
				body := fmt.Sprintf(`{"Contract":"project.model-defaults.v1","OrgID":%q,"Project":%q,"Revision":1,"Models":{"text.generate":"prior-model"}}`, actor.OrgID, project)
				require.NoError(t, db.Exec(`INSERT INTO infra.idempotency_record(id,actor_id,idem_key,request_hash,status_code,response_body,expires_at) VALUES(?,?,?,?,200,?::jsonb,now()+interval '1 hour')`, uuid.New(), actor.ID, input.IdempotencyKey.String(), gatewaydomain.Digest([]byte(body)), string(response)).Error)
			}
			input.RequestID = uuid.NewString()
			replay, err := service.Save(ctx, actor, input)
			require.NoError(t, err)
			require.Equal(t, stored, replay)
			input.DefaultModels = map[string]string{}
			_, err = service.Save(ctx, actor, input)
			require.ErrorIs(t, err, workspacesource.ErrIdempotencyConflict)
			var audits int64
			require.NoError(t, db.Raw(`SELECT count(*) FROM infra.outbox WHERE partition_key=? AND payload->'data'->>'action'='project.defaults_changed'`, project.String()).Scan(&audits).Error)
			require.Zero(t, audits)
		})
	}
}

func TestGatewayModelDefaultsIgnoresUnrelatedLegacyReceipt(t *testing.T) {
	ctx, db := workspaceMigrationDB(t)
	actor, project := lifecycleActorProject(ctx, t, db)
	service := workspace.NewModelDefaultsService(aigateway.Defaults{Runtime: &aigateway.Runtime{DB: db}}, time.Now)
	input := workspace.ModelDefaultsChange{
		ProjectID: project, ExpectedRevision: 1, DefaultModels: map[string]string{},
		IdempotencyKey: uuid.New(), RequestID: uuid.NewString(),
	}
	require.NoError(t, db.Exec(`INSERT INTO infra.idempotency_record(id,actor_id,idem_key,request_hash,status_code,response_body,expires_at)
		VALUES(?,?,?,?,200,'{"name":"preference","revision":2}'::jsonb,now()+interval '1 hour')`,
		uuid.New(), actor.ID, input.IdempotencyKey.String(), gatewaydomain.Digest([]byte("other-command"))).Error)
	saved, err := service.Save(ctx, actor, input)
	require.NoError(t, err)
	require.EqualValues(t, 2, saved.Revision)
}

func TestGatewayModelDefaultsRollsBackWhenAuditCannotBeRecorded(t *testing.T) {
	ctx, db := workspaceMigrationDB(t)
	actor, project := lifecycleActorProject(ctx, t, db)
	store := aigateway.Defaults{Runtime: &aigateway.Runtime{DB: db}}
	service := workspace.NewModelDefaultsService(store, time.Now)
	input := workspace.ModelDefaultsChange{
		ProjectID: project, ExpectedRevision: 1, DefaultModels: map[string]string{},
		IdempotencyKey: uuid.New(), RequestID: uuid.NewString(),
	}
	saved, err := service.Save(ctx, actor, input)
	require.NoError(t, err)
	invalidAudit := identity.OutboxEvent{ID: uuid.New(), Topic: "glowloom.audit.recorded.v1", PartitionKey: project.String(), Payload: json.RawMessage(`{`)}
	input.ExpectedRevision, input.IdempotencyKey, input.RequestID = saved.Revision, uuid.New(), uuid.NewString()
	_, err = store.SaveModelDefaults(ctx, actor, input, invalidAudit)
	require.ErrorContains(t, err, "record default models audit")
	current, err := service.Read(ctx, actor, project)
	require.NoError(t, err)
	require.Equal(t, saved, current)
	var receipts int64
	require.NoError(t, db.Raw(`SELECT count(*) FROM ai.project_command WHERE actor_id=? AND command_key=?`, actor.ID, input.IdempotencyKey).Scan(&receipts).Error)
	require.Zero(t, receipts)
}

func TestGatewayModelDefaultsConcurrentWritersGetRevisionConflict(t *testing.T) {
	ctx, db := workspaceMigrationDB(t)
	actor, project := lifecycleActorProject(ctx, t, db)
	service := workspace.NewModelDefaultsService(aigateway.Defaults{Runtime: &aigateway.Runtime{DB: db}}, time.Now)
	start := make(chan struct{})
	results := make(chan error, 2)
	for range 2 {
		go func() {
			<-start
			_, err := service.Save(ctx, actor, workspace.ModelDefaultsChange{
				ProjectID: project, ExpectedRevision: 1, DefaultModels: map[string]string{},
				IdempotencyKey: uuid.New(), RequestID: uuid.NewString(),
			})
			results <- err
		}()
	}
	close(start)
	var saved, conflicts int
	for range 2 {
		err := <-results
		switch {
		case err == nil:
			saved++
		case errors.Is(err, workspacedomain.ErrProjectRevisionConflict):
			conflicts++
		default:
			t.Errorf("concurrent default model change: %v", err)
		}
	}
	require.Equal(t, 1, saved)
	require.Equal(t, 1, conflicts)
}
