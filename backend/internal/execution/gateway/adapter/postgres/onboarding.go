package postgres

import (
	"cmp"
	"context"
	"encoding/json"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// OnboardingKind is the Execution worker job for an approved verification.
const OnboardingKind = "ai.onboard"

// activeOnboardingRoute checks that the original verified route can still serve.
const activeOnboardingRoute = `EXISTS (
 SELECT 1 FROM ai.route r JOIN ai.credential c ON c.id=r.credential_id
 JOIN ai.model m ON m.id=r.model_id
 WHERE r.id=o.id AND r.enabled AND r.deleted_at IS NULL AND c.state='active' AND m.enabled)`

// OnboardingSummary is safe to list without test inputs, credentials or provider output.
type OnboardingSummary struct {
	ID       uuid.UUID `json:"id"`
	ModelID  uuid.UUID `json:"model_id"`
	State    string    `json:"state"`
	Upstream string    `json:"upstream_model"`
	ScopeID  uuid.UUID `json:"scope_id"`
}

// OnboardingReview is the persisted verification plan and its current progress.
type OnboardingReview struct {
	ValidationBudget *ValidationBudget `json:"validation_budget,omitempty"`
	StoredCredential bool              `json:"stored_credential,omitempty"`
	OnboardingSummary
	SaleExample *application.SaleExample   `json:"sale_example,omitempty"`
	Plan        application.OnboardingPlan `json:"plan"`
	Project     uuid.UUID                  `json:"project_id"`
	Probes      []OnboardingProgress       `json:"progress"`
	Available   bool                       `json:"available"`
}

// ValidationBudget reports authorized, reserved and confirmed supplier costs in CNY micros.
type ValidationBudget struct {
	LimitMicros int64 `json:"limit_micros"`
	HeldMicros  int64 `json:"held_micros"`
	SpentMicros int64 `json:"spent_micros"`
}

// OnboardingProgress identifies a probe and its original ledger state.
type OnboardingProgress struct {
	RequestID uuid.UUID `json:"request_id"`
	State     string    `json:"state"`
}

type onboardingRow struct {
	ID, ModelID            uuid.UUID
	PreviousModelID        *uuid.UUID
	State                  string
	Document, Model, Actor []byte
}

type onboardingContract struct {
	application.Onboarding
	Plan            application.OnboardingPlan `json:"plan"`
	PreparationHash string                     `json:"preparation_hash,omitempty"`
}

// OnboardingWork carries the immutable candidate and confirmed actor to the worker.
type OnboardingWork struct {
	Actor identity.Principal
	Input application.Onboarding
	Model domain.Model
	Plan  application.OnboardingPlan
	State string
}

func lockAlias(tx *gorm.DB, name string) error {
	return tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "ai-model/"+name).Error
}

func activeModel(tx *gorm.DB, model domain.Model) (domain.Model, error) {
	var row struct{ Document []byte }
	r := tx.Raw("SELECT document FROM ai.model WHERE name=? AND document->>'protocol'=? AND enabled", model.Name, model.Protocol).Scan(&row)
	if r.Error != nil {
		return domain.Model{}, r.Error
	}
	var out domain.Model
	if r.RowsAffected == 1 && json.Unmarshal(row.Document, &out) != nil {
		return out, domain.ErrInvalid
	}
	return out, nil
}

// StageModel saves the reviewed preset and sale without changing public availability.
func (s *Store) StageModel(ctx context.Context, m domain.Model) error {
	return s.stageModel(ctx, m, true)
}

func (s *Store) stageModel(ctx context.Context, m domain.Model, validateSalePreset bool) error {
	if m.SaleVersion != 0 || m.Validate() != nil || strings.TrimSpace(m.Name) != m.Name || len(m.Name) > 160 {
		return domain.ErrInvalid
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		raw := string(mustJSON(m))
		if validateSalePreset && m.PresetKey != "" && (m.Price.TextTariff != nil || m.Price.MediaTariff != nil) {
			var alreadyStaged bool
			if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM ai.model WHERE id=? AND document=?::jsonb)", m.ID, raw).Row().Scan(&alreadyStaged); err != nil {
				return err
			}
			if !alreadyStaged {
				if err := validatePresetTariff(tx, m.PresetKey, m.Price, nil); err != nil {
					return err
				}
			}
		}
		if err := tx.Exec("INSERT INTO ai.model(id,name,document,draft) VALUES(?,?,?::jsonb,true) ON CONFLICT DO NOTHING", m.ID, m.Name, raw).Error; err != nil {
			return err
		}
		var same bool
		if err := tx.Raw("SELECT document=?::jsonb FROM ai.model WHERE id=?", raw, m.ID).Row().Scan(&same); err != nil {
			return err
		}
		if !same {
			return domain.ErrConflict
		}
		return nil
	})
}

