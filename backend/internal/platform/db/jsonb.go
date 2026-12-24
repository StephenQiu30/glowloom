package db

import (
	"database/sql/driver"
	"encoding/json"
	"fmt"
)

// JSONB is a GORM-compatible JSONB column type that serializes as text for pgx/v5,
// preventing pgx from encoding raw []byte values as binary bytea for PostgreSQL jsonb columns.
type JSONB []byte

// Value implements driver.Valuer.
func (j JSONB) Value() (driver.Value, error) {
	if len(j) == 0 {
		return "{}", nil
	}
	return string(j), nil
}

// Scan implements sql.Scanner.
func (j *JSONB) Scan(src any) error {
	switch v := src.(type) {
	case nil:
		*j = nil
		return nil
	case []byte:
		cp := make([]byte, len(v))
		copy(cp, v)
		*j = cp
		return nil
	case string:
		*j = JSONB(v)
		return nil
	default:
		return fmt.Errorf("db.JSONB: unsupported scan type %T", src)
	}
}

// MarshalJSON returns j as raw JSON, defaulting to null when empty.
func (j JSONB) MarshalJSON() ([]byte, error) {
	if len(j) == 0 {
		return []byte("null"), nil
	}
	return j, nil
}

// UnmarshalJSON stores a copy of data into j.
func (j *JSONB) UnmarshalJSON(data []byte) error {
	if j == nil {
		return fmt.Errorf("db.JSONB: UnmarshalJSON on nil pointer")
	}
	cp := make([]byte, len(data))
	copy(cp, data)
	*j = cp
	return nil
}

// MarshalJSONB marshals v into a non-null JSONB value, falling back to fallback (e.g. "{}" or "[]").
func MarshalJSONB(v any, fallback string) JSONB {
	if v == nil {
		return JSONB(fallback)
	}
	raw, err := json.Marshal(v)
	if err != nil || len(raw) == 0 || string(raw) == "null" {
		return JSONB(fallback)
	}
	return JSONB(raw)
}
