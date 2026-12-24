package http

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
)

func bindOnboarding(c *gin.Context, limit int64, out any) error {
	decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, limit))
	decoder.DisallowUnknownFields()
	if decoder.Decode(out) != nil || decoder.Decode(new(any)) != io.EOF {
		return domain.ErrInvalid
	}
	return nil
}

// model 保存未启用的模型预设与销售价 (legacy; superseded by internal/gateway/ingress).
func (h *Handler) model(c *gin.Context) {
	var in domain.Model
	if err := bindOnboarding(c, 64<<10, &in); err != nil {
		problem(c, err)
		return
	}
	if in.Price.Source != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	if err := h.store(identityhttp.Principal(c)).StageModel(c.Request.Context(), in); err != nil {
		problem(c, err)
		return
	}
	c.Status(http.StatusCreated)
}

// RouteConnection is the administrator-supplied portion of a supplier channel.
type RouteConnection struct {
	ID            uuid.UUID       `json:"id"`
	ModelID       uuid.UUID       `json:"model_id"`
	Supplier      uuid.UUID       `json:"supplier"`
	BaseURL       string          `json:"base_url,omitempty"`
	UpstreamModel string          `json:"upstream_model,omitempty"`
	Protocol      string          `json:"protocol"`
	Purchase      domain.Price    `json:"purchase,omitempty"`
	Priority      int             `json:"priority"`
	DriverConfig  json.RawMessage `json:"driver_config,omitempty" swaggertype:"object"`
}

// RoutePreparation uses the authorized creation scope carried by the HTTP request.
type RoutePreparation struct {
	Route           RouteConnection   `json:"route"`
	CredentialRoute uuid.UUID         `json:"credential_route,omitempty"`
	Project         uuid.UUID         `json:"project_id,omitempty"`
	Replacement     uuid.UUID         `json:"replaces_route_id,omitempty"`
	Verification    string            `json:"verification,omitempty"`
	MediaTests      []json.RawMessage `json:"media_tests,omitempty" swaggertype:"array,object"`
}

func (p RoutePreparation) command(scope uuid.UUID) application.Onboarding {
	r := p.Route
	return application.Onboarding{Scope: scope, Project: p.Project, Replacement: p.Replacement, CredentialRoute: p.CredentialRoute,
		Verification: p.Verification, MediaTests: p.MediaTests,
		Route: domain.Route{ID: r.ID, ModelID: r.ModelID, Supplier: r.Supplier, BaseURL: r.BaseURL,
			UpstreamModel: r.UpstreamModel, Protocol: r.Protocol, Purchase: r.Purchase, Priority: r.Priority, DriverConfig: r.DriverConfig}}
}

// ModelPreparation contains model-specific terms and a candidate channel.
type ModelPreparation struct {
	RoutePreparation
	Model            domain.Model  `json:"model"`
	SaleOverride     *domain.Price `json:"sale_override,omitempty"`
	Multiplier       string        `json:"multiplier,omitempty"`
	Discount         string        `json:"discount,omitempty"`
	ExpectedSnapshot string        `json:"expected_snapshot,omitempty"`
}

// PresetPreparation selects the catalogue entry and its existing project.
type PresetPreparation struct {
	PresetKey string    `json:"preset_key" binding:"required"`
	ProjectID uuid.UUID `json:"project_id,omitempty"`
}

// onboardingScope provides an identity for project access and audit, independent of payment.
func (h *Handler) onboardingScope(c *gin.Context) (uuid.UUID, error) {
	if raw := c.GetHeader("X-Creation-Scope"); raw != "" {
		return uuid.Parse(raw)
	}
	actor := identityhttp.Principal(c)
	var scope uuid.UUID
	err := h.db.WithContext(c.Request.Context()).
		Table("workspace.creation_scope").
		Select("id").
		Where("owner_user_id = ? AND kind = ?", actor.ID, "personal").
		Take(&scope).Error
	return scope, err
}

