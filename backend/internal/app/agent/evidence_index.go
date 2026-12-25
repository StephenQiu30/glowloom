package agent

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// EvidenceIndexHandler extracts only the current adopted script's verified text.
func EvidenceIndexHandler(db *gorm.DB, objects script.PrivateObjects) taskruntime.Handler {
	store := sourceStore(db)
	sources := script.NewSourceService(store, objects, time.Now)
	return taskruntime.WithReference(15*time.Minute, func(ctx context.Context, job taskruntime.Job, ref evidencepg.ScriptIndexRequest) error {
		if job.BusinessID != ref.BusinessID() || ref.ProjectID == uuid.Nil || ref.OrgID == uuid.Nil ||
			ref.ActorID == uuid.Nil || ref.VersionID == uuid.Nil {
			return errors.New("invalid script evidence job")
		}
		lookup := evidencepg.PendingScriptIndex
		if ref.AnalysisOnly {
			lookup = evidencepg.PendingAnalysis
		}
		pending, err := lookup(db.WithContext(ctx), ref.ProjectID)
		if err != nil || pending != ref.VersionID {
			return err
		}
		actor := script.Actor{ID: ref.ActorID, OrgID: ref.OrgID}
		save := func(chunks []evidencepg.ScriptChunk, finish bool) error {
			return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
				_, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, identity.Principal{ID: ref.ActorID, OrgID: ref.OrgID}, ref.ProjectID, false)
				if err != nil {
					return err
				}
				return evidencepg.SaveScriptIndexStep(tx, ref, chunks, finish)
			})
		}
		text, err := sources.VersionText(ctx, actor, ref.ProjectID, ref.VersionID)
		if err == nil {
			err = store.AnalyzeBook(ctx, actor, ref.ProjectID, ref.VersionID, text)
		}
		if err == nil && !ref.AnalysisOnly {
			var done map[uuid.UUID]bool
			done, err = evidencepg.StagedSources(db.WithContext(ctx), ref)
			if err == nil {
				err = sources.VisitAdoptedSourceText(ctx, actor, ref.ProjectID, ref.VersionID, done, func(source uuid.UUID, plain string) error {
					return save(evidencepg.ScriptChunks(ref, source, plain), false)
				})
			}
		}
		if err == nil && !ref.AnalysisOnly {
			err = save(nil, true)
		}
		if errors.Is(err, script.ErrConflict) || errors.Is(err, script.ErrNotFound) || errors.Is(err, workspacesource.ErrProjectNotFound) || errors.Is(err, workspacesource.ErrScopeNotFound) {
			return nil
		}
		return err
	})
}
