package postgres

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type principalLockRecord struct {
	ID uuid.UUID
}

// acquireMediatoolAdvisoryLock serializes per-principal commands using a PostgreSQL
// transaction-scoped advisory lock, which GORM query builders cannot express.
func acquireMediatoolAdvisoryLock(tx *gorm.DB, key string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?::text,0))`, key).Error
}

func lockMediatoolPrincipal(tx *gorm.DB, actorID uuid.UUID) error {
	// Authorization already retains identity SHARE and project locks. Upgrading
	// the identity row here deadlocks with another authorized project reader.
	// Serialize this module's receipts independently; each command remains
	// scoped to one project and rechecks its original sources in that scope.
	if err := acquireMediatoolAdvisoryLock(tx, "mediatool:principal:"+actorID.String()); err != nil {
		return err
	}
	var row principalLockRecord
	return tx.Table(`identity."user"`).Select("id").Clauses(clause.Locking{Strength: "SHARE"}).Where("id = ?", actorID).Take(&row).Error
}

type exportCommandRecord struct {
	ActorID      uuid.UUID `gorm:"primaryKey"`
	RequestID    uuid.UUID `gorm:"primaryKey"`
	JobID        uuid.UUID
	RequestHash  string
	Response     jsonDocument
	EventID      *uuid.UUID
	EventAction  *string
	EventAttempt *int
	CreatedAt    time.Time
}

func (exportCommandRecord) TableName() string { return "mediatool.export_command" }

type depthCommandRecord struct {
	ActorID      uuid.UUID `gorm:"primaryKey"`
	RequestID    uuid.UUID `gorm:"primaryKey"`
	JobID        uuid.UUID
	RequestHash  string
	Response     jsonDocument
	EventID      *uuid.UUID
	EventAction  *string
	EventAttempt *int
	CreatedAt    time.Time
}

func (depthCommandRecord) TableName() string { return "mediatool.depth_command" }

type mediatoolOutboxRecord struct {
	ID           uuid.UUID `gorm:"primaryKey"`
	Topic        string
	PartitionKey string
	Payload      jsonDocument
}

func (mediatoolOutboxRecord) TableName() string { return "infra.outbox" }