// route 保存未启用的采购路由和验证计划 (legacy; superseded by internal/gateway/ingress).
func (h *Handler) route(c *gin.Context) {
	var data RoutePreparation
	if err := bindOnboarding(c, 1<<20, &data); err != nil {
		problem(c, err)
		return
	}
	scope, err := h.onboardingScope(c)
	if err != nil || scope == uuid.Nil {
		problem(c, domain.ErrInvalid)
		return
	}
	in := data.command(scope)
	if in.Route.Purchase.Source != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	if in.Verification == "" {
		in.Verification = application.DefaultOnboardingVerification(in.Route.Protocol)
	}
	store := h.store(identityhttp.Principal(c))
	if err := store.PrepareOnboarding(c.Request.Context(), in); err != nil {
		problem(c, err)
		return
	}
	writeOnboardingReview(c, store, in.Route.ID, http.StatusCreated)
}

// prepareOnboarding freezes the model, effective prices and candidate in one transaction (legacy).
func (h *Handler) prepareOnboarding(c *gin.Context) {
	var input ModelPreparation
	if err := bindOnboarding(c, 1<<20, &input); err != nil {
		problem(c, err)
		return
	}
	scope, err := h.onboardingScope(c)
	if err != nil || scope == uuid.Nil {
		problem(c, domain.ErrInvalid)
		return
	}
	cmd := application.PrepareOnboardingInput{Onboarding: input.command(scope), Model: input.Model, SaleOverride: input.SaleOverride, Multiplier: input.Multiplier, Discount: input.Discount, ExpectedSnapshot: input.ExpectedSnapshot}
	review, err := h.store(identityhttp.Principal(c)).PrepareModelOnboarding(c.Request.Context(), cmd)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusCreated, review)
}

// quickOnboarding 依审核预设准备无密钥验证候选 (legacy).
func (h *Handler) quickOnboarding(c *gin.Context) {
	var in PresetPreparation
	if err := bindOnboarding(c, 4096, &in); err != nil {
		problem(c, err)
		return
	}
	scope, err := h.onboardingScope(c)
	if err != nil || scope == uuid.Nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).PrepareFromPreset(c.Request.Context(), domain.QuickOnboardingInput{PresetKey: in.PresetKey, ProjectID: in.ProjectID, ScopeID: scope})
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// onboarding 读取候选的验证计划或回执 (legacy).
func (h *Handler) onboarding(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	writeOnboardingReview(c, h.store(identityhttp.Principal(c)), id, http.StatusOK)
}

// verifyOnboarding 提交密钥和预算确认，排队验证并自动启用 (legacy).
func (h *Handler) verifyOnboarding(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	var in struct {
		Key            string `json:"key"`
		PurchaseMicros *int64 `json:"purchase_micros"`
		ConfirmTrial   bool   `json:"confirm_trial"`
	}
	if err != nil || bindOnboarding(c, 16<<10, &in) != nil || in.PurchaseMicros == nil ||
		len(in.Key) > 8192 || strings.ContainsAny(in.Key, "\r\n\x00") || strings.TrimSpace(in.Key) != in.Key {
		problem(c, domain.ErrInvalid)
		return
	}

	store := h.store(identityhttp.Principal(c))
	ctx := c.Request.Context()
	review, err := store.ReviewOnboarding(ctx, id)
	if err != nil {
		problem(c, err)
		return
	}
	var seal func(uuid.UUID, uuid.UUID) ([]byte, string, error)
	if review.StoredCredential {
		if in.Key != "" {
			problem(c, domain.ErrInvalid)
			return
		}
	} else {
		if in.Key == "" {
			problem(c, domain.ErrInvalid)
			return
		}
		if h.sealer == nil {
			problem(c, domain.ErrUnavailable)
			return
		}
		seal = h.sealProviderKey(in.Key)
	}
	if review.Plan.ReadOnlyKey() && in.ConfirmTrial {
		problem(c, domain.ErrInvalid)
		return
	}
	if !review.Plan.ReadOnlyKey() && !in.ConfirmTrial {
		problem(c, domain.ErrTrialConfirmationRequired)
		return
	}
	var candidate uuid.UUID
	if review.Plan.ReadOnlyKey() {
		candidate, err = store.ConfirmProviderAccess(ctx, id, review.Plan.Credits, *in.PurchaseMicros, h.keyCheck.MACKey, in.Key, h.keyCheck.Discover, seal)
	} else {
		candidate, err = store.ConfirmOnboarding(ctx, id, review.Plan.Credits, *in.PurchaseMicros, seal)
	}
	if err != nil {
		problem(c, err)
		return
	}
	status := http.StatusAccepted
	if review.Plan.ReadOnlyKey() {
		status = http.StatusOK
	}
	writeOnboardingReview(c, store, candidate, status)
}

