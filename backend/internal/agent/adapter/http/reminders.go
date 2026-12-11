package http

import (
	"context"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

type reminderSettingsStore interface {
	ReminderSettings(context.Context, uuid.UUID) (domain.ReminderSettings, error)
	SaveReminderSettings(context.Context, uuid.UUID, domain.ReminderSettings) (domain.ReminderSettings, error)
}

type reminderSettingsHandler struct{ store reminderSettingsStore }

// RegisterReminderSettings exposes the current account's reminder preferences.
func RegisterReminderSettings(group *gin.RouterGroup, store reminderSettingsStore) {
	handler := reminderSettingsHandler{store: store}
	group.GET("/me/agent/reminder-settings", handler.read)
	group.PUT("/me/agent/reminder-settings", handler.save)
}

// read returns the current account's reminder settings.
// @Summary 读取 Agent 积分提醒设置
// @ID getAgentReminderSettings
// @Tags Agent
// @Produce json
// @Success 200 {object} domain.ReminderSettings
// @Router /api/me/agent/reminder-settings [get]
func (h reminderSettingsHandler) read(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	actor := identityhttp.Principal(c)
	if actor.ID == uuid.Nil {
		send(c, nil, identity.ErrForbidden)
		return
	}
	settings, err := h.store.ReminderSettings(c.Request.Context(), actor.ID)
	send(c, settings, err)
}

// ReminderSettingsUpdate replaces the account's preferences at the expected revision.
type ReminderSettingsUpdate struct {
	ReferenceVideo  *bool  `json:"reference_video" binding:"required"`
	ModelChange     *bool  `json:"model_change" binding:"required"`
	CreditMode      string `json:"credit_mode" binding:"required"`
	CreditThreshold int32  `json:"credit_threshold" binding:"required"`
	Revision        *int64 `json:"revision" binding:"required"`
}

// save replaces preferences at the expected account revision.
// @Summary 保存 Agent 积分提醒设置
// @ID saveAgentReminderSettings
// @Tags Agent
// @Accept json
// @Produce json
// @Param body body ReminderSettingsUpdate true "提醒设置"
// @Success 200 {object} domain.ReminderSettings
// @Router /api/me/agent/reminder-settings [put]
func (h reminderSettingsHandler) save(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	actor := identityhttp.Principal(c)
	if actor.ID == uuid.Nil {
		send(c, nil, identity.ErrForbidden)
		return
	}
	var update ReminderSettingsUpdate
	if !httpapi.DecodeLimit(c, &update, 4096) {
		return
	}
	if update.ReferenceVideo == nil || update.ModelChange == nil || update.Revision == nil {
		send(c, nil, domain.ErrInvalid)
		return
	}
	settings, err := h.store.SaveReminderSettings(c.Request.Context(), actor.ID, domain.ReminderSettings{
		ReferenceVideo: *update.ReferenceVideo, ModelChange: *update.ModelChange,
		CreditMode: update.CreditMode, CreditThreshold: update.CreditThreshold, Revision: *update.Revision,
	})
	send(c, settings, err)
}
