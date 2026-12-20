package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ServiceLifecycle owns durable cross-service commands in the Canvas database.
type ServiceLifecycle struct{ db *gorm.DB }

// NewServiceLifecycle binds lifecycle operations to the Canvas database.
func NewServiceLifecycle(db *gorm.DB) *ServiceLifecycle { return &ServiceLifecycle{db: db} }

// ReadDocumentBinding reads the location and revision of an active canvas.
func (s *ServiceLifecycle) ReadDocumentBinding(ctx context.Context, id uuid.UUID) (application.DocumentBinding, error) {
	return (&Store{db: s.db}).readDocumentBinding(ctx, id, false)
}

// RegisterProject creates or replays the document bound to the project creation.
func (s *ServiceLifecycle) RegisterProject(ctx context.Context, input application.ProjectRegistration) (application.ProjectRegistrationState, error) {
	return s.setProjectRegistration(ctx, input, application.ProjectRegistered)
}

// AbortProject records cancellation of a project registration.
func (s *ServiceLifecycle) AbortProject(ctx context.Context, input application.ProjectRegistration) (application.ProjectRegistrationState, error) {
	return s.setProjectRegistration(ctx, input, application.ProjectAborted)
}

func (s *ServiceLifecycle) setProjectRegistration(ctx context.Context, input application.ProjectRegistration, target application.ProjectRegistrationState) (application.ProjectRegistrationState, error) {
	if !input.Valid() {
		return "", application.ErrServiceConflict
	}
	var state application.ProjectRegistrationState
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lifecycleLock(tx, "project-registration/"+input.ProjectID.String(), false); err != nil {
			return err
		}
		var record struct {
			application.ProjectRegistration
			State application.ProjectRegistrationState
		}
		query := tx.Raw(`SELECT operation_id,project_id,canvas_id,org_id,scope_id,name,state
FROM canvas.project_registration WHERE project_id=?`, input.ProjectID).Scan(&record)
		if query.Error != nil {
			return query.Error
		}
		if query.RowsAffected == 0 {
			if err := tx.Exec(`INSERT INTO canvas.project_registration(project_id,operation_id,canvas_id,org_id,scope_id,name,state)
VALUES(?,?,?,?,?,?,?)`, input.ProjectID, input.OperationID, input.CanvasID, input.OrgID, input.ScopeID, input.Name, target).Error; err != nil {
				return err
			}
			if target == application.ProjectRegistered {
				if err := tx.Exec(`INSERT INTO canvas.document(id,project_id,name) VALUES(?,?,?)`, input.CanvasID, input.ProjectID, input.Name).Error; err != nil {
					return err
				}
				if input.Seed != nil {
					if err := seedRegisteredAsset(tx, input); err != nil {
						return err
					}
				}
			}
			state = target
			return nil
		}
		binding := input
		binding.Seed = nil
		if record.ProjectRegistration != binding {
			return application.ErrServiceConflict
		}
		if seed := input.Seed; seed != nil && record.State == application.ProjectRegistered {
			var matches bool
			if err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM canvas.asset_creation_receipt WHERE actor_id=? AND scope_id=? AND idem_key=? AND request_hash=? AND project_id=? AND document_id=? AND response_body->>'kind'=? AND response_body->>'template_key'=?)`, seed.ActorID, input.ScopeID, seed.Key, seed.RequestHash, input.ProjectID, input.CanvasID, seed.Kind, seed.TemplateKey).Scan(&matches).Error; err != nil {
				return err
			}
			if !matches {
				return application.ErrServiceConflict
			}
		}
		state = record.State
		if state == application.ProjectAborted || target == application.ProjectRegistered {
			return nil
		}
		// The caller has durably stopped publishing this provisional project.
		// Refuse to erase any document that has accepted edits or initialized Yjs.
		removed := tx.Exec(`UPDATE canvas.document SET is_delete=true,update_time=clock_timestamp()
WHERE id=? AND project_id=? AND revision=1 AND NOT is_delete
 AND NOT EXISTS(SELECT 1 FROM canvas.collab_document WHERE document_id=?)
 AND NOT EXISTS(SELECT 1 FROM canvas.document WHERE project_id=? AND id<>?)`,
			input.CanvasID, input.ProjectID, input.CanvasID, input.ProjectID, input.CanvasID)
		if removed.Error != nil {
			return removed.Error
		}
		if removed.RowsAffected != 1 {
			return application.ErrServiceConflict
		}
		if err := tx.Exec(`UPDATE canvas.project_registration SET state=? WHERE project_id=?`, target, input.ProjectID).Error; err != nil {
			return err
		}
		state = target
		return nil
	})
	if err != nil {
		return "", lifecycleConflict(err)
	}
	return state, nil
}

func lifecycleConflict(err error) error {
	var dbErr *pgconn.PgError
	if errors.As(err, &dbErr) && dbErr.Code == "23505" {
		return application.ErrServiceConflict
	}
	return err
}

func lifecycleLock(tx *gorm.DB, key string, shared bool) error {
	if shared {
		return tx.Exec(`SELECT pg_advisory_xact_lock_shared(hashtextextended(?, 0))`, key).Error
	}
	return tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?, 0))`, key).Error
}