// rollbackOnboarding 停止候选路线接新单并恢复仍合格的原版本 (legacy).
func (h *Handler) rollbackOnboarding(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	if err := h.store(identityhttp.Principal(c)).RollbackOnboarding(c.Request.Context(), id); err != nil {
		problem(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

func writeOnboardingReview(c *gin.Context, store *pg.Store, id uuid.UUID, status int) {
	review, err := store.ReviewOnboarding(c.Request.Context(), id)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(status, review)
}

// DeleteRoutesInput identifies the exact channels to retire in one transaction.
type DeleteRoutesInput struct {
	IDs []uuid.UUID `json:"ids" binding:"required"`
}

// deleteRoutes (legacy; superseded by internal/gateway/ingress).
func (h *Handler) deleteRoutes(c *gin.Context) {
	var in DeleteRoutesInput
	if err := bindOnboarding(c, 64<<10, &in); err != nil {
		problem(c, err)
		return
	}
	err := h.store(identityhttp.Principal(c)).DeleteRoutes(c.Request.Context(), in.IDs)
	switch {
	case err == nil:
		c.Status(http.StatusNoContent)
	case errors.Is(err, pg.ErrRouteVerifying):
		c.JSON(http.StatusConflict, gin.H{"code": "route_verification_in_progress"})
	case errors.Is(err, pg.ErrRouteNotFound):
		c.JSON(http.StatusNotFound, gin.H{"code": "route_not_found"})
	default:
		problem(c, err)
	}
}

func (h *Handler) sealProviderKey(key string) func(uuid.UUID, uuid.UUID) ([]byte, string, error) {
	return func(supplier, credential uuid.UUID) ([]byte, string, error) {
		raw, err := json.Marshal(map[string]string{"api_key": key})
		if err != nil {
			return nil, "", err
		}
		defer clear(raw)
		sealed, err := h.sealer.Seal(supplier, credential, raw)
		return sealed, h.sealer.KeyID(), err
	}
}

// discoverAccount (legacy; superseded by internal/gateway/ingress).
func (h *Handler) discoverAccount(c *gin.Context) {
	var in pg.AccountDiscovery
	if bindOnboarding(c, 64<<10, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	if in.Key != "" && h.sealer == nil {
		problem(c, domain.ErrUnavailable)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).DiscoverAccount(c.Request.Context(), in, h.keyCheck.MACKey, h.keyCheck.Discover, h.sealProviderKey(in.Key), h.keyCheck.Stored)
	if err != nil {
		problem(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, out)
}

// onboardAccount (legacy; superseded by internal/gateway/ingress).
func (h *Handler) onboardAccount(c *gin.Context) {
	var in pg.AccountOnboarding
	if bindOnboarding(c, 64<<10, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	out, err := h.store(identityhttp.Principal(c)).OnboardAccount(c.Request.Context(), in, h.keyCheck.MACKey)
	if err != nil {
		problem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// RotateAccountInput supplies the replacement key for an existing account.
type RotateAccountInput struct {
	PreviousCredential uuid.UUID `json:"previous_credential"`
	Key                string    `json:"key"`
}

// rotateSupplierAccount (legacy; superseded by internal/gateway/ingress).
func (h *Handler) rotateSupplierAccount(c *gin.Context) {
	var in RotateAccountInput
	id, err := uuid.Parse(c.Param("id"))
	if err != nil || bindOnboarding(c, 16<<10, &in) != nil {
		problem(c, domain.ErrInvalid)
		return
	}
	if h.sealer == nil {
		problem(c, domain.ErrUnavailable)
		return
	}
	err = h.store(identityhttp.Principal(c)).RotateAccount(c.Request.Context(), id, in.PreviousCredential, in.Key, h.keyCheck.MACKey, h.keyCheck.Discover, h.sealProviderKey(in.Key))
	if err != nil {
		problem(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}
