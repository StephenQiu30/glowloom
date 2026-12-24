package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type directorRecoveryRow struct {
	ActorID         uuid.UUID        `gorm:"column:actor_id"`
	DocumentID      uuid.UUID        `gorm:"column:document_id"`
	NodeID          uuid.UUID        `gorm:"column:node_id"`
	Revision        int64            `gorm:"column:revision"`
	Epoch           uuid.UUID        `gorm:"column:epoch"`
	BaseFingerprint string           `gorm:"column:base_fingerprint"`
	Director        platformdb.JSONB `gorm:"column:director"`
	UpdatedAt       time.Time        `gorm:"column:updated_at;<-:false"`
}

func (directorRecoveryRow) TableName() string { return "canvas.director_recovery" }

// lockDirectorRecovery uses PostgreSQL-only pg_advisory_xact_lock that cannot be expressed with GORM query builders.
func lockDirectorRecovery(tx *gorm.DB, actorID uuid.UUID) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?, 1730))`, actorID.String()).Error
}

func (s *Store) authorizeDirectorRecovery(tx *gorm.DB, a identity.Principal, c, n uuid.UUID, write bool) error {
	project, err := documentProject(tx, c)
	if err != nil {
		return err
	}
	if err = s.authorize(tx, a, project, write); err != nil {
		return err
	}
	var found int
	result := tx.Table("canvas.node").
		Select("1").
		Where("document_id = ? AND id = ? AND node_type = ? AND NOT is_delete", c, n, "director").
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&found)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return application.ErrNotFound
	}
	return nil
}

// ReadDirectorRecovery does not reveal another account's private retained edit.
func (s *Store) ReadDirectorRecovery(ctx context.Context, a identity.Principal, c, n uuid.UUID) (application.DirectorRecoveryResult, error) {
	var result application.DirectorRecoveryResult
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorizeDirectorRecovery(tx, a, c, n, false); err != nil {
			return err
		}
		var row struct {
			Revision        int64
			Epoch           uuid.UUID
			BaseFingerprint string
			Director        []byte
			UpdatedAt       time.Time
		}
		read := tx.Table("canvas.director_recovery").
			Select("revision, epoch, base_fingerprint, director, updated_at").
			Where("actor_id = ? AND document_id = ? AND node_id = ? AND updated_at > clock_timestamp() - interval '30 days'", a.ID, c, n).
			Scan(&row)
		if read.Error != nil {
			return read.Error
		}
		if read.RowsAffected == 0 {
			return nil
		}
		var config domain.DirectorConfig
		if err := json.Unmarshal(row.Director, &config); err != nil {
			return err
		}
		if err := config.Validate(); err != nil {
			return err
		}
		result.Draft = &application.DirectorRecovery{Revision: row.Revision, Epoch: row.Epoch, BaseFingerprint: row.BaseFingerprint, Director: config, UpdatedAt: row.UpdatedAt}
		return nil
	})
	return result, err
}

// SaveDirectorRecovery retains at most fifty private scenes per actor with CAS.
func (s *Store) SaveDirectorRecovery(ctx context.Context, a identity.Principal, c, n uuid.UUID, input application.SaveDirectorRecoveryInput) (application.DirectorRecovery, error) {
	result := application.DirectorRecovery{}
	raw, err := json.Marshal(input.Director)
	if err != nil {
		return result, err
	}
	if len(raw) > 512<<10 {
		return result, domain.ErrInvalidCommand
	}
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorizeDirectorRecovery(tx, a, c, n, true); err != nil {
			return err
		}
		if err := lockDirectorRecovery(tx, a.ID); err != nil {
			return err
		}
		if err := tx.Table("canvas.director_recovery").
			Where("actor_id = ? AND updated_at <= clock_timestamp() - interval '30 days'", a.ID).
			Delete(nil).Error; err != nil {
			return err
		}
		var current int64
		if err := tx.Table("canvas.director_recovery").
			Select("revision").
			Where("actor_id = ? AND document_id = ? AND node_id = ?", a.ID, c, n).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&current).Error; err != nil {
			return err
		}
		if current != input.ExpectedRevision {
			return &application.RevisionConflict{CurrentRevision: current}
		}
		if current == 0 {
			var count int64
			if err := tx.Table("canvas.director_recovery").Where("actor_id = ?", a.ID).Count(&count).Error; err != nil {
				return err
			}
			if count >= 50 {
				return domain.ErrInvalidCommand
			}
		}
		var nextRev int64
		if err := tx.Table("(SELECT 1) AS _").Select("nextval('canvas.director_recovery_revision')").Scan(&nextRev).Error; err != nil {
			return err
		}
		result = application.DirectorRecovery{Revision: 0, Epoch: input.Epoch, BaseFingerprint: input.BaseFingerprint, Director: input.Director}
		row := directorRecoveryRow{
			ActorID:         a.ID,
			DocumentID:      c,
			NodeID:          n,
			Revision:        nextRev,
			Epoch:           input.Epoch,
			BaseFingerprint: input.BaseFingerprint,
			Director:        platformdb.JSONB(raw),
		}
		err := tx.Clauses(
			clause.OnConflict{
				Columns: []clause.Column{{Name: "actor_id"}, {Name: "document_id"}, {Name: "node_id"}},
				DoUpdates: clause.Assignments(map[string]any{
					"revision":         gorm.Expr("excluded.revision"),
					"epoch":            gorm.Expr("excluded.epoch"),
					"base_fingerprint": gorm.Expr("excluded.base_fingerprint"),
					"director":         gorm.Expr("excluded.director"),
					"updated_at":       gorm.Expr("clock_timestamp()"),
				}),
			},
			clause.Returning{Columns: []clause.Column{{Name: "revision"}, {Name: "updated_at"}}},
		).Create(&row).Error
		result.Revision = row.Revision
		result.UpdatedAt = row.UpdatedAt
		return err
	})
	return result, err
}

// DeleteDirectorRecovery preserves a draft replaced concurrently in another tab.
func (s *Store) DeleteDirectorRecovery(ctx context.Context, a identity.Principal, c, n uuid.UUID, revision int64) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorizeDirectorRecovery(tx, a, c, n, true); err != nil {
			return err
		}
		result := tx.Table("canvas.director_recovery").
			Where("actor_id = ? AND document_id = ? AND node_id = ? AND revision = ?", a.ID, c, n, revision).
			Delete(nil)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return &application.RevisionConflict{}
		}
		return nil
	})
}