// PrepareOnboarding freezes a route, procurement price and tests without a key or a send.
func (s *Store) PrepareOnboarding(ctx context.Context, in application.Onboarding) error {
	return s.prepareRouteOnboarding(ctx, in, "")
}

func (s *Store) prepareRouteOnboarding(ctx context.Context, in application.Onboarding, preparationHash string) error {
	if in.Route.ID == uuid.Nil {
		return domain.ErrInvalid
	}
	in.Route.Credential = uuid.NewSHA1(in.Route.ID, []byte("credential"))
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		if err := s.check(ctx, tx, in.Scope, in.Project, false); err != nil {
			return err
		}
		var model domain.Model
		var snapshot struct{ Document []byte }
		q := tx.Raw("SELECT document FROM ai.model WHERE id=? AND (enabled OR draft)", in.Route.ModelID).Scan(&snapshot)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || json.Unmarshal(snapshot.Document, &model) != nil {
			return domain.ErrInvalid
		}
		var account managedAccount
		managed := tx.Raw("SELECT a.id,a.credential_id,a.provider,a.base_url,a.quota_group,c.state FROM ai.supplier_account a JOIN ai.credential c ON c.id=a.credential_id WHERE a.id=? FOR SHARE OF a,c", in.Route.Supplier).Scan(&account)
		if managed.Error != nil {
			return managed.Error
		}
		var preset accountPreset
		autoLimits := in.Route.Group == "" && in.Concurrency == 0 && in.RPM == 0
		if model.PresetKey != "" && (autoLimits || in.Route.UpstreamModel == "" || in.Route.BaseURL == "") {
			docs, err := modelPresetDocuments(tx, model.PresetKey)
			if err != nil {
				return err
			}
			if len(docs) != 1 {
				return domain.ErrUnavailable
			}
			if err := json.Unmarshal(docs[0], &preset); err != nil {
				return err
			}
			in.Route.UpstreamModel = cmp.Or(in.Route.UpstreamModel, preset.Upstream)
			in.Route.BaseURL = cmp.Or(in.Route.BaseURL, preset.BaseURL)
			if in.Route.Protocol == "media" && len(in.Route.DriverConfig) == 0 {
				in.Route.DriverConfig = preset.probeRoute().DriverConfig
			}
		}
		if managed.RowsAffected == 1 {
			in.Route.Group = cmp.Or(in.Route.Group, account.QuotaGroup)
			in.Route.BaseURL = cmp.Or(in.Route.BaseURL, account.BaseURL)
		} else if in.Route.Group == "" {
			var groups []string
			if err := tx.Raw("SELECT DISTINCT quota_group FROM ai.route WHERE document->>'supplier'=? AND deleted_at IS NULL LIMIT 2", in.Route.Supplier.String()).Scan(&groups).Error; err != nil {
				return err
			}
			if len(groups) > 1 {
				return domain.ErrConflict
			}
			in.Route.Group = "account/" + in.Route.Supplier.String()
			if len(groups) == 1 {
				in.Route.Group = groups[0]
			}
		}
		if managed.RowsAffected == 1 {
			endpoint, ok := application.KeyEndpointFor(in.Route)
			if in.CredentialRoute != uuid.Nil || !ok || endpoint.Provider != account.Provider || in.Route.BaseURL != account.BaseURL || in.Route.Group != account.QuotaGroup || account.State != "active" {
				return domain.ErrConflict
			}
			// Managed models with insufficient read-only evidence use the separately approved trial.
			if in.Verification != application.GenerationTrial {
				return domain.ErrInvalid
			}
			in.Route.Credential = account.CredentialID
		} else if in.CredentialRoute != uuid.Nil {
			if in.Verification != application.GenerationTrial {
				return domain.ErrInvalid
			}
			credential, err := approvedRouteCredential(tx, in)
			if err != nil {
				return err
			}
			in.Route.Credential = credential
		}
		if autoLimits {
			var limits struct {
				Concurrency int
				RPM         int
			}
			if err := tx.Raw("SELECT concurrency, requests_per_minute AS rpm FROM ai.quota WHERE name=?", in.Route.Group).Scan(&limits).Error; err != nil {
				return err
			}
			in.Concurrency = cmp.Or(limits.Concurrency, preset.Concurrency, 1)
			in.RPM = cmp.Or(limits.RPM, preset.RPM, 60)
			if model.PresetKey != "" && in.Route.Purchase.Currency == "" {
				resolution := ""
				if model.VideoMetering != nil {
					resolution = model.VideoMetering.Resolution
				}
				price, err := preset.price(resolution)
				if err != nil {
					return err
				}
				in.Route.Purchase = price
			}
			if in.Route.Protocol == "media" {
				var driver catalog.ProviderConfig
				if err := decodeRouteDriver(in.Route.DriverConfig, &driver); err != nil {
					return domain.ErrInvalid
				}
				driver.ConcurrencyLimit, driver.RateLimitPerMin = in.Concurrency, in.RPM
				in.Route.DriverConfig = mustJSON(driver)
			}
		}
		if err := validateRoute(model, in.Route, in.Concurrency, in.RPM); err != nil {
			return err
		}
		if err := validatePresetTariff(tx, model.PresetKey, in.Route.Purchase, &in.Route); err != nil {
			return err
		}
		var incompatibleQuota bool
		if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM ai.quota WHERE name=? AND (concurrency<>? OR requests_per_minute<>?))", in.Route.Group, in.Concurrency, in.RPM).Row().Scan(&incompatibleQuota); err != nil {
			return err
		}
		if incompatibleQuota {
			return domain.ErrConflict
		}
		var plan application.OnboardingPlan
		var err error
		switch in.Verification {
		case application.ReadOnlyKeyVerification:
			if err := application.ValidateKeyOnlyModel(in, model); err != nil {
				return err
			}
			if _, ok := application.KeyEndpointFor(in.Route); !ok {
				return domain.ErrProviderKeyCheckUnsupported
			}
			in.MediaTests = nil
			plan = keyOnlyPlan()
		case "", application.GenerationTrial:
			plan, err = application.PlanOnboarding(in, model)
			if err != nil {
				return err
			}
			// Freeze normalized media probe inputs, including default parameters.
			for i := range in.MediaTests {
				in.MediaTests[i] = plan.Probes[i].Raw
			}
		default:
			return domain.ErrInvalid
		}
		if err = lockAlias(tx, model.Name); err != nil {
			return err
		}
		live, err := activeModel(tx, model)
		if err != nil {
			return err
		}
		if !preservesModes(live, model) {
			return domain.ErrInvalid
		}
		if in.Replacement != uuid.Nil {
			if live.ID != model.ID {
				return domain.ErrInvalid
			}
			var exists bool
			if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM ai.route WHERE id=? AND model_id=? AND enabled)", in.Replacement, model.ID).Row().Scan(&exists); err != nil {
				return err
			}
			if !exists {
				return domain.ErrConflict
			}
		}
		doc := string(mustJSON(onboardingContract{Onboarding: in, Plan: plan, PreparationHash: preparationHash}))
		if err := tx.Exec("INSERT INTO ai.onboarding(id,model_id,previous_model_id,replaces_route_id,document) SELECT ?,?,?,?,?::jsonb WHERE NOT EXISTS (SELECT 1 FROM ai.route WHERE id=?) ON CONFLICT DO NOTHING", in.Route.ID, model.ID, nullable(live.ID), nullable(in.Replacement), doc, in.Route.ID).Error; err != nil {
			return err
		}
		var same bool
		if err := tx.Raw("SELECT EXISTS (SELECT 1 FROM ai.onboarding WHERE document=?::jsonb AND deleted_at IS NULL AND id=?)", doc, in.Route.ID).Row().Scan(&same); err != nil {
			return err
		}
		if !same {
			return domain.ErrConflict
		}
		return nil
	})
}

