package postgres

import (
	"context"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// ReviewGatewayMember approves another verified credential on the same
// executable contract, without ever switching the primary release.
type ReviewGatewayMember struct {
	OperationKey uuid.UUID `json:"operation_key"`
	ModelID      uuid.UUID `json:"model_id"`
	RouteID      uuid.UUID `json:"route_id"`
	CredentialID uuid.UUID `json:"credential_id"`
	Reason       string    `json:"reason"`
}

// GatewayMemberReview links the result and operator to the original command.
type GatewayMemberReview struct {
	OperationKey    uuid.UUID `json:"operation_key" gorm:"column:operation_key;primaryKey"`
	ReleaseID       uuid.UUID `json:"-" gorm:"column:release_id"`
	MemberReleaseID uuid.UUID `json:"member_id" gorm:"column:member_release_id"`
	ActorID         uuid.UUID `json:"actor_id" gorm:"column:actor_id"`
	Reason          string    `json:"reason" gorm:"column:reason"`
	Digest          string    `json:"-" gorm:"column:digest"`
	ReviewedAt      time.Time `json:"reviewed_at" gorm:"column:reviewed_at;default:clock_timestamp()"`
}

// TableName maps a command to the immutable review journal.
func (GatewayMemberReview) TableName() string { return "ai.gateway_member_review" }

type memberBinding struct {
	ModelID, ChannelID, SaleVersionID, ReleaseID, PurchaseVersionID uuid.UUID
	BaseURL, UpstreamID, KeyID, Binding                             string
	Ciphertext                                                      []byte
}

func (in ReviewGatewayMember) binding(tx *gorm.DB, lock bool) (memberBinding, error) {
	var candidate memberBinding
	cols := "o.model_id,o.release_id,o.purchase_version_id,o.channel_id,o.sale_version_id,o.base_url,o.upstream_id,o.key_id,to_jsonb(o)::text AS binding"
	q := tx.Table("ai.gateway_member_option AS o").
		Joins("JOIN ai.channel_credential c ON c.id=o.credential_id").
		Joins("JOIN ai.channel ch ON ch.id=o.channel_id").
		Joins("JOIN ai.logical_model_route r ON r.id=o.route_id").
		Joins("JOIN ai.logical_model m ON m.id=o.model_id").
		Where("o.model_id=? AND o.route_id=? AND o.credential_id=?", in.ModelID, in.RouteID, in.CredentialID)
	if lock {
		q = q.Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "m", Raw: true}, Options: "FOR SHARE OF r,ch,c"})
	} else {
		cols += ",c.ciphertext"
	}
	q = q.Select(cols).Scan(&candidate)
	if q.Error != nil {
		return candidate, q.Error
	}
	if q.RowsAffected != 1 {
		return memberBinding{}, domain.ErrConflict
	}
	return candidate, nil
}

// ReviewMember checks the account outside a transaction, then locks and
// compares the entire binding. No mutable operator input sets a tariff or URL.
func (s *Store) ReviewMember(ctx context.Context, in ReviewGatewayMember, key []byte, discover func(context.Context, domain.Route) ([]string, error)) (GatewayMemberReview, error) {
	var out GatewayMemberReview
	in.Reason = strings.TrimSpace(in.Reason)
	if in.ModelID == uuid.Nil || in.RouteID == uuid.Nil || in.CredentialID == uuid.Nil || in.OperationKey == uuid.Nil || in.Reason == "" || utf8.RuneCountInString(in.Reason) > 240 {
		return out, domain.ErrInvalid
	}
	if len(key) != 32 || discover == nil {
		return out, domain.ErrUnavailable
	}
	digest := domain.Digest(mustJSON(in))
	var first memberBinding
	var proof string
	phase := func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if proof != "" {
			var guard struct{ ID uuid.UUID }
			q := tx.Table("ai.logical_model").Select("id").Where("id=?", in.ModelID).Clauses(clause.Locking{Strength: "UPDATE"}).Scan(&guard)
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected != 1 {
				return domain.ErrConflict
			}
		}
		prior := tx.Where("operation_key=?", in.OperationKey).Limit(1).Find(&out)
		if prior.Error != nil {
			return prior.Error
		}
		if prior.RowsAffected > 0 {
			if out.ActorID != s.actor.ID || out.Digest != digest {
				return domain.ErrConflict
			}
			return nil
		}
		binding, err := in.binding(tx, proof != "")
		if err != nil {
			return err
		}
		if proof == "" {
			first = binding
			return nil
		}
		if binding.Binding != first.Binding {
			return domain.ErrConflict
		}
		var ids ModelPublication
		q := tx.Table("ai.review_gateway_member(?,?,?,?,?,?,?,?)", s.actor.ID, s.actor.SessionID, first.ReleaseID, in.RouteID, in.CredentialID, first.PurchaseVersionID, proof, digest).Select("*").Scan(&ids)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrConflict
		}
		ids.ModelID, ids.SaleVersionID, ids.PreviousID = first.ModelID, first.SaleVersionID, first.ReleaseID
		member, err := New(tx, s.actor, s.authorize).publishModelRelease(ctx, ids, []string{"chat"}, true)
		if err != nil {
			return err
		}
		out = GatewayMemberReview{OperationKey: in.OperationKey, ReleaseID: first.ReleaseID, MemberReleaseID: member, ActorID: s.actor.ID, Reason: in.Reason, Digest: digest}
		return tx.Create(&out).Error
	}
	db := s.db.WithContext(ctx)
	if err := db.Transaction(phase); err != nil {
		return GatewayMemberReview{}, err
	}
	if out.MemberReleaseID != uuid.Nil {
		return out, nil
	}
	models, err := discover(ctx, domain.Route{ID: in.RouteID, Supplier: first.ChannelID, Credential: in.CredentialID, Protocol: "chat", BaseURL: first.BaseURL, UpstreamModel: first.UpstreamID, KeyID: first.KeyID, Ciphertext: first.Ciphertext})
	if err != nil {
		return GatewayMemberReview{}, err
	}
	if !slices.Contains(models, first.UpstreamID) {
		return GatewayMemberReview{}, domain.ErrProviderKeyScope
	}
	proof = s.signReview(key, "gateway-member", digest, first.Binding, models)
	if err = db.Transaction(phase); err != nil {
		return GatewayMemberReview{}, err
	}
	return out, nil
}
