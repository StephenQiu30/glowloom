// Package http exposes authenticated billing read models.
package http

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// WalletReader reads only the payer selected by the authenticated scope.
type WalletReader func(context.Context, identityapp.Principal, *uuid.UUID, int) (application.WalletView, error)

// WalletReadLimiter controls authenticated balance and history reads.
type WalletReadLimiter interface {
	AllowWalletRead(context.Context, string, uuid.UUID, string, time.Time) (time.Duration, error)
}

// WalletHandler serves account balances and ledger pages.
type WalletHandler struct {
	activity func(context.Context, identityapp.Principal, int) (application.PersonalCreditActivity, error)
	read     WalletReader
	limiter  WalletReadLimiter
}

// NewWalletHandler injects the transaction-scoped reader.
func NewWalletHandler(read WalletReader, activity func(context.Context, identityapp.Principal, int) (application.PersonalCreditActivity, error), limiters ...WalletReadLimiter) *WalletHandler {
	handler := &WalletHandler{read: read, activity: activity}
	if len(limiters) > 0 {
		handler.limiter = limiters[0]
	}
	return handler
}

// Register mounts the read endpoint after creation-scope authorization.
func (h *WalletHandler) Register(group *gin.RouterGroup) {
	group.GET("/billing/wallet", h.Read)
	group.GET("/billing/personal-activity", h.PersonalActivity)
}

// Read serves the authorized scope's wallet.
// @Summary 创作空间积分钱包
// @ID getCreditWallet
// @Tags billing
// @Produce json
// @Param limit query int false "每页数量，默认20" minimum(1) maximum(100)
// @Param cursor query string false "上一页的游标"
// @Success 200 {object} application.WalletView
// @Router /api/billing/wallet [get]
func (h *WalletHandler) Read(c *gin.Context) {
	limit, err := strconv.Atoi(c.DefaultQuery("limit", "20"))
	if err != nil || limit < 1 || limit > 100 {
		httpapi.WriteProblem(c, http.StatusUnprocessableEntity, "invalid_request", nil)
		return
	}
	var cursor *uuid.UUID
	if raw := c.Query("cursor"); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil || id == uuid.Nil || id.String() != raw {
			httpapi.WriteProblem(c, 422, "invalid_cursor", nil)
			return
		}
		cursor = &id
	}
	if !h.allowRead(c) {
		return
	}
	result, err := h.read(c.Request.Context(), identityhttp.Principal(c), cursor, limit)
	writeWalletResult(c, result, err)
}

// PersonalActivity reads only the authenticated owner's calendar.
// @Summary 个人空间积分消耗日历
// @ID getPersonalCreditActivity
// @Tags billing
// @Produce json
// @Param year query int false "北京时间的自然年，默认本年"
// @Success 200 {object} application.PersonalCreditActivity
// @Router /api/billing/personal-activity [get]
func (h *WalletHandler) PersonalActivity(c *gin.Context) {
	year := 0
	if raw, exists := c.GetQuery("year"); exists {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 9999 {
			httpapi.WriteProblem(c, 422, "invalid_request", nil)
			return
		}
		year = value
	}
	if !h.allowRead(c) {
		return
	}
	result, err := h.activity(c.Request.Context(), identityhttp.Principal(c), year)
	writeWalletResult(c, result, err)
}

func (h *WalletHandler) allowRead(c *gin.Context) bool {
	actor := identityhttp.Principal(c)
	if h.limiter != nil {
		wait, err := h.limiter.AllowWalletRead(c.Request.Context(), actor.ID.String(), actor.ScopeID, c.ClientIP(), time.Now().UTC())
		if err != nil {
			httpapi.LogDependencyError(c, err)
			httpapi.WriteProblem(c, http.StatusServiceUnavailable, "dependency_unavailable", nil)
			return false
		}
		if wait > 0 {
			seconds := int(math.Ceil(wait.Seconds()))
			if seconds < 1 {
				seconds = 1
			}
			c.Header("Retry-After", strconv.Itoa(seconds))
			httpapi.WriteProblem(c, http.StatusTooManyRequests, "credit_rate_limited", nil)
			return false
		}
	}
	return true
}

func writeWalletResult(c *gin.Context, result any, err error) {
	switch {
	case errors.Is(err, identityapp.ErrForbidden):
		httpapi.WriteProblem(c, 404, "not_found", nil)
	case errors.Is(err, identityapp.ErrSessionInvalid):
		httpapi.WriteProblem(c, 401, "session_invalid", nil)
	case err != nil:
		httpapi.LogDependencyError(c, err)
		httpapi.WriteProblem(c, 503, "dependency_unavailable", nil)
	default:
		c.JSON(200, result)
	}
}
