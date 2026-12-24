package postgres

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// DirectReview uses mutually exclusive token counters. Amounts never come from the client.
type DirectReview struct {
	Write      int64     `json:"cache_write,omitempty"`
	FX         string    `json:"fx,omitempty"`
	ModelID    uuid.UUID `json:"model_id"`
	RouteID    uuid.UUID `json:"route_id"`
	Multiplier string    `json:"multiplier"`
	Input      int64     `json:"uncached_input"`
	Cached     int64     `json:"cached_input"`
	Output     int64     `json:"output"`
}

// DirectConfirmation binds the preview to the actor, session and candidate.
type DirectConfirmation struct {
	Review  DirectReview `json:"review"`
	Expires int64        `json:"expires"`
	Proof   string       `json:"proof"`
}

// BandExample projects one set of commercial terms at the requested usage.
type BandExample struct {
	Purchase       domain.TextUnitPrices `json:"purchase"`
	Sale           domain.TextUnitPrices `json:"sale"`
	PurchaseMicros int64                 `json:"purchase_micros"`
	SaleMicros     int64                 `json:"sale_micros"`
	Credits        int64                 `json:"credits"`
}

// DirectPreview is an uncommitted quote for operator review.
type DirectPreview struct {
	Confirmation DirectConfirmation `json:"confirmation"`
	Peak         BandExample        `json:"peak"`
	OffPeak      BandExample        `json:"off_peak"`
	Source       string             `json:"source"`
	Observed     string             `json:"observed"`
	Snapshot     string             `json:"snapshot"`
	Context      int64              `json:"context_tokens"`
	MaxOutput    int64              `json:"max_output_tokens"`
	ValidUntil   time.Time          `json:"valid_until"`
}

type directCandidate struct {
	Currency                                                                           string
	Mode                                                                               string
	UpstreamRevisionID                                                                 uuid.UUID
	Modes                                                                              platformdb.JSONB
	CurrentReleaseID, CredentialID, ChannelID, ReferenceID                             uuid.UUID
	SnapshotKey, SourceURL, Observed, ServiceTier, BaseURL, UpstreamID, KeyID, Binding string
	ContextTokens, MaxOutputTokens                                                     int64
	ValidUntil                                                                         time.Time
	Rates                                                                              textRateRows `gorm:"embedded"`
}

func candidate(tx *gorm.DB, in DirectReview) (directCandidate, error) {
	var c directCandidate
	q := tx.Table("ai.direct_text_candidate AS d").
		Select(`d.*,to_char(d.observed_at,'YYYY-MM-DD') observed,to_jsonb(d)::text binding,
 t.text_tiers,t.input_rate::text input,t.cached_rate::text cached,t.output_rate::text output,
 o.input_rate::text off_input,o.cached_rate::text off_cached,o.output_rate::text off_output`).
		Joins("JOIN catalog.reference_tariff t ON t.id=d.reference_id").
		Joins("LEFT JOIN catalog.reference_tariff o ON o.upstream_revision_id=t.upstream_revision_id AND o.source_id=t.source_id AND o.currency=t.currency AND o.service_tier='off_peak'").
		Where("d.model_id=? AND d.route_id=? AND d.model_enabled", in.ModelID, in.RouteID).
		Scan(&c)
	if q.Error != nil {
		return c, q.Error
	}
	if q.RowsAffected != 1 {
		return c, domain.ErrUnavailable
	}
	return c, nil
}

var saleFactor = regexp.MustCompile(`^(0|[1-9][0-9]{0,6})([.][0-9]{1,6})?$`)

