// Package postgres persists immutable subjects under current creation-scope authority.
package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// Factories bind consuming ports to the exact subject transaction.
type Factories struct {
	VoiceCapability VoiceCapabilityReader
	Scope           func(*gorm.DB) application.ScopeAccess
	Media           func(*gorm.DB) application.MediaAccess
}

// VoiceCapabilityReader reads speech availability using the subject list transaction.
type VoiceCapabilityReader func(context.Context, *gorm.DB, identity.Principal) (application.Capability, error)

// Store contains no request identity or ambient scope.
type Store struct {
	db        *gorm.DB
	factories Factories
}

// NewStore injects transaction-bound current authority and media proof factories.
func NewStore(db *gorm.DB, factories Factories) *Store { return &Store{db: db, factories: factories} }

type bound struct {
	tx    *gorm.DB
	actor identity.Principal
	scope application.ScopeFacts
	media application.MediaAccess
}

func (b *bound) Scope() application.ScopeFacts  { return b.scope }
func (b *bound) Media() application.MediaAccess { return b.media }

func (s *Store) authorize(ctx context.Context, tx *gorm.DB, a identity.Principal, write bool) (*bound, error) {
	if s == nil || s.factories.Scope == nil || s.factories.Scope(tx) == nil {
		return nil, application.ErrUnavailable
	}
	facts, err := s.factories.Scope(tx).Resolve(ctx, a, write)
	if err != nil {
		return nil, err
	}
	if facts.ScopeID != a.ScopeID || facts.PhysicalScopeID != a.OrgID || facts.ScopeID == uuid.Nil || facts.PhysicalScopeID == uuid.Nil || a.ID == uuid.Nil {
		return nil, application.ErrNotFound
	}
	result := &bound{tx: tx, actor: a, scope: facts}
	if s.factories.Media != nil {
		result.media = s.factories.Media(tx)
	}
	return result, nil
}

// Write retains current authority through permanent receipt replay and commit.
func (s *Store) Write(ctx context.Context, a identity.Principal, run func(application.Transaction) (application.CommandResult, error)) (application.CommandResult, error) {
	if s == nil || s.db == nil {
		return application.CommandResult{}, application.ErrUnavailable
	}
	var result application.CommandResult
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		b, err := s.authorize(ctx, tx, a, true)
		if err != nil {
			return err
		}
		result, err = run(b)
		return err
	})
	return result, err
}

func (s *Store) read(ctx context.Context, a identity.Principal, run func(*bound) error) error {
	if s == nil || s.db == nil {
		return application.ErrUnavailable
	}
	return platformdb.ReadSnapshot(ctx, s.db, func(tx *gorm.DB) error {
		b, err := s.authorize(ctx, tx, a, false)
		if err != nil {
			return err
		}
		return run(b)
	})
}

type subjectCommandRow struct {
	ActorID         uuid.UUID        `gorm:"column:actor_id"`
	IdemKey         uuid.UUID        `gorm:"column:idem_key"`
	OwnerScopeID    uuid.UUID        `gorm:"column:owner_scope_id"`
	PhysicalScopeID uuid.UUID        `gorm:"column:physical_scope_id"`
	RequestSHA256   string           `gorm:"column:request_sha256"`
	ResponseBody    platformdb.JSONB `gorm:"column:response_body"`
}

func (subjectCommandRow) TableName() string { return "subject.command" }

type subjectHeadRow struct {
	ID               uuid.UUID  `gorm:"column:id"`
	OwnerScopeID     uuid.UUID  `gorm:"column:owner_scope_id"`
	PhysicalScopeID  uuid.UUID  `gorm:"column:physical_scope_id"`
	Revision         int64      `gorm:"column:revision"`
	CurrentVersionID uuid.UUID  `gorm:"column:current_version_id"`
	CreatedBy        uuid.UUID  `gorm:"column:created_by"`
	CreatedAt        time.Time  `gorm:"column:created_at"`
	UpdatedAt        time.Time  `gorm:"column:updated_at"`
	DeletedAt        *time.Time `gorm:"column:deleted_at"`
}

func (subjectHeadRow) TableName() string { return "subject.subject_head" }

type subjectVersionRow struct {
	ID              uuid.UUID        `gorm:"column:id"`
	SubjectID       uuid.UUID        `gorm:"column:subject_id"`
	OwnerScopeID    uuid.UUID        `gorm:"column:owner_scope_id"`
	PhysicalScopeID uuid.UUID        `gorm:"column:physical_scope_id"`
	VersionNo       int64            `gorm:"column:version_no"`
	PreviousID      *uuid.UUID       `gorm:"column:previous_id"`
	CreatedBy       uuid.UUID        `gorm:"column:created_by"`
	CreatedAt       time.Time        `gorm:"column:created_at"`
	Content         platformdb.JSONB `gorm:"column:content"`
	ContentSHA256   string           `gorm:"column:content_sha256"`
}

