package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// DraftFactories bind authority and source owners to the draft transaction.
type DraftFactories struct {
	Access       func(*gorm.DB) application.DraftAccess
	CanvasInputs func(*gorm.DB) application.CanvasInputs
	Sources      func(*gorm.DB) application.DraftSources
}

// DraftStore persists complete private intent and permanent request receipts.
type DraftStore struct {
	db        *gorm.DB
	factories DraftFactories
}

// NewDraftStore injects transaction-scoped project and input dependencies.
func NewDraftStore(db *gorm.DB, factories DraftFactories) *DraftStore {
	return &DraftStore{db: db, factories: factories}
}

func (s *DraftStore) sources(tx *gorm.DB) application.DraftSources {
	if s.factories.Sources == nil {
		return application.DraftSources{}
	}
	return s.factories.Sources(tx)
}

func (s *DraftStore) canvas(tx *gorm.DB) application.CanvasInputs {
	if s.factories.CanvasInputs == nil {
		return nil
	}
	return s.factories.CanvasInputs(tx)
}

func (s *DraftStore) authorize(ctx context.Context, tx *gorm.DB, a application.Actor, p uuid.UUID, write bool) error {
	if a.ID == uuid.Nil || p == uuid.Nil {
		return application.ErrDraftNotFound
	}
	if s.factories.Access == nil {
		return errUnavailable
	}
	return s.factories.Access(tx).AuthorizeDraft(ctx, a, p, write)
}

// ReadDraft authorizes before returning the caller-owned draft.
func (s *DraftStore) ReadDraft(ctx context.Context, a application.Actor, p, id uuid.UUID) (application.DraftSnapshot, error) {
	var out application.DraftSnapshot
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorize(ctx, tx, a, p, false); err != nil {
			return err
		}
		var err error
		out, err = readDraft(tx, a.ID, p, id)
		return err
	})
	return out, err
}

type promptDraftRow struct {
	ID        uuid.UUID        `gorm:"column:id"`
	ProjectID uuid.UUID        `gorm:"column:project_id"`
	ActorID   uuid.UUID        `gorm:"column:actor_id"`
	Revision  int64            `gorm:"column:revision"`
	Draft     platformdb.JSONB `gorm:"column:draft"`
	DraftHash string           `gorm:"column:draft_hash"`
	InputHash string           `gorm:"column:input_hash"`
	UpdatedAt time.Time        `gorm:"column:updated_at;<-:false"`
}

func (promptDraftRow) TableName() string { return "workspace.prompt_draft" }

type promptDraftReceiptRow struct {
	ActorID     uuid.UUID        `gorm:"column:actor_id"`
	RequestKey  uuid.UUID        `gorm:"column:request_key"`
	ProjectID   uuid.UUID        `gorm:"column:project_id"`
	RequestHash string           `gorm:"column:request_hash"`
	Response    platformdb.JSONB `gorm:"column:response"`
}

func (promptDraftReceiptRow) TableName() string { return "workspace.prompt_draft_receipt" }

