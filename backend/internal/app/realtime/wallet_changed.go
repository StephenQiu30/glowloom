package realtime

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"

	inbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/application"
	realtime "github.com/StephenQiu30/glowloom-server/backend/internal/infra/realtime/application"
)

// WalletChangedTopic carries committed changes to the spendable AI wallet.
const WalletChangedTopic = "glowloom.ai.wallet_changed.v1"

func walletChanged(record inbox.Record) (realtime.Event, error) {
	var fact struct {
		ID      uuid.UUID `json:"event_id"`
		Type    string    `json:"event_type"`
		Scope   uuid.UUID `json:"scope_id"`
		Version int64     `json:"version"`
		At      time.Time `json:"occurred_at"`
	}
	if len(record.Value) > maxProjectEventPayloadSize || json.Unmarshal(record.Value, &fact) != nil ||
		fact.Type != WalletChangedTopic || fact.Type != record.Topic || fact.ID == uuid.Nil || fact.Scope == uuid.Nil || fact.Scope.String() != string(record.Key) || fact.Version < 1 || fact.At.IsZero() {
		return realtime.Event{}, realtime.ErrInvalidEvent
	}
	return realtime.Event{ID: fact.ID.String(), ScopeID: fact.Scope.String(), Revision: fact.Version, Type: "wallet.changed"}, nil
}