func (c directCandidate) example(in DirectReview, off bool) (BandExample, error) {
	var b BandExample
	t, err := c.Rates.tariff(c.ServiceTier)
	if err != nil {
		return b, err
	}
	if off && t.OffPeak == nil {
		return b, domain.ErrUnavailable
	}
	if off {
		t.Tiers[0].TextRates = *t.OffPeak
	}
	t.Schedule = ""
	t.OffPeak = nil
	p := domain.Price{Currency: c.Currency, Multiplier: "1", FX: in.FX, Discount: "1", TextTariff: t}
	u := domain.Usage{Input: in.Input + in.Cached + in.Write, CacheWrite: in.Write, CacheRead: in.Cached, Output: in.Output}
	if b.Purchase, err = p.FlatTextCNY(); err != nil {
		return b, err
	}
	if b.PurchaseMicros, err = p.Cost(u); err != nil {
		return b, err
	}
	p.Multiplier = in.Multiplier
	if b.Sale, err = p.FlatTextCNY(); err != nil {
		return b, err
	}
	if b.SaleMicros, err = p.Cost(u); err != nil {
		return b, err
	}
	b.Credits, err = domain.Credits(b.SaleMicros)
	return b, err
}

func (s *Store) signReview(key []byte, parts ...any) string {
	mac := hmac.New(sha256.New, key)
	mac.Write(mustJSON([]any{"direct-text", s.actor.ID, s.actor.SessionID, parts}))
	return hex.EncodeToString(mac.Sum(nil))
}

// PreviewDirect uses installed reference data without reading secrets or sending a request.
func (s *Store) PreviewDirect(ctx context.Context, in DirectReview, key []byte) (DirectPreview, error) {
	var out DirectPreview
	if len(key) != 32 {
		return out, domain.ErrUnavailable
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		c, err := candidate(tx, in)
		if err != nil {
			return err
		}
		if c.Currency == "CNY" && in.FX == "" {
			in.FX = "1"
		}
		if !saleFactor.MatchString(in.FX) || (c.Currency == "CNY" && in.FX != "1") {
			return domain.ErrInvalid
		}
		if !saleFactor.MatchString(in.Multiplier) || in.Input < 0 || in.Cached < 0 || in.Output < 0 || in.Output > c.MaxOutputTokens || in.Input > c.ContextTokens || in.Cached > c.ContextTokens || in.Write < 0 || in.Write > c.ContextTokens || (in.Write > 0 && c.ServiceTier != "standard_context") || in.Input+in.Cached+in.Write < 1 || in.Input+in.Cached+in.Write+in.Output > c.ContextTokens {
			return domain.ErrInvalid
		}
		out = DirectPreview{Source: c.SourceURL, Observed: c.Observed, Snapshot: c.SnapshotKey, Context: c.ContextTokens, MaxOutput: c.MaxOutputTokens, ValidUntil: c.ValidUntil}
		if out.Peak, err = c.example(in, false); err != nil {
			return err
		}
		if c.ServiceTier != "standard_context" && c.ServiceTier != "standard" {
			if out.OffPeak, err = c.example(in, true); err != nil {
				return err
			}
		}
		expires := time.Now().Add(10 * time.Minute).Unix()
		out.Confirmation = DirectConfirmation{in, expires, s.signReview(key, in, expires, c)}
		return nil
	})
	return out, err
}

// ConfirmDirect checks the authenticated account outside the DB transaction,
// then locks and revalidates the exact reviewed channel before switching releases.
func (s *Store) ConfirmDirect(ctx context.Context, cmd DirectConfirmation, key []byte, discover func(context.Context, domain.Route) ([]string, error)) (uuid.UUID, error) {
	return s.confirmRoute(ctx, cmd, key, discover, false)
}

// ConfirmMediaRoute checks the signed offer and account directory before switching releases.
func (s *Store) ConfirmMediaRoute(ctx context.Context, cmd DirectConfirmation, key []byte, discover func(context.Context, domain.Route) ([]string, error)) (uuid.UUID, error) {
	return s.confirmRoute(ctx, cmd, key, discover, true)
}