func (subjectVersionRow) TableName() string { return "subject.subject_version" }

type subjectMediaBindingRow struct {
	BindingID       uuid.UUID        `gorm:"column:binding_id"`
	SubjectID       uuid.UUID        `gorm:"column:subject_id"`
	VersionID       uuid.UUID        `gorm:"column:version_id"`
	OwnerScopeID    uuid.UUID        `gorm:"column:owner_scope_id"`
	PhysicalScopeID uuid.UUID        `gorm:"column:physical_scope_id"`
	Position        int              `gorm:"column:position"`
	Role            string           `gorm:"column:role"`
	AssetID         uuid.UUID        `gorm:"column:asset_id"`
	AssetRevision   int64            `gorm:"column:asset_revision"`
	Kind            string           `gorm:"column:kind"`
	SHA256          string           `gorm:"column:sha256"`
	BindingSHA256   string           `gorm:"column:binding_sha256"`
	Fact            platformdb.JSONB `gorm:"column:fact"`
}

func (subjectMediaBindingRow) TableName() string { return "subject.media_binding" }

type subjectFavoriteRow struct {
	ActorID         uuid.UUID `gorm:"column:actor_id"`
	SubjectID       uuid.UUID `gorm:"column:subject_id"`
	OwnerScopeID    uuid.UUID `gorm:"column:owner_scope_id"`
	PhysicalScopeID uuid.UUID `gorm:"column:physical_scope_id"`
	Favorite        bool      `gorm:"column:favorite"`
}

func (subjectFavoriteRow) TableName() string { return "subject.favorite" }

