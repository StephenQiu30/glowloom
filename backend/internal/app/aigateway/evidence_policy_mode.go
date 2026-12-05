package aigateway

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// ResumeEvidenceIndex leaves lexical-only mode and admits a new Agent generation.
// Readers use lexical evidence until that generation covers its current sources.
func ResumeEvidenceIndex(ctx context.Context, db *gorm.DB, project, actor uuid.UUID) error {
	return changeEvidenceWriter(ctx, db, project, actor, evidencepg.WriterAgent)
}

// RollbackEvidenceToLexical invalidates the Agent generation without changing source versions.
func RollbackEvidenceToLexical(ctx context.Context, db *gorm.DB, project, actor uuid.UUID) error {
	return changeEvidenceWriter(ctx, db, project, actor, evidencepg.WriterLexical)
}

func changeEvidenceWriter(ctx context.Context, db *gorm.DB, project, actor uuid.UUID, writer string) error {
	if project == uuid.Nil || actor == uuid.Nil {
		return domain.ErrInvalid
	}
	return db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "evidence/"+project.String()).Error; err != nil {
			return err
		}
		org, err := evidencepg.ReadPolicyOrg(tx, project)
		if err != nil {
			return fmt.Errorf("read evidence policy binding: %w", err)
		}
		access, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, identity.Principal{ID: actor, OrgID: org}, project, true)
		if err != nil {
			return err
		}
		p, err := evidencepg.ReadPolicy(tx, project)
		if err != nil {
			return err
		}
		if p.ProjectID != project || p.ActorID != actor || p.ScopeID != access.OwnerScopeID {
			return domain.ErrForbidden
		}
		if p.IndexWriter == writer {
			return nil
		}
		if writer == evidencepg.WriterAgent && p.ReleaseID == uuid.Nil {
			return domain.ErrUnavailable
		}
		generation := uuid.New()
		if err := evidencepg.ChangeIndexWriter(tx, p, writer, generation); err != nil {
			return err
		}
		if writer == evidencepg.WriterLexical {
			return nil
		}
		p.Generation = generation
		return enqueueAgentEvidence(ctx, tx, p)
	})
}

func enqueueAgentEvidence(ctx context.Context, tx *gorm.DB, p evidencepg.Policy) error {
	ref := agentEvidenceIndexReference{ProjectID: p.ProjectID, ReleaseID: p.ReleaseID, ActorID: p.ActorID, OrgID: p.OrgID}
	return taskruntime.EnqueueReference(ctx, tx, agentEvidenceIndexTask, p.Generation.String(), time.Now(), ref)
}
