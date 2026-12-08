package http

import (
	"encoding/base64"
	"net/http"
	"net/url"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// CanvasInvitationRequest takes only the destination email. The route owns the canvas.
type CanvasInvitationRequest struct {
	Email string `json:"email"`
}

// CanvasInvitationFlow identifies one browser-tab invitation flow.
type CanvasInvitationFlow struct {
	ID uuid.UUID `json:"id"`
}

// @Summary Create a canvas team invitation
// @Tags identity
// @ID createCanvasInvitation
// @Accept json
// @Produce json
// @Param id path string true "Canvas UUID"
// @Param Idempotency-Key header string true "Request UUID"
// @Param request body CanvasInvitationRequest true "Recipient"
// @Success 201 {object} application.CanvasInvitationLink
// @Router /api/canvases/{id}/invitations [post]
func (h *InvitationHandler) createCanvasInvitation(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	id, ok := httpapi.PathUUID(c, "id")
	if !ok {
		return
	}
	key, err := uuid.Parse(c.GetHeader("Idempotency-Key"))
	if err != nil {
		httpapi.WriteProblem(c, 422, "invalid_idempotency_key", nil)
		return
	}
	var in CanvasInvitationRequest
	if !httpapi.Decode(c, &in) {
		return
	}
	invitation, token, err := h.service.CreateCanvasInvitation(c.Request.Context(), Principal(c), key, id, in.Email)
	h.writeCanvasInvitationLink(c, http.StatusCreated, invitation, token, err)
}

// @Summary Read the original link of a pending canvas invitation
// @Tags identity
// @ID readCanvasInvitationLink
// @Produce json
// @Param id path string true "Canvas UUID"
// @Param iid path string true "Invitation UUID"
// @Success 200 {object} application.CanvasInvitationLink
// @Router /api/canvases/{id}/invitations/{iid}/link [post]
func (h *InvitationHandler) readCanvasInvitationLink(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	id, ok := httpapi.PathUUID(c, "id")
	if !ok {
		return
	}
	invitationID, ok := httpapi.PathUUID(c, "iid")
	if !ok {
		return
	}
	invitation, token, err := h.service.ReadCanvasInvitationLink(c.Request.Context(), Principal(c), id, invitationID)
	h.writeCanvasInvitationLink(c, http.StatusOK, invitation, token, err)
}

func (h *InvitationHandler) writeCanvasInvitationLink(c *gin.Context, status int, i application.Invitation, token string, err error) {
	if err != nil {
		invitationProblem(c, err)
		return
	}
	fragment := url.Values{"token": {token}}.Encode()
	c.JSON(status, application.CanvasInvitationLink{ID: i.ID, ExpiresAt: i.ExpiresAt, URL: strings.TrimRight(h.origin, "/") + "/invitations#" + fragment})
}

// @Summary Accept a canvas invitation and resolve its original destination
// @Tags identity
// @ID acceptCanvasInvitation
// @Accept json
// @Produce json
// @Param request body InvitationTokenRequest true "Invitation proof"
// @Success 200 {object} application.CanvasInvitationAcceptance
// @Router /api/canvas-invitations/accept [post]
func (h *InvitationHandler) acceptCanvasInvitation(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	var in InvitationTokenRequest
	if !httpapi.Decode(c, &in) {
		return
	}
	out, err := h.service.AcceptCanvasInvitation(c.Request.Context(), Principal(c), in.Token)
	if err != nil {
		invitationProblem(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// @Summary Begin an invitation continuation for one browser tab
// @Tags identity
// @ID startCanvasInvitationFlow
// @Accept json
// @Produce json
// @Param request body InvitationTokenRequest true "Invitation proof"
// @Success 201 {object} CanvasInvitationFlow
// @Router /api/invitations/continuation [post]
func (h *InvitationHandler) startCanvasInvitationFlow(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	var in InvitationTokenRequest
	if !httpapi.Decode(c, &in) {
		return
	}
	id := uuid.New()
	value, err := h.service.SealCanvasInvitationFlow(c.Request.Context(), id, in.Token)
	if err != nil {
		invitationProblem(c, err)
		return
	}
	http.SetCookie(c.Writer, &http.Cookie{
		Name: "glowloom_invitation_flow", Value: base64.RawURLEncoding.EncodeToString(value),
		Path: "/api/invitations/continuation/" + id.String(), HttpOnly: true,
		Secure: strings.HasPrefix(h.origin, "https://"), SameSite: http.SameSiteLaxMode, MaxAge: 1800,
	})
	c.JSON(http.StatusCreated, CanvasInvitationFlow{ID: id})
}

// @Summary Resume a canvas invitation after authentication
// @Tags identity
// @ID resumeCanvasInvitationFlow
// @Produce json
// @Param flow path string true "Flow UUID"
// @Success 200 {object} InvitationTokenRequest
// @Router /api/invitations/continuation/{flow} [post]
func (h *InvitationHandler) resumeCanvasInvitationFlow(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	id, ok := httpapi.PathUUID(c, "flow")
	if !ok {
		return
	}
	encoded, err := c.Cookie("glowloom_invitation_flow")
	if err != nil || len(encoded) > 300 {
		invitationProblem(c, application.ErrProofInvalid)
		return
	}
	payload, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		invitationProblem(c, application.ErrProofInvalid)
		return
	}
	token, err := h.service.OpenCanvasInvitationFlow(id, payload)
	if err != nil {
		invitationProblem(c, err)
		return
	}
	c.JSON(http.StatusOK, InvitationTokenRequest{Token: token})
}
