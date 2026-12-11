package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// NewIndependentStore requires verified Backend admissions and performs all
// write fencing in Canvas-owned PostgreSQL transactions.
func NewIndependentStore(db *gorm.DB, media MediaReaderFactory) *Store {
	if media == nil {
		media = func(*gorm.DB) application.MediaReader { return preparedMediaReader{} }
	}
	store := NewScopedStore(db, media, IndependentProjectAccess)
	store.independent = true
	return store
}

// IndependentProjectAccess binds Backend admissions to a Canvas-owned transaction.
func IndependentProjectAccess(tx *gorm.DB) application.ProjectAccess {
	return independentProjectAccess{tx: tx}
}

// DocumentProject identifies the local target before consulting Backend for
// project authority. Its result alone grants no access to document contents.
func (s *Store) DocumentProject(ctx context.Context, document uuid.UUID) (uuid.UUID, error) {
	return documentProject(s.db.WithContext(ctx), document)
}

// DocumentRegistration locates an active document in a registered project.
func (s *Store) DocumentRegistration(ctx context.Context, id uuid.UUID) (application.Location, error) {
	return s.resolveDocumentRegistration(ctx, id, false)
}

// DeletedDocumentRegistration preserves authorization for delete receipt replay.
func (s *Store) DeletedDocumentRegistration(ctx context.Context, id uuid.UUID) (application.Location, error) {
	return s.resolveDocumentRegistration(ctx, id, true)
}

func (s *Store) resolveDocumentRegistration(ctx context.Context, id uuid.UUID, includeDeleted bool) (application.Location, error) {
	binding, err := s.readDocumentBinding(ctx, id, includeDeleted)
	return binding.Location, err
}

func (s *Store) readDocumentBinding(ctx context.Context, id uuid.UUID, includeDeleted bool) (application.DocumentBinding, error) {
	var binding application.DocumentBinding
	read := s.db.WithContext(ctx).Raw(`SELECT d.id AS canvas_id,d.project_id,p.scope_id,d.revision,d.create_time AS created_at,d.update_time AS updated_at FROM canvas.document d
JOIN canvas.project_registration p ON p.project_id=d.project_id
WHERE d.id=? AND (NOT d.is_delete OR ?) AND p.state='created'`, id, includeDeleted).Scan(&binding)
	if read.Error != nil {
		return binding, read.Error
	}
	if read.RowsAffected != 1 {
		return binding, application.ErrNotFound
	}
	return binding, nil
}

// ProjectRegistration locates the primary canvas of a registered project.
func (s *Store) ProjectRegistration(ctx context.Context, id uuid.UUID) (application.Location, error) {
	var location application.Location
	read := s.db.WithContext(ctx).Raw(`SELECT canvas_id,project_id,scope_id FROM canvas.project_registration
WHERE project_id=? AND state='created'`, id).Scan(&location)
	if read.Error != nil {
		return location, read.Error
	}
	if read.RowsAffected != 1 {
		return location, application.ErrNotFound
	}
	return location, nil
}

// ConfirmReadAdmission checks the admitted authority versions against the local fence.
func (s *Store) ConfirmReadAdmission(ctx context.Context, access application.AccessAdmission) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return FenceAuthority(tx, access.ExpiresAt, access.Versions)
	})
}

type independentProjectAccess struct{ tx *gorm.DB }

func (a independentProjectAccess) AuthorizeProject(ctx context.Context, actor identity.Principal, project uuid.UUID, write bool) error {
	access, err := admissionForProject(ctx, actor, project)
	if err != nil {
		return err
	}
	if write && !access.Writable {
		return identity.ErrForbidden
	}
	if err := FenceAuthority(a.tx, access.ExpiresAt, access.Versions); err != nil {
		return err
	}
	var bound bool
	err = a.tx.Raw(`SELECT EXISTS(SELECT 1 FROM canvas.project_registration WHERE project_id=? AND org_id=? AND scope_id=? AND canvas_id=? AND state='created')`,
		project, actor.OrgID, actor.ScopeID, access.Presentation.MainCanvasID).Scan(&bound).Error
	if err != nil {
		return err
	}
	if !bound {
		return application.ErrNotFound
	}
	return nil
}

func (a independentProjectAccess) ReadProjectPresentation(ctx context.Context, actor identity.Principal, project uuid.UUID) (application.ProjectPresentation, error) {
	access, err := admissionForProject(ctx, actor, project)
	return access.Presentation, err
}

func (a independentProjectAccess) AuthorizeCopyTarget(context.Context, identity.Principal, uuid.UUID) error {
	return identity.ErrForbidden
}

// The same transaction records a Canvas changed outbox event. The Backend
// activity projection consumes that event instead of sharing a transaction.
func (a independentProjectAccess) MarkProjectContentChanged(ctx context.Context, actor identity.Principal, project uuid.UUID) error {
	_, err := admissionForProject(ctx, actor, project)
	return err
}

func admissionForProject(ctx context.Context, actor identity.Principal, project uuid.UUID) (application.AccessAdmission, error) {
	access, ok := application.ReadAccessAdmission(ctx)
	if !ok || access.ProjectID != project || access.Actor != actor || project == uuid.Nil || actor.ID == uuid.Nil {
		return application.AccessAdmission{}, identity.ErrForbidden
	}
	return access, nil
}
