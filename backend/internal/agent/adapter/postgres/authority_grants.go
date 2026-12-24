package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

type executionGrantRow struct {
	GrantID               uuid.UUID `gorm:"column:grant_id"`
	RootRunID             uuid.UUID `gorm:"column:root_run_id"`
	SubmissionID          uuid.UUID `gorm:"column:submission_id"`
	OwnerEpoch            int64     `gorm:"column:owner_epoch"`
	AuthorizationRevision int64     `gorm:"column:authorization_revision"`
	ExpiresAt             time.Time `gorm:"column:expires_at"`
	Audience              string    `gorm:"column:audience"`
}

func (executionGrantRow) TableName() string {
	return "agent_business.execution_grant"
}

func (s *Store) grantAudience() string {
	if s.canvasGrants {
		return "canvas"
	}
	return "agent-business"
}

func grantExpiry(now, lease time.Time) (time.Time, error) {
	if !lease.After(now) {
		return time.Time{}, domain.ErrGrant
	}
	expiry := now.Add(30 * time.Second)
	if lease.Before(expiry) {
		expiry = lease
	}
	return expiry, nil
}

func spendableMicros(a domain.Authority) int64 {
	if a.CostProjectionUnavailable {
		return 0
	}
	if a.UsesWallet() {
		// The wallet already excludes held and settled credits.
		return max(int64(0), a.WalletAvailableMicros)
	}
	return max(int64(0), a.BudgetMicros-a.ReservedMicros)
}

func (s *Store) issue(tx *gorm.DB, a domain.Authority, segment uuid.UUID, epoch int64, expiry time.Time) (domain.Grant, error) {
	g := domain.Grant{
		AvailableMicros:       spendableMicros(a),
		RootRunID:             a.RootRunID,
		SubmissionID:          segment,
		OwnerEpoch:            epoch,
		AuthorizationRevision: a.AuthorizationRevision,
		Scope:                 a.Scope,
	}
	if s.canvasGrants {
		// The run row is locked by the caller. Reuse a live opaque ID within its
		// original lifetime and leave historical IDs expired for receipt FKs.
		var live struct {
			GrantID   uuid.UUID
			ExpiresAt time.Time
		}
		q := tx.Table("agent_business.execution_grant").
			Select("grant_id, expires_at").
			Where("root_run_id = ? AND submission_id = ? AND owner_epoch = ? AND authorization_revision = ? AND audience = 'canvas' AND expires_at > clock_timestamp() AND expires_at <= ?",
				a.RootRunID, segment, epoch, a.AuthorizationRevision, expiry).
			Order("expires_at DESC").
			Limit(1).
			Scan(&live)
		if q.Error != nil {
			return domain.Grant{}, q.Error
		}
		if q.RowsAffected == 1 {
			g.GrantID, g.ExpiresAt = live.GrantID, live.ExpiresAt
			return g, nil
		}
		g.GrantID, g.ExpiresAt = uuid.New(), expiry
		err := tx.Create(&executionGrantRow{
			GrantID:               g.GrantID,
			RootRunID:             a.RootRunID,
			SubmissionID:          segment,
			OwnerEpoch:            epoch,
			AuthorizationRevision: a.AuthorizationRevision,
			ExpiresAt:             expiry,
			Audience:              "canvas",
		}).Error
		return g, err
	}
	record := executionGrantRow{
		GrantID:               uuid.New(),
		RootRunID:             a.RootRunID,
		SubmissionID:          segment,
		OwnerEpoch:            epoch,
		AuthorizationRevision: a.AuthorizationRevision,
		ExpiresAt:             expiry,
		Audience:              "agent-business",
	}
	q := tx.Clauses(
		clause.OnConflict{
			Columns: []clause.Column{
				{Name: "root_run_id"},
				{Name: "submission_id"},
				{Name: "owner_epoch"},
				{Name: "authorization_revision"},
			},
			TargetWhere: clause.Where{
				Exprs: []clause.Expression{
					clause.Eq{Column: "audience", Value: "agent-business"},
				},
			},
			DoUpdates: clause.AssignmentColumns([]string{"expires_at"}),
		},
		clause.Returning{Columns: []clause.Column{{Name: "grant_id"}, {Name: "expires_at"}}},
	).Create(&record)
	g.GrantID, g.ExpiresAt = record.GrantID, record.ExpiresAt
	return g, q.Error
}

