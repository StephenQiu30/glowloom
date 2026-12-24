package postgres

import "gorm.io/gorm"

// advisoryLockByHash acquires a transaction-scoped advisory lock using PostgreSQL's
// pg_advisory_xact_lock + hashtextextended, which GORM query builders cannot express.
func advisoryLockByHash(tx *gorm.DB, key string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?,0))`, key).Error
}

// advisoryLockPair acquires a two-key transaction-scoped advisory lock using PostgreSQL's
// pg_advisory_xact_lock + hashtext, which GORM query builders cannot express.
func advisoryLockPair(tx *gorm.DB, classID int32, key string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(?,hashtext(?))`, classID, key).Error
}

// advisoryLockTwoKeys acquires a two-int32 transaction-scoped advisory lock using PostgreSQL's
// pg_advisory_xact_lock(int4, int4), which GORM query builders cannot express.
func advisoryLockTwoKeys(tx *gorm.DB, first, second int32) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(?, ?)`, first, second).Error
}

// advisorySessionLock acquires a session-scoped advisory lock using PostgreSQL's
// pg_advisory_lock, which GORM query builders cannot express.
func advisorySessionLock(conn *gorm.DB, first, second int32) error {
	return conn.Exec(`SELECT pg_advisory_lock(?, ?)`, first, second).Error
}

// advisorySessionUnlock releases a session-scoped advisory lock using PostgreSQL's
// pg_advisory_unlock, which GORM query builders cannot express.
func advisorySessionUnlock(conn *gorm.DB, first, second int32) (bool, error) {
	var released bool
	err := conn.Raw(`SELECT pg_advisory_unlock(?, ?)`, first, second).Scan(&released).Error
	return released, err
}