func preservesModes(old, next domain.Model) bool {
	if old.ID == uuid.Nil {
		return true
	}
	if old.Tools && !next.Tools || old.Stream && !next.Stream || old.Capability != next.Capability && old.Protocol == "media" {
		return false
	}
	for _, mode := range old.Modes {
		if !slices.Contains(next.Modes, mode) {
			return false
		}
	}
	return true
}

func loadOnboarding(tx *gorm.DB, id uuid.UUID, lock bool) (onboardingRow, OnboardingWork, error) {
	var row onboardingRow
	var work OnboardingWork
	query := "SELECT o.id,o.model_id,o.previous_model_id,o.state,o.document,o.actor,m.document AS model FROM ai.onboarding o JOIN ai.model m ON m.id=o.model_id WHERE o.id=? AND o.deleted_at IS NULL"
	if lock {
		query += " FOR UPDATE OF o"
	}
	r := tx.Raw(query, id).Scan(&row)
	if r.Error != nil {
		return row, work, r.Error
	}
	if r.RowsAffected != 1 {
		return row, work, domain.ErrUnavailable
	}
	var contract onboardingContract
	if json.Unmarshal(row.Document, &contract) != nil || json.Unmarshal(row.Model, &work.Model) != nil ||
		(len(row.Actor) > 0 && json.Unmarshal(row.Actor, &work.Actor) != nil) {
		return row, work, domain.ErrInvalid
	}
	quick := quickArkRoute(contract.Onboarding, work.Model)
	switch {
	case quick && row.State == "prepared" && contract.Verification == "":
		// An old prepared draft never authorized a video probe.
		contract.Plan = keyOnlyPlan()
	case quick && row.State != "verifying" && contract.Plan.Method == "":
		var checked bool
		if err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM ai.route WHERE id=? AND document->>'key_verification' IN (?,?))`, id, application.ArkKeyVerification, application.ReadOnlyKeyVerification).Row().Scan(&checked); err != nil {
			return row, work, err
		}
		if checked {
			contract.Plan = keyOnlyPlan()
		} else if len(contract.Plan.Probes) == 0 {
			return row, work, domain.ErrInvalid
		}
	case contract.Plan.ReadOnlyKey():
		_, supported := application.KeyEndpointFor(contract.Route)
		if !supported || len(contract.Plan.Probes) != 0 || contract.Plan.Credits != 0 || contract.Plan.PurchaseMicros != 0 {
			return row, work, domain.ErrInvalid
		}
	case contract.Plan.Method != "" || len(contract.Plan.Probes) == 0:
		return row, work, domain.ErrInvalid
	}
	work.Input, work.Plan, work.State = contract.Onboarding, contract.Plan, row.State
	return row, work, nil
}

// ReviewOnboarding shows the approved inputs, scoped budget and probe progress.
func (s *Store) ReviewOnboarding(ctx context.Context, id uuid.UUID) (OnboardingReview, error) {
	var result OnboardingReview
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		row, work, err := loadOnboarding(tx, id, false)
		if err != nil {
			return err
		}
		result = OnboardingReview{
			OnboardingSummary: OnboardingSummary{ID: id, ModelID: row.ModelID, State: row.State, Upstream: work.Input.Route.UpstreamModel, ScopeID: work.Input.Scope},
			StoredCredential:  work.Input.Route.Credential != uuid.NewSHA1(id, []byte("credential")),
			Plan:              work.Plan, Project: work.Input.Project,
			SaleExample: application.OnboardingSaleExample(work.Model),
			Probes:      make([]OnboardingProgress, 0, len(work.Plan.Probes)),
		}
		var budget ValidationBudget
		r := tx.Table("ai.validation_budget").
			Select("limit_micros", "held_micros", "spent_micros").
			Where("onboarding_id = ?", id).
			Scan(&budget)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 1 {
			result.ValidationBudget = &budget
		}
		if row.State == "active" {
			if err := tx.Raw("SELECT "+activeOnboardingRoute+" FROM ai.onboarding o WHERE o.id=?", id).Row().Scan(&result.Available); err != nil {
				return err
			}
		}
		var estimated, estimatedPurchase int64
		purchaseEstimateAvailable := work.Model.VideoMetering != nil && len(work.Plan.Probes) > 0
		for i, probe := range work.Plan.Probes {
			call, err := application.OnboardingCall(work.Input, work.Model, work.Actor.ID, probe, i)
			if err != nil {
				return err
			}
			if work.Model.VideoMetering != nil {
				credits, err := call.VideoEstimatedCredits()
				if err != nil || credits > math.MaxInt64-estimated {
					return domain.ErrInvalid
				}
				estimated += credits
			}
			if purchaseEstimateAvailable {
				// Use the frozen supplier tariff, not the creator-facing sale price.
				var input domain.MediaInput
				if json.Unmarshal(call.Raw, &input) != nil {
					return domain.ErrInvalid
				}
				amount, err := work.Input.Route.Purchase.Cost(input.VideoUsage(call.EstimatedVideoTokens))
				if err != nil || amount > work.Plan.PurchaseMicros-estimatedPurchase {
					purchaseEstimateAvailable = false
				} else {
					estimatedPurchase += amount
				}
			}
			var request requestLookupRow
			if err := tx.Model(&request).
				Select("state").
				Where(map[string]any{"id": call.ID, "origin": application.OnboardingOrigin, "run_id": id}).
				Scan(&request).Error; err != nil {
				return err
			}
			if request.State != "" {
				result.Probes = append(result.Probes, OnboardingProgress{RequestID: call.ID, State: request.State})
			}
		}
		if work.Model.VideoMetering != nil && work.Plan.Method == "" {
			result.Plan.EstimatedCredits = &estimated
		}
		if purchaseEstimateAvailable {
			result.Plan.EstimatedPurchaseMicros = &estimatedPurchase
		}
		return nil
	})
	return result, err
}

// ConfirmOnboarding approves one durable verification or returns an existing equivalent run.
func (s *Store) ConfirmOnboarding(ctx context.Context, id uuid.UUID, credits, purchase int64, seal func(uuid.UUID, uuid.UUID) ([]byte, string, error)) (uuid.UUID, error) {
	return s.confirmOnboarding(ctx, id, credits, purchase, seal, nil)
}

func (s *Store) confirmOnboarding(ctx context.Context, id uuid.UUID, credits, purchase int64, seal func(uuid.UUID, uuid.UUID) ([]byte, string, error), checked *keyVerification) (uuid.UUID, error) {
	result := id
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.check(ctx, tx, s.actor.ScopeID, uuid.Nil, true); err != nil {
			return err
		}
		_, work, err := loadOnboarding(tx, id, false)
		if err != nil {
			return err
		}
		if err := lockAlias(tx, work.Model.Name); err != nil {
			return err
		}
		row, work, err := loadOnboarding(tx, id, true)
		if err != nil {
			return err
		}
		if err = s.check(ctx, tx, work.Input.Scope, work.Input.Project, false); err != nil {
			return err
		}
		if credits != work.Plan.Credits || purchase != work.Plan.PurchaseMicros {
			return domain.ErrBudget
		}
		if row.State != "prepared" {
			if checked != nil {
				return requireConfirmedKey(tx, id, checked.fingerprint)
			}
			// A duplicate carries neither a new credential nor a new approval.
			if row.State != "verifying" && row.State != "active" && work.Actor.ID != s.actor.ID {
				return domain.ErrConflict
			}
			return nil
		}
		if !work.Plan.ReadOnlyKey() && work.Input.Replacement == uuid.Nil {
			existing, err := equivalentOnboarding(tx, work)
			if err != nil {
				return err
			}
			if existing != uuid.Nil {
				result = existing
				return nil
			}
		}
		if err := checkPrevious(tx, row, work.Model); err != nil {
			return err
		}
		keyCheck := work.Plan.ReadOnlyKey()
		if keyCheck {
			if checked == nil || string(mustJSON(checked.route)) != string(mustJSON(work.Input.Route)) {
				return domain.ErrForbidden
			}
			if err := application.ValidateKeyOnlyModel(work.Input, work.Model); err != nil {
				return err
			}
		}
		route := work.Input.Route
		var cipher []byte
		var keyID string
		if route.Credential == uuid.NewSHA1(id, []byte("credential")) {
			if seal == nil {
				return domain.ErrInvalid
			}
			cipher, keyID, err = seal(route.Supplier, route.Credential)
			if err != nil {
				return err
			}
			if len(cipher) == 0 || keyID == "" {
				return domain.ErrInvalid
			}
		} else {
			if seal != nil || keyCheck {
				return domain.ErrInvalid
			}
			if work.Input.CredentialRoute != uuid.Nil {
				current, err := approvedRouteCredential(tx, work.Input)
				if err != nil {
					return err
				}
				if current != route.Credential {
					return domain.ErrConflict
				}
			} else {
				var current struct{ CredentialID uuid.UUID }
				q := tx.Raw("SELECT a.credential_id FROM ai.supplier_account a JOIN ai.credential c ON c.id=a.credential_id WHERE a.id=? AND a.base_url=? AND a.quota_group=? AND c.state='active' FOR SHARE OF a,c", route.Supplier, route.BaseURL, route.Group).Scan(&current)
				if q.Error != nil {
					return q.Error
				}
				if q.RowsAffected != 1 || current.CredentialID != route.Credential {
					return domain.ErrConflict
				}
			}
		}
		if keyCheck {
			route.KeyVerification = application.ReadOnlyKeyVerification
		}
		if err := insertRoute(tx, route, cipher, keyID, work.Input.Concurrency, work.Input.RPM, false); err != nil {
			return err
		}
		if keyCheck {
			if err := tx.Exec("UPDATE ai.onboarding SET actor=?::jsonb,confirmed_at=clock_timestamp(),key_check_fingerprint=? WHERE id=?", string(mustJSON(s.actor)), checked.fingerprint, id).Error; err != nil {
				return err
			}
			return activateOnboarding(tx, row, work)
		}
		if err := tx.Exec("INSERT INTO ai.validation_budget(onboarding_id,actor_id,limit_micros) VALUES(?,?,?)", id, s.actor.ID, purchase).Error; err != nil {
			return err
		}
		if err := tx.Exec("UPDATE ai.onboarding SET state='verifying',actor=?::jsonb,confirmed_at=clock_timestamp() WHERE id=?", string(mustJSON(s.actor)), id).Error; err != nil {
			return err
		}
		return taskruntime.Enqueue(ctx, tx, OnboardingKind, id.String(), time.Now())
	})
	return result, err
}

func equivalentOnboarding(tx *gorm.DB, work OnboardingWork) (uuid.UUID, error) {
	route := work.Input.Route
	group := quickOnboardingGroup(work.Input.Scope)
	quick := route.Group == group && route.Supplier == uuid.NewSHA1(uuid.NameSpaceURL, []byte(group))
	var row struct{ ID uuid.UUID }
	q := tx.Raw(`SELECT o.id FROM ai.onboarding o
	 WHERE o.model_id=? AND o.id<>? AND o.deleted_at IS NULL
	   AND (o.state='verifying' OR (o.state='active' AND `+activeOnboardingRoute+`))
	   AND (((o.document->'route') - ARRAY['id','credential']) =
	        (?::jsonb - ARRAY['id','credential'])
	        OR (? AND o.document->'route'->>'group' LIKE ?))
	 ORDER BY (o.state='active') DESC,o.created_at,o.id LIMIT 1`,
		work.Model.ID, route.ID, string(mustJSON(route)), quick, quickOnboardingPrefix+"%").Scan(&row)
	return row.ID, q.Error
}

func checkPrevious(tx *gorm.DB, row onboardingRow, model domain.Model) error {
	live, err := activeModel(tx, model)
	if err != nil {
		return err
	}
	expected := uuid.Nil
	if row.PreviousModelID != nil {
		expected = *row.PreviousModelID
	}
	if live.ID != expected {
		return domain.ErrConflict
	}
	return nil
}

// OnboardingWork loads the recorded administrator session for a durable job.
func (s *Store) OnboardingWork(ctx context.Context, id uuid.UUID) (OnboardingWork, error) {
	_, work, err := loadOnboarding(s.db.WithContext(ctx), id, false)
	return work, err
}

// FailOnboarding closes verification while leaving the current live alias available.
func (s *Store) FailOnboarding(ctx context.Context, id uuid.UUID) error {
	return s.db.WithContext(ctx).Exec("UPDATE ai.onboarding SET state='failed' WHERE id=? AND state='verifying'", id).Error
}

// OnboardingRecord reads the original evidence without creating an attempt.
func (s *Store) OnboardingRecord(ctx context.Context, call domain.Call) (domain.Record, error) {
	return onboardingRecord(s.db.WithContext(ctx), call)
}

func onboardingRecord(tx *gorm.DB, call domain.Call) (domain.Record, error) {
	var present bool
	if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM ai.request WHERE id=? AND origin=? AND run_id=? AND input_hash=?)", call.ID, application.OnboardingOrigin, call.Run, call.Hash).Row().Scan(&present); err != nil {
		return domain.Record{}, err
	}
	if !present {
		return domain.Record{}, nil
	}
	return scanRecord(tx, call.ID)
}