// RegisterGrant issues a capability for the current runtime owner and authorization revision.
func (s *Store) RegisterGrant(ctx context.Context, in domain.GrantRequest) (domain.Grant, error) {
	if in.RootRunID == uuid.Nil || in.SubmissionID == uuid.Nil || in.OwnerEpoch < 1 || in.OwnerEpoch > 9007199254740991 {
		return domain.Grant{}, domain.ErrInvalid
	}
	expiry, err := grantExpiry(s.now(), in.LeaseUntil)
	if err != nil {
		return domain.Grant{}, err
	}
	var g domain.Grant
	blocked := false
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, in.RootRunID)
		if err != nil {
			return err
		}
		if err = s.worker(tx, a); err != nil {
			return err
		}
		if a.Terminal {
			return domain.ErrTerminal
		}
		if s.canvasGrants && a.Scope.CanvasID == nil {
			return domain.ErrGrant
		}
		if in.OwnerEpoch < a.OwnerEpoch || in.AuthorizationRevision != a.AuthorizationRevision {
			return domain.ErrGrant
		}
		if in.OwnerEpoch > a.OwnerEpoch {
			if err = tx.Table("agent_business.run_authorization").
				Where("root_run_id = ?", a.RootRunID).
				Update("owner_epoch", in.OwnerEpoch).Error; err != nil {
				return err
			}
			a.OwnerEpoch = in.OwnerEpoch
		}
		if a.Barrier {
			blocked = true
			return nil
		}
		if in.SubmissionID != a.SubmissionID {
			return domain.ErrGrant
		}
		g, err = s.issue(tx, a, in.SubmissionID, in.OwnerEpoch, expiry)
		return err
	})
	if err == nil && blocked {
		err = domain.ErrBlocked
	}
	return g, err
}

func (s *Store) validate(tx *gorm.DB, a domain.Authority, in domain.Grant) (domain.Grant, error) {
	if a.Terminal {
		return domain.Grant{}, domain.ErrTerminal
	}
	if a.Barrier {
		return domain.Grant{}, domain.ErrBlocked
	}
	if in.GrantID == uuid.Nil || in.RootRunID != a.RootRunID || in.SubmissionID != a.SubmissionID || in.OwnerEpoch != a.OwnerEpoch || in.AuthorizationRevision != a.AuthorizationRevision {
		return domain.Grant{}, domain.ErrGrant
	}
	var row struct{ ExpiresAt time.Time }
	q := tx.Table("agent_business.execution_grant").
		Select("expires_at").
		Where("grant_id = ? AND root_run_id = ? AND submission_id = ? AND owner_epoch = ? AND authorization_revision = ? AND audience = ?",
			in.GrantID, in.RootRunID, in.SubmissionID, in.OwnerEpoch, in.AuthorizationRevision, s.grantAudience()).
		Scan(&row)
	if q.Error != nil {
		return domain.Grant{}, q.Error
	}
	if q.RowsAffected != 1 || !row.ExpiresAt.After(s.now()) {
		return domain.Grant{}, domain.ErrGrant
	}
	if err := s.worker(tx, a); err != nil {
		return domain.Grant{}, err
	}
	if err := validatePins(tx, a.Scope, a.SkillPins, false); err != nil {
		return domain.Grant{}, err
	}
	if err := s.validateCreativeBrief(tx, a.Admission); err != nil {
		return domain.Grant{}, err
	}
	in.AvailableMicros = spendableMicros(a)
	in.ExpiresAt = row.ExpiresAt
	in.Scope = a.Scope
	return in, nil
}

// ValidateGrantInTransaction holds the same execution authority through a caller's business admission.
func (s *Store) ValidateGrantInTransaction(tx *gorm.DB, in domain.Grant) (domain.Grant, error) {
	a, err := s.load(tx, in.RootRunID)
	if err != nil {
		return domain.Grant{}, err
	}
	return s.validate(tx, a, in)
}

// ValidateReferenceGrant reads the authorized selection at the same revision
// as the grant. Caller-supplied tool arguments never choose a different clip.
func (s *Store) ValidateReferenceGrant(ctx context.Context, in domain.Grant) (domain.Grant, *app.VideoSegment, error) {
	var g domain.Grant
	var segment *app.VideoSegment
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, in.RootRunID)
		if err != nil {
			return err
		}
		g, err = s.validate(tx, a, in)
		if err != nil {
			return err
		}
		segment, err = app.SelectedVideoSegment(a.ModelSelection)
		return err
	})
	return g, segment, err
}

// ValidateGrant checks the capability against current durable business authority.
func (s *Store) ValidateGrant(ctx context.Context, in domain.Grant) (domain.Grant, error) {
	var g domain.Grant
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		g, err = s.ValidateGrantInTransaction(tx, in)
		return err
	})
	return g, err
}

// ResolveCanvasGrant resolves an opaque bearer against current run authority.
func (s *Store) ResolveCanvasGrant(ctx context.Context, id uuid.UUID) (domain.Grant, error) {
	if id == uuid.Nil {
		return domain.Grant{}, domain.ErrGrant
	}
	var result domain.Grant
	store := s.ForCanvasGrants()
	err := store.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row executionGrantRow
		r := tx.Select("grant_id, root_run_id, submission_id, owner_epoch, authorization_revision").
			Where("grant_id = ? AND audience = 'canvas'", id).
			Find(&row)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrGrant
		}
		var err error
		result, err = store.ValidateGrantInTransaction(tx, domain.Grant{
			GrantID: row.GrantID, RootRunID: row.RootRunID, SubmissionID: row.SubmissionID,
			OwnerEpoch: row.OwnerEpoch, AuthorizationRevision: row.AuthorizationRevision,
		})
		if err == nil && (result.Scope.CanvasID == nil || *result.Scope.CanvasID == uuid.Nil) {
			return domain.ErrGrant
		}
		return err
	})
	return result, err
}
