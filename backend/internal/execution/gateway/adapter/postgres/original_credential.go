package postgres

import (
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// The original account owns the supplier task. Rotation may drain that
// credential, but never authorizes polling a different account or re-sending.
func originalCredential(tx *gorm.DB, route *domain.Route, published, forSend bool) error {
	var key struct {
		KeyID, State     string
		Ciphertext       []byte
		Concurrency, RPM int32
	}
	var q *gorm.DB
	if published {
		q = tx.Table("ai.channel_credential AS c").
			Select("c.key_id,c.ciphertext,c.state,c.max_concurrency AS concurrency,c.rpm_limit AS rpm").
			Joins("JOIN ai.route_verification v ON v.credential_id=c.id AND v.key_fingerprint=c.key_fingerprint").
			Where("c.id=? AND c.channel_id=? AND v.route_id=? AND v.upstream_id=? AND v.base_url=? AND v.quota_group=? AND c.key_id=? AND c.state IN ('active','draining')",
				route.Credential, route.Supplier, route.ID, route.UpstreamModel, route.BaseURL, route.Group, route.KeyID).
			Limit(1).
			Scan(&key)
	} else {
		q = tx.Table("ai.credential AS k").
			Select("k.key_id,k.ciphertext,k.state,q.concurrency,q.requests_per_minute AS rpm").
			Joins("JOIN ai.quota q ON q.name=?", route.Group).
			Where("k.id=?", route.Credential)
		if forSend {
			q = q.Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "k", Raw: true}})
		}
		q = q.Scan(&key)
	}
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 || forSend && key.State != "active" {
		return domain.ErrUnavailable
	}
	route.KeyID, route.Ciphertext = key.KeyID, key.Ciphertext
	route.MaxConcurrency, route.RPMLimit = key.Concurrency, key.RPM
	return nil
}