// ordered is the JSON encoding of OrderedAuthorityVersions. Preserve the
// global lock order for both readers and invalidations in one round trip.
func lockAuthorityVersions(tx *gorm.DB, ordered []byte, shared bool) error {
	lock := "pg_advisory_xact_lock"
	if shared {
		lock = "pg_advisory_xact_lock_shared"
	}
	return tx.Exec(`SELECT `+lock+`(hashtextextended('authority/' || (v->>'kind') || '/' || (v->>'subject_id'), 0))
FROM jsonb_array_elements(?::jsonb) WITH ORDINALITY AS versions(v,ord) ORDER BY ord`, string(ordered)).Error
}

// InvalidateAuthority acknowledges only after the event and every watermark
// have committed. Duplicate transport deliveries resolve the same event.
func (s *ServiceLifecycle) InvalidateAuthority(ctx context.Context, id uuid.UUID, versions []application.AuthorityVersion) error {
	versions, err := application.OrderedAuthorityVersions(versions)
	if err != nil || id == uuid.Nil {
		return application.ErrServiceConflict
	}
	raw, err := json.Marshal(versions)
	if err != nil {
		return err
	}
	hash := sha256.Sum256(raw)
	digest := hex.EncodeToString(hash[:])
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lifecycleLock(tx, "authority-event/"+id.String(), false); err != nil {
			return err
		}
		var previous string
		query := tx.Raw(`SELECT payload_sha256 FROM canvas.authority_invalidation WHERE event_id=?`, id).Scan(&previous)
		if query.Error != nil {
			return query.Error
		}
		if query.RowsAffected == 1 {
			if previous != digest {
				return application.ErrServiceConflict
			}
			return nil
		}
		if err := lockAuthorityVersions(tx, raw, false); err != nil {
			return err
		}
		for _, version := range versions {
			if err := tx.Exec(`INSERT INTO canvas.authority_watermark(kind,subject_id,revision) VALUES(?,?,?)
ON CONFLICT(kind,subject_id) DO UPDATE SET revision=GREATEST(canvas.authority_watermark.revision,EXCLUDED.revision)`,
				version.Kind, version.Subject, version.Revision).Error; err != nil {
				return err
			}
		}
		return tx.Exec(`INSERT INTO canvas.authority_invalidation(event_id,payload_sha256) VALUES(?,?)`, id, digest).Error
	})
}

// FenceAuthority holds all affected scopes until the caller's document
// transaction commits or rolls back. Proofs are obtained from Backend first.
func FenceAuthority(tx *gorm.DB, expiresAt time.Time, versions []application.AuthorityVersion) error {
	return fenceAdmission(tx, application.AccessAdmission{ExpiresAt: expiresAt, Versions: versions}, false)
}

func fenceAdmission(tx *gorm.DB, access application.AccessAdmission, checkProject bool) error {
	if _, ok := tx.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return application.ErrServiceConflict
	}
	versions, err := application.OrderedAuthorityVersions(access.Versions)
	if err != nil {
		return err
	}
	ordered, err := json.Marshal(versions)
	if err != nil {
		return err
	}
	if err := lockAuthorityVersions(tx, ordered, true); err != nil {
		return err
	}
	// Use a new statement snapshot after waiting for all locks. Combining
	// the reads with lock acquisition could miss a concurrent invalidation.
	query := `SELECT clock_timestamp() < ? AND NOT EXISTS (
 SELECT 1 FROM jsonb_to_recordset(?::jsonb) AS proof(kind text,subject_id uuid,revision bigint)
 JOIN canvas.authority_watermark AS w USING (kind,subject_id)
 WHERE w.revision>proof.revision) AS valid`
	args := []any{access.ExpiresAt, string(ordered)}
	if checkProject {
		query += `, EXISTS(SELECT 1 FROM canvas.project_registration
 WHERE project_id=? AND org_id=? AND scope_id=? AND canvas_id=? AND state='created') AS bound`
		args = append(args, access.ProjectID, access.Actor.OrgID, access.Actor.ScopeID, access.Presentation.MainCanvasID)
	}
	var proof struct{ Valid, Bound bool }
	if err := tx.Raw(query, args...).Scan(&proof).Error; err != nil {
		return err
	}
	if !proof.Valid {
		return identity.ErrForbidden
	}
	if checkProject && !proof.Bound {
		return application.ErrNotFound
	}
	return nil
}

func lockAssetReferences(tx *gorm.DB, assetIDs []uuid.UUID, shared bool) error {
	assets := slices.Clone(assetIDs)
	slices.SortFunc(assets, func(a, b uuid.UUID) int { return slices.Compare(a[:], b[:]) })
	for _, id := range slices.Compact(assets) {
		if id == uuid.Nil {
			return application.ErrServiceConflict
		}
		if err := lifecycleLock(tx, "asset-reference/"+id.String(), shared); err != nil {
			return err
		}
	}
	return nil
}