// advisoryLockSubjectCommand acquires a PostgreSQL transaction-scoped advisory lock, which GORM has no query builder for.
func advisoryLockSubjectCommand(tx *gorm.DB, key string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?,0))`, key).Error
}

func (b *bound) Replay(ctx context.Context, key uuid.UUID, hash string) (*application.CommandResult, error) {
	if err := advisoryLockSubjectCommand(b.tx.WithContext(ctx), "subject-command/"+b.actor.ID.String()+"/"+key.String()); err != nil {
		return nil, err
	}
	var row struct {
		OwnerScopeID, PhysicalScopeID uuid.UUID
		RequestSHA256                 string
		ResponseBody                  platformdb.JSONB
	}
	r := b.tx.WithContext(ctx).Table("subject.command").
		Select("owner_scope_id, physical_scope_id, request_sha256, response_body").
		Where("actor_id = ? AND idem_key = ?", b.actor.ID, key).
		Scan(&row)
	if r.Error != nil {
		return nil, r.Error
	}
	if r.RowsAffected == 0 {
		return nil, nil
	}
	if row.OwnerScopeID != b.scope.ScopeID || row.PhysicalScopeID != b.scope.PhysicalScopeID || row.RequestSHA256 != hash {
		return nil, application.ErrKeyConflict
	}
	var result application.CommandResult
	if len(row.ResponseBody) > 1<<20 || json.Unmarshal(row.ResponseBody, &result) != nil {
		return nil, application.ErrUnavailable
	}
	return &result, nil
}

func (b *bound) Record(ctx context.Context, key uuid.UUID, hash string, result application.CommandResult) error {
	body, err := json.Marshal(result)
	if err != nil || len(body) > 1<<20 {
		return application.ErrUnavailable
	}
	return changed(b.tx.WithContext(ctx).Create(&subjectCommandRow{
		ActorID:         b.actor.ID,
		IdemKey:         key,
		OwnerScopeID:    b.scope.ScopeID,
		PhysicalScopeID: b.scope.PhysicalScopeID,
		RequestSHA256:   hash,
		ResponseBody:    platformdb.JSONB(body),
	}))
}

func changed(result *gorm.DB) error {
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return application.ErrConflict
	}
	return nil
}

func (b *bound) Find(ctx context.Context, id uuid.UUID) (domain.Head, domain.Version, bool, error) {
	row, err := b.detailRow(ctx, id, true)
	if err != nil {
		return domain.Head{}, domain.Version{}, false, err
	}
	return decode(row)
}

func (b *bound) Publish(ctx context.Context, h domain.Head, v domain.Version, expected int64) error {
	if h.OwnerScopeID != b.scope.ScopeID || h.PhysicalScopeID != b.scope.PhysicalScopeID || v.OwnerScopeID != h.OwnerScopeID || v.PhysicalScopeID != h.PhysicalScopeID || v.SubjectID != h.ID || v.ID != h.VersionID || v.Content.Validate() != nil {
		return domain.ErrInvalid
	}
	if expected == 0 {
		if err := changed(b.tx.WithContext(ctx).Select("id", "owner_scope_id", "physical_scope_id", "revision", "current_version_id", "created_by", "created_at", "updated_at").Create(&subjectHeadRow{
			ID:               h.ID,
			OwnerScopeID:     h.OwnerScopeID,
			PhysicalScopeID:  h.PhysicalScopeID,
			Revision:         h.Revision,
			CurrentVersionID: h.VersionID,
			CreatedBy:        h.CreatedBy,
			CreatedAt:        h.CreatedAt,
			UpdatedAt:        h.UpdatedAt,
		})); err != nil {
			return err
		}
	}
	content, err := json.Marshal(v.Content)
	if err != nil || len(content) > 1<<20 {
		return domain.ErrInvalid
	}
	if err := changed(b.tx.WithContext(ctx).Create(&subjectVersionRow{
		ID:              v.ID,
		SubjectID:       v.SubjectID,
		OwnerScopeID:    v.OwnerScopeID,
		PhysicalScopeID: v.PhysicalScopeID,
		VersionNo:       v.Number,
		PreviousID:      v.PreviousID,
		CreatedBy:       v.CreatedBy,
		CreatedAt:       v.CreatedAt,
		Content:         platformdb.JSONB(content),
		ContentSHA256:   v.SHA256,
	})); err != nil {
		return err
	}
	for _, entry := range bindings(v.Content) {
		fact, err := json.Marshal(entry.binding.Media)
		if err != nil {
			return err
		}
		hash, err := domain.Digest(entry.binding)
		if err != nil {
			return err
		}
		media := entry.binding.Media
		if err := changed(b.tx.WithContext(ctx).Create(&subjectMediaBindingRow{
			BindingID:       entry.binding.ID,
			SubjectID:       h.ID,
			VersionID:       v.ID,
			OwnerScopeID:    h.OwnerScopeID,
			PhysicalScopeID: h.PhysicalScopeID,
			Position:        entry.position,
			Role:            entry.role,
			AssetID:         media.AssetID,
			AssetRevision:   media.Revision,
			Kind:            media.Kind,
			SHA256:          media.SHA256,
			BindingSHA256:   hash,
			Fact:            platformdb.JSONB(fact),
		})); err != nil {
			return err
		}
	}
	if expected != 0 {
		return changed(b.tx.WithContext(ctx).Table("subject.subject_head").
			Where("id = ? AND owner_scope_id = ? AND physical_scope_id = ? AND revision = ? AND deleted_at IS NULL",
				h.ID, h.OwnerScopeID, h.PhysicalScopeID, expected).
			Updates(map[string]any{
				"revision":           h.Revision,
				"current_version_id": h.VersionID,
				"updated_at":         h.UpdatedAt,
			}))
	}
	return nil
}

func (b *bound) Delete(ctx context.Context, h domain.Head, expected int64) error {
	return changed(b.tx.WithContext(ctx).Table("subject.subject_head").
		Where("id = ? AND owner_scope_id = ? AND physical_scope_id = ? AND revision = ? AND deleted_at IS NULL",
			h.ID, b.scope.ScopeID, b.scope.PhysicalScopeID, expected).
		Updates(map[string]any{
			"revision":   h.Revision,
			"updated_at": h.UpdatedAt,
			"deleted_at": h.DeletedAt,
		}))
}

func (b *bound) SetFavorite(ctx context.Context, id uuid.UUID, value bool) error {
	return changed(b.tx.WithContext(ctx).
		Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "actor_id"}, {Name: "subject_id"}},
			DoUpdates: clause.Assignments(map[string]any{
				"favorite":   gorm.Expr("excluded.favorite"),
				"updated_at": gorm.Expr("clock_timestamp()"),
			}),
		}).
		Create(&subjectFavoriteRow{
			ActorID:         b.actor.ID,
			SubjectID:       id,
			OwnerScopeID:    b.scope.ScopeID,
			PhysicalScopeID: b.scope.PhysicalScopeID,
			Favorite:        value,
		}))
}

type bindingEntry struct {
	binding  domain.Binding
	role     string
	position int
}

func bindings(c domain.Content) []bindingEntry {
	entries := []bindingEntry{{binding: c.Primary, role: "primary", position: 0}}
	for i, ref := range c.References {
		entries = append(entries, bindingEntry{binding: ref, role: "reference", position: i})
	}
	if c.Voice != nil {
		entries = append(entries, bindingEntry{binding: c.Voice.Binding, role: "voice", position: 0})
	}
	return entries
}

var _ application.CommandStore = (*Store)(nil)