func (s *Store) confirmRoute(ctx context.Context, cmd DirectConfirmation, key []byte, discover func(context.Context, domain.Route) ([]string, error), media bool) (uuid.UUID, error) {
	load, prefix := candidate, "direct-text:"
	if media {
		load, prefix = mediaCandidate, "direct-media:"
	}
	if len(key) != 32 || discover == nil {
		return uuid.Nil, domain.ErrUnavailable
	}
	in := cmd.Review
	confirmation := s.signReview(key, cmd)
	var route domain.Route
	var result uuid.UUID
	var evidence string
	step := func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if evidence != "" {
			var locked struct{ ID uuid.UUID }
			q := tx.Table("ai.logical_model AS m").
				Select("m.id").
				Joins("JOIN ai.logical_model_route r ON r.revision_id=m.active_revision_id").
				Joins("JOIN ai.channel ch ON ch.id=r.channel_id").
				Joins("JOIN ai.channel_credential c ON c.channel_id=ch.id").
				Where("m.id=? AND r.id=? AND c.id=?", in.ModelID, in.RouteID, route.Credential).
				Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "m", Raw: true}, Options: "FOR SHARE OF r,ch,c"}).
				Scan(&locked)
			if q.Error != nil {
				return q.Error
			}
			if q.RowsAffected != 1 {
				return domain.ErrConflict
			}
		}
		var old struct{ ID uuid.UUID }
		q := tx.Table("ai.model_release AS l").
			Select("l.id").
			Joins("JOIN ai.tariff_version t ON t.id=l.sale_version_id").
			Where("l.model_id=? AND l.published_by=? AND t.approval_ref=?", in.ModelID, s.actor.ID, prefix+confirmation).
			Scan(&old)
		if q.Error != nil {
			return q.Error
		}
		if old.ID != uuid.Nil {
			result = old.ID
			return nil
		}
		c, err := load(tx, in)
		if err != nil {
			return err
		}
		if cmd.Expires <= time.Now().Unix() || !hmac.Equal([]byte(cmd.Proof), []byte(s.signReview(key, in, cmd.Expires, c))) {
			return domain.ErrConflict
		}
		if evidence == "" {
			route = domain.Route{ID: in.RouteID, Supplier: c.ChannelID, Credential: c.CredentialID, Protocol: "chat", BaseURL: c.BaseURL, UpstreamModel: c.UpstreamID, KeyID: c.KeyID}
			if media {
				_, driver, _, err := compileMedia(tx, c.UpstreamRevisionID, c.Mode, c.Modes, route)
				if err != nil {
					return err
				}
				route.Protocol, route.DriverConfig = "media", driver
			}
			return tx.Table("ai.channel_credential").
				Select("ciphertext").
				Where("id=? AND channel_id=? AND key_id=?", c.CredentialID, c.ChannelID, c.KeyID).
				Row().Scan(&route.Ciphertext)
		}
		var ref ModelPublication
		fx := in.FX
		if media && c.Currency == "CNY" {
			fx = "1"
		}
		q = tx.Table("ai.review_direct_route(?,?,?,?,?,?,?,?,?,?)", s.actor.ID, s.actor.SessionID, in.RouteID, c.CredentialID, c.ReferenceID, in.Multiplier, evidence, confirmation, media, fx).
			Select("*").
			Scan(&ref)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return domain.ErrConflict
		}
		ref.ModelID, ref.PreviousID = in.ModelID, c.CurrentReleaseID
		store := New(tx, s.actor, s.authorize)
		publish := store.PublishTextRelease
		if media {
			publish = store.PublishModelRelease
		}
		result, err = publish(ctx, ref)
		return err
	}
	db := s.db.WithContext(ctx)
	if err := db.Transaction(step); err != nil || result != uuid.Nil {
		return result, err
	}
	models, err := discover(ctx, route)
	if err != nil {
		return uuid.Nil, err
	}
	if !slices.Contains(models, route.UpstreamModel) {
		return uuid.Nil, domain.ErrProviderKeyScope
	}
	evidence = s.signReview(key, confirmation, models)
	if err = db.Transaction(step); err != nil {
		return uuid.Nil, err
	}
	return result, nil
}