// advisoryLockPromptDraft acquires a PostgreSQL transaction-scoped advisory lock, which GORM has no query builder for.
func advisoryLockPromptDraft(tx *gorm.DB, key string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(69360,hashtext(?))`, key).Error
}

func readDraft(tx *gorm.DB, actor, p, id uuid.UUID) (application.DraftSnapshot, error) {
	var raw struct {
		DraftID              uuid.UUID
		Revision             int64
		DraftHash, InputHash string
		Draft                platformdb.JSONB
		UpdatedAt            time.Time
	}
	r := tx.Table("workspace.prompt_draft").
		Select("id AS draft_id, revision, draft_hash, input_hash, draft, updated_at").
		Where("id = ? AND project_id = ? AND actor_id = ?", id, p, actor).
		Clauses(clause.Locking{Strength: clause.LockingStrengthShare}).
		Scan(&raw)
	if r.Error != nil {
		return application.DraftSnapshot{}, fmt.Errorf("read prompt draft: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return application.DraftSnapshot{}, application.ErrDraftNotFound
	}
	draft, err := domain.DecodeDraft(raw.Draft)
	return application.DraftSnapshot{DraftID: raw.DraftID, Revision: raw.Revision, DraftHash: raw.DraftHash, InputHash: raw.InputHash, Draft: draft, UpdatedAt: raw.UpdatedAt}, err
}

// SaveDraft replays an exact request or atomically advances the expected revision.
func (s *DraftStore) SaveDraft(ctx context.Context, a application.Actor, in application.DraftWrite) (application.DraftSnapshot, error) {
	if in.Key == uuid.Nil || in.ExpectedRevision < 0 || in.ExpectedRevision >= math.MaxInt32 || (in.ExpectedRevision > 0 && in.DraftID == uuid.Nil) {
		return application.DraftSnapshot{}, domain.ErrInvalidDraft
	}
	if err := in.Draft.Validate(); err != nil {
		return application.DraftSnapshot{}, err
	}
	body, err := json.Marshal(in)
	if err != nil {
		return application.DraftSnapshot{}, err
	}
	hash := sha256.Sum256(body)
	fingerprint := hex.EncodeToString(hash[:])
	var out application.DraftSnapshot
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorize(ctx, tx, a, in.ProjectID, true); err != nil {
			return err
		}
		if err := advisoryLockPromptDraft(tx, a.ID.String()+":"+in.Key.String()); err != nil {
			return err
		}
		var receipt struct {
			RequestHash string
			Response    platformdb.JSONB
		}
		r := tx.Table("workspace.prompt_draft_receipt").
			Select("request_hash, response").
			Where("actor_id = ? AND request_key = ?", a.ID, in.Key).
			Scan(&receipt)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected > 0 {
			if receipt.RequestHash != fingerprint {
				return application.ErrIdempotencyConflict
			}
			return json.Unmarshal(receipt.Response, &out)
		}
		if in.DraftID == uuid.Nil {
			in.DraftID = uuid.New()
		} else {
			var revision int64
			r = tx.Table("workspace.prompt_draft").
				Select("revision").
				Where("id = ? AND project_id = ? AND actor_id = ?", in.DraftID, in.ProjectID, a.ID).
				Clauses(clause.Locking{Strength: clause.LockingStrengthUpdate}).
				Scan(&revision)
			if r.Error != nil {
				return r.Error
			}
			if r.RowsAffected != 1 {
				return application.ErrDraftNotFound
			}
			if revision != in.ExpectedRevision {
				return application.ErrRevisionConflict
			}
			previous, err := readDraft(tx, a.ID, in.ProjectID, in.DraftID)
			if err != nil {
				return err
			}
			if err := in.Draft.ExtendsLabels(previous.Draft.LabelState); err != nil {
				return err
			}
		}
		if err := s.sources(tx).Validate(ctx, a, in.ProjectID, in.Draft, false); err != nil {
			return err
		}
		raw, err := json.Marshal(in.Draft)
		if err != nil {
			return err
		}
		dh, ih := in.Draft.Hashes()
		out = application.DraftSnapshot{DraftID: in.DraftID, Revision: in.ExpectedRevision + 1, DraftHash: dh, InputHash: ih, Draft: in.Draft}
		draftRow := promptDraftRow{
			ID:        in.DraftID,
			ProjectID: in.ProjectID,
			ActorID:   a.ID,
			Revision:  out.Revision,
			Draft:     platformdb.JSONB(raw),
			DraftHash: dh,
			InputHash: ih,
		}
		r = tx.Clauses(
			clause.OnConflict{
				Columns: []clause.Column{{Name: "id"}},
				DoUpdates: clause.Assignments(map[string]any{
					"revision":   gorm.Expr("excluded.revision"),
					"draft":      gorm.Expr("excluded.draft"),
					"draft_hash": gorm.Expr("excluded.draft_hash"),
					"input_hash": gorm.Expr("excluded.input_hash"),
					"updated_at": gorm.Expr("now()"),
				}),
				Where: clause.Where{Exprs: []clause.Expression{
					clause.Expr{SQL: "workspace.prompt_draft.revision = ? AND workspace.prompt_draft.actor_id = ?", Vars: []any{in.ExpectedRevision, a.ID}},
				}},
			},
			clause.Returning{Columns: []clause.Column{{Name: "updated_at"}}},
		).Create(&draftRow)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return application.ErrRevisionConflict
		}
		out.UpdatedAt = draftRow.UpdatedAt
		saved, err := json.Marshal(out)
		if err != nil {
			return err
		}
		return tx.Create(&promptDraftReceiptRow{
			ActorID:     a.ID,
			RequestKey:  in.Key,
			ProjectID:   in.ProjectID,
			RequestHash: fingerprint,
			Response:    platformdb.JSONB(saved),
		}).Error
	})
	return out, err
}

// ListDrafts discovers only caller-owned drafts with bounded keyset pagination.
func (s *DraftStore) ListDrafts(ctx context.Context, a application.Actor, p uuid.UUID, cursor string) (application.DraftPage, error) {
	out := application.DraftPage{Items: []application.DraftSnapshot{}}
	after := uuid.Nil
	if cursor != "" {
		var err error
		after, err = uuid.Parse(cursor)
		if err != nil {
			return out, domain.ErrInvalidDraft
		}
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorize(ctx, tx, a, p, false); err != nil {
			return err
		}
		var ids []uuid.UUID
		if err := tx.Table("workspace.prompt_draft").
			Select("id").
			Where("project_id = ? AND actor_id = ? AND id > ?", p, a.ID, after).
			Order("id").
			Limit(21).
			Scan(&ids).Error; err != nil {
			return err
		}
		if len(ids) > 20 {
			out.NextCursor = ids[19].String()
			ids = ids[:20]
		}
		for _, id := range ids {
			draft, err := readDraft(tx, a.ID, p, id)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, draft)
		}
		return nil
	})
	return out, err
}

// ValidateFragment authorizes a clipboard fragment without creating a draft or trusting its URLs/readiness.
func (s *DraftStore) ValidateFragment(ctx context.Context, a application.Actor, p uuid.UUID, d domain.Draft) error {
	if err := d.Validate(); err != nil {
		return err
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorize(ctx, tx, a, p, true); err != nil {
			return err
		}
		return s.sources(tx).Validate(ctx, a, p, d, false)
	})
}
