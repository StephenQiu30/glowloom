package postgres

import (
	"context"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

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
		result := tx.Exec(`INSERT INTO canvas.room_lease(project_id,replica,token,expires_at)
VALUES(?,?,?,clock_timestamp() + ? * interval '1 millisecond')
ON CONFLICT(project_id) DO UPDATE SET replica=EXCLUDED.replica,token=EXCLUDED.token,
 expires_at=clock_timestamp() + ? * interval '1 millisecond'
WHERE canvas.room_lease.expires_at <= clock_timestamp()`, project, candidate.Replica, candidate.Token, ttl.Milliseconds(), ttl.Milliseconds())
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 1 {
			owner = candidate
			return nil
		}
		read := tx.Raw("SELECT replica,token FROM canvas.room_lease WHERE project_id=?", project).Scan(&owner)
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
	result := s.db.WithContext(ctx).Exec(`UPDATE canvas.room_lease SET expires_at=clock_timestamp() + ? * interval '1 millisecond'
WHERE project_id=? AND token=? AND expires_at>clock_timestamp()`, ttl.Milliseconds(), project, token)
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
	return s.db.WithContext(ctx).Exec("DELETE FROM canvas.room_lease WHERE project_id=? AND token=?", project, token).Error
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
	result := tx.Raw(`SELECT 1 FROM canvas.room_lease
WHERE project_id=? AND token=? AND expires_at>clock_timestamp() FOR SHARE`, project, token).Scan(&found)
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
	err := s.db.WithContext(ctx).Raw(`SELECT bool_and(has_table_privilege(current_user, 'canvas.room_lease', privilege))
FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS privileges(privilege)`).Scan(&ready).Error
	if err != nil {
		return err
	}
	if !ready {
		return application.ErrRoomLost
	}
	return nil
}
