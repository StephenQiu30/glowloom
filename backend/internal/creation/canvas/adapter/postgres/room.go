package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
)

// ClaimRoom elects one owner using the database clock. A loser reads the
// locked row in the same transaction, even when the winner just committed.
func (s *Store) ClaimRoom(ctx context.Context, project uuid.UUID, candidate application.RoomOwner, ttl time.Duration) (application.RoomOwner, error) {
	var owner application.RoomOwner
	if project == uuid.Nil || candidate.Token == uuid.Nil || candidate.Replica == "" || ttl.Milliseconds() < 1 {
		return owner, application.ErrRoomLost
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		expiresAt := gorm.Expr("clock_timestamp() + ? * interval '1 millisecond'", ttl.Milliseconds())
		result := tx.Table("canvas.room_lease").Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "project_id"}},
			DoUpdates: clause.Assignments(map[string]any{
				"replica":    gorm.Expr("EXCLUDED.replica"),
				"token":      gorm.Expr("EXCLUDED.token"),
				"expires_at": expiresAt,
			}),
			Where: clause.Where{Exprs: []clause.Expression{clause.Expr{SQL: "canvas.room_lease.expires_at <= clock_timestamp()"}}},
		}).Create(map[string]any{
			"project_id": project,
			"replica":    candidate.Replica,
			"token":      candidate.Token,
			"expires_at": expiresAt,
		})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 1 {
			owner = candidate
			return nil
		}
		read := tx.Table("canvas.room_lease").
			Select("replica, token").
			Where("project_id = ?", project).
			Scan(&owner)
		if read.Error != nil {
			return read.Error
		}
		if read.RowsAffected != 1 {
			return application.ErrRoomLost
		}
		return nil
	})
	return owner, err
}

// RenewRoom cannot revive an expired token, even if no successor has joined.
func (s *Store) RenewRoom(ctx context.Context, project, token uuid.UUID, ttl time.Duration) error {
	result := s.db.WithContext(ctx).Table("canvas.room_lease").
		Where("project_id = ? AND token = ? AND expires_at > clock_timestamp()", project, token).
		Update("expires_at", gorm.Expr("clock_timestamp() + ? * interval '1 millisecond'", ttl.Milliseconds()))
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return application.ErrRoomLost
	}
	return nil
}

// ReleaseRoom is idempotent and cannot remove the next generation.
func (s *Store) ReleaseRoom(ctx context.Context, project, token uuid.UUID) error {
	return s.db.WithContext(ctx).Table("canvas.room_lease").
		Where("project_id = ? AND token = ?", project, token).
		Delete(nil).Error
}

// Pin the lease through the authorized transaction. A takeover must wait for
// this transaction and a paused former owner cannot commit after a takeover.
func checkRoomFence(tx *gorm.DB, project uuid.UUID) error {
	expected, token, ok := application.ReadRoomFence(tx.Statement.Context)
	if !ok {
		return nil
	}
	if expected != project || token == uuid.Nil {
		return application.ErrRoomLost
	}
	var found int
	result := tx.Table("canvas.room_lease").
		Select("1").
		Where("project_id = ? AND token = ? AND expires_at > clock_timestamp()", project, token).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&found)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return application.ErrRoomLost
	}
	return nil
}

// CheckRoomAccess fails startup instead of accepting traffic on a replica
// without its routing schema. This probe doesn't allocate a room.
func (s *Store) CheckRoomAccess(ctx context.Context) error {
	var ready bool
	err := s.db.WithContext(ctx).
		Table("unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS privileges(privilege)").
		Select("bool_and(has_table_privilege(current_user, 'canvas.room_lease', privilege))").
		Scan(&ready).Error
	if err != nil {
		return err
	}
	if !ready {
		return application.ErrRoomLost
	}
	return nil
}
