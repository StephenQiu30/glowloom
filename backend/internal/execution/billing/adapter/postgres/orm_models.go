package postgres

import (
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// readRuntimeOwner invokes the PostgreSQL stored function infra.runtime_owner().
func readRuntimeOwner(tx *gorm.DB) (string, error) {
	var owner string
	err := tx.Raw(`SELECT infra.runtime_owner()`).Scan(&owner).Error
	return owner, err
}

// advisoryLockExtended acquires a PostgreSQL transaction-scoped advisory lock using hashtextextended.
func advisoryLockExtended(tx *gorm.DB, key string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?,0))`, key).Error
}

// ensureWalletAccount invokes the PostgreSQL stored function billing.ensure_wallet_account.
func ensureWalletAccount(tx *gorm.DB, scopeID uuid.UUID) (uuid.UUID, error) {
	var walletScope uuid.UUID
	err := tx.Raw(`SELECT billing.ensure_wallet_account(?::uuid)`, scopeID).Row().Scan(&walletScope)
	return walletScope, err
}

// insertCreditGrantLot invokes the PostgreSQL stored function billing.insert_credit_grant_lot.
func insertCreditGrantLot(tx *gorm.DB, lotID, commandID uuid.UUID, at time.Time) (uuid.UUID, error) {
	var insertedLot uuid.UUID
	err := tx.Raw(`SELECT billing.insert_credit_grant_lot(?::uuid,?::uuid,?)`, lotID, commandID, at).Row().Scan(&insertedLot)
	return insertedLot, err
}

// insertCreditReturnLot invokes the PostgreSQL stored function billing.insert_credit_return_lot.
func insertCreditReturnLot(tx *gorm.DB, lotID, scopeID, holdID uuid.UUID, amount int64, deadline time.Time, root uuid.UUID, modelKey *string, at time.Time) (*uuid.UUID, error) {
	var returned *uuid.UUID
	err := tx.Raw(`SELECT billing.insert_credit_return_lot(?,?,?,?,?,?,?,?)`, lotID, scopeID, holdID, amount, deadline, root, modelKey, at).Row().Scan(&returned)
	return returned, err
}

// insertWalletReturnLot invokes the PostgreSQL stored function billing.insert_wallet_return_lot.
func insertWalletReturnLot(tx *gorm.DB, lotID, scopeID, reservationID uuid.UUID, amount int64, deadline time.Time, root uuid.UUID, at time.Time) (*uuid.UUID, error) {
	var restored *uuid.UUID
	err := tx.Raw(`SELECT billing.insert_wallet_return_lot(?,?,?,?,?,?,?)`, lotID, scopeID, reservationID, amount, deadline, root, at).Row().Scan(&restored)
	return restored, err
}

func insertOutboxEvent(tx *gorm.DB, id uuid.UUID, topic, partitionKey string, payload []byte) *gorm.DB {
	return tx.Create(&outboxRecord{
		ID:           id,
		Topic:        topic,
		PartitionKey: partitionKey,
		Payload:      platformdb.JSONB(payload),
	})
}

type outboxRecord struct {
	ID           uuid.UUID        `gorm:"column:id;primaryKey"`
	Topic        string           `gorm:"column:topic"`
	PartitionKey string           `gorm:"column:partition_key"`
	Payload      platformdb.JSONB `gorm:"column:payload;type:jsonb"`
}

func (outboxRecord) TableName() string { return "infra.outbox" }

type budgetRecord struct {
	ID             uuid.UUID  `gorm:"column:id;primaryKey"`
	ProjectID      uuid.UUID  `gorm:"column:project_id"`
	LimitMicros    int64      `gorm:"column:limit_micros"`
	ReservedMicros int64      `gorm:"column:reserved_micros"`
	SettledMicros  int64      `gorm:"column:settled_micros"`
	IsOverrun      bool       `gorm:"column:is_overrun"`
	Revision       int64      `gorm:"column:revision"`
	UpdateBy       *uuid.UUID `gorm:"column:update_by"`
}

func (budgetRecord) TableName() string { return "billing.budget" }

type ledgerEntryRecord struct {
	ID           uuid.UUID  `gorm:"column:id;primaryKey"`
	ProjectID    uuid.UUID  `gorm:"column:project_id"`
	EntryType    string     `gorm:"column:entry_type"`
	AmountMicros int64      `gorm:"column:amount_micros"`
	OperationID  *uuid.UUID `gorm:"column:operation_id"`
	EpisodeID    *uuid.UUID `gorm:"column:episode_id"`
	ShotID       *uuid.UUID `gorm:"column:shot_id"`
	ModelKey     *string    `gorm:"column:model_key"`
	Region       *string    `gorm:"column:region"`
	Note         string     `gorm:"column:note"`
	CreateTime   time.Time  `gorm:"column:create_time;autoCreateTime:false"`
	CreateBy     *uuid.UUID `gorm:"column:create_by"`
}

func (ledgerEntryRecord) TableName() string { return "billing.ledger_entry" }

type reservationRecord struct {
	ID           uuid.UUID  `gorm:"column:id;primaryKey"`
	ProjectID    uuid.UUID  `gorm:"column:project_id"`
	OperationID  uuid.UUID  `gorm:"column:operation_id"`
	AmountMicros int64      `gorm:"column:amount_micros"`
	Status       string     `gorm:"column:status"`
	CreateTime   time.Time  `gorm:"column:create_time;autoCreateTime:false"`
	ClosedAt     *time.Time `gorm:"column:closed_at"`
	CapAtQuote   bool       `gorm:"column:cap_at_quote"`
	WholeCredits bool       `gorm:"column:whole_credits"`
}

func (reservationRecord) TableName() string { return "billing.reservation" }

type walletAccountRecord struct {
	ScopeID uuid.UUID `gorm:"column:scope_id;primaryKey"`
	Version int64     `gorm:"column:version"`
}

func (walletAccountRecord) TableName() string { return "billing.wallet_account" }

type walletHoldRecord struct {
	ReservationID uuid.UUID `gorm:"column:reservation_id;primaryKey"`
	ScopeID       uuid.UUID `gorm:"column:scope_id"`
}

func (walletHoldRecord) TableName() string { return "billing.wallet_hold" }

type walletAllocationRecord struct {
	ReservationID uuid.UUID `gorm:"column:reservation_id"`
	ScopeID       uuid.UUID `gorm:"column:scope_id"`
	LotID         uuid.UUID `gorm:"column:lot_id"`
	Ordinal       int       `gorm:"column:ordinal"`
	AmountMicros  int64     `gorm:"column:amount_micros"`
}

func (walletAllocationRecord) TableName() string { return "billing.wallet_allocation" }

type walletEntryRecord struct {
	ID            *uuid.UUID `gorm:"column:id"`
	ScopeID       uuid.UUID  `gorm:"column:scope_id"`
	LotID         uuid.UUID  `gorm:"column:lot_id"`
	ReservationID *uuid.UUID `gorm:"column:reservation_id"`
	CommandID     *uuid.UUID `gorm:"column:command_id"`
	HoldID        *uuid.UUID `gorm:"column:hold_id"`
	Kind          string     `gorm:"column:kind"`
	AmountMicros  int64      `gorm:"column:amount_micros"`
	CreatedAt     time.Time  `gorm:"column:created_at;autoCreateTime:false"`
}

func (walletEntryRecord) TableName() string { return "billing.wallet_entry" }

type walletExpiryGraceRecord struct {
	RootLotID uuid.UUID `gorm:"column:root_lot_id;primaryKey"`
	ExpiresAt time.Time `gorm:"column:expires_at"`
}

func (walletExpiryGraceRecord) TableName() string { return "billing.wallet_expiry_grace" }

type creditCommandRecord struct {
	ID                 uuid.UUID        `gorm:"column:id;primaryKey"`
	ScopeID            uuid.UUID        `gorm:"column:scope_id"`
	CallerID           string           `gorm:"column:caller_id"`
	IdempotencyKeyHash string           `gorm:"column:idempotency_key_hash"`
	RequestHash        string           `gorm:"column:request_hash"`
	Action             string           `gorm:"column:action"`
	SourceID           uuid.UUID        `gorm:"column:source_id"`
	ReferenceID        *uuid.UUID       `gorm:"column:reference_id"`
	AmountMicros       int64            `gorm:"column:amount_micros"`
	ExpiresAt          *time.Time       `gorm:"column:expires_at"`
	ModelKey           *string          `gorm:"column:model_key"`
	Reason             string           `gorm:"column:reason"`
	Status             string           `gorm:"column:status"`
	Result             platformdb.JSONB `gorm:"column:result;type:jsonb"`
	CreatedAt          time.Time        `gorm:"column:created_at;autoCreateTime:false"`
	UpdatedAt          time.Time        `gorm:"column:updated_at;autoUpdateTime:false"`
}

func (creditCommandRecord) TableName() string { return "billing.credit_command" }

type creditHoldRecord struct {
	ID           uuid.UUID  `gorm:"column:id;primaryKey"`
	ScopeID      uuid.UUID  `gorm:"column:scope_id"`
	SourceID     uuid.UUID  `gorm:"column:source_id"`
	CommandID    uuid.UUID  `gorm:"column:command_id"`
	AmountMicros int64      `gorm:"column:amount_micros"`
	Status       string     `gorm:"column:status"`
	CreatedAt    time.Time  `gorm:"column:created_at;autoCreateTime:false"`
	ClosedAt     *time.Time `gorm:"column:closed_at"`
}

func (creditHoldRecord) TableName() string { return "billing.credit_hold" }

type creditHoldAllocationRecord struct {
	HoldID       uuid.UUID `gorm:"column:hold_id"`
	ScopeID      uuid.UUID `gorm:"column:scope_id"`
	LotID        uuid.UUID `gorm:"column:lot_id"`
	Ordinal      int       `gorm:"column:ordinal"`
	AmountMicros int64     `gorm:"column:amount_micros"`
}

func (creditHoldAllocationRecord) TableName() string { return "billing.credit_hold_allocation" }

type creditSagaRecord struct {
	HoldID       uuid.UUID  `gorm:"column:hold_id;primaryKey"`
	ScopeID      uuid.UUID  `gorm:"column:scope_id"`
	Outcome      string     `gorm:"column:outcome"`
	AmountMicros int64      `gorm:"column:amount_micros"`
	Status       string     `gorm:"column:status"`
	CommandID    *uuid.UUID `gorm:"column:command_id"`
	CreatedAt    time.Time  `gorm:"column:created_at;autoCreateTime:false"`
	UpdatedAt    time.Time  `gorm:"column:updated_at;autoUpdateTime:false"`
}

func (creditSagaRecord) TableName() string { return "billing.credit_saga" }

type creditSagaEventRecord struct {
	EventID     uuid.UUID  `gorm:"column:event_id;primaryKey"`
	EventType   string     `gorm:"column:event_type"`
	ScopeID     uuid.UUID  `gorm:"column:scope_id"`
	HoldID      uuid.UUID  `gorm:"column:hold_id"`
	CommandID   *uuid.UUID `gorm:"column:command_id"`
	RequestHash string     `gorm:"column:request_hash"`
	CreatedAt   time.Time  `gorm:"column:created_at;autoCreateTime:false"`
}

func (creditSagaEventRecord) TableName() string { return "billing.credit_saga_event" }
