package http

import (
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// ProfileShareHandler issues owner links and resolves public profile information.
type ProfileShareHandler struct {
	shares *application.ProfileShares
	origin string
}

// NewProfileShareHandler uses the configured public origin for absolute share links.
func NewProfileShareHandler(shares *application.ProfileShares, origin string) *ProfileShareHandler {
	return &ProfileShareHandler{shares: shares, origin: strings.TrimRight(origin, "/")}
}

// ProfileShareLink contains the URL an owner can copy or encode as a QR code.
type ProfileShareLink struct {
	URL string `json:"url" binding:"required"`
}

// Link returns the stable link of the authenticated caller.
// @Summary Get my profile share link
// @ID getMyProfileShareLink
// @Tags identity
// @Produce json
// @Success 200 {object} ProfileShareLink
// @Router /api/me/profile-share [get]
func (h *ProfileShareHandler) Link(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	c.JSON(http.StatusOK, ProfileShareLink{URL: h.origin + "/p/" + h.shares.Token(Principal(c).ID)})
}

// Read resolves an owner-issued profile share link for a visitor.
// @Summary Read a shared profile
// @ID getSharedProfile
// @Tags identity
// @Produce json
// @Param token path string true "Share token"
// @Success 200 {object} application.PublicProfile
// @Failure 404 {object} httpapi.Problem
// @Router /api/shared-profiles/{token} [get]
func (h *ProfileShareHandler) Read(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	profile, err := h.shares.Resolve(c.Request.Context(), c.Param("token"))
	if errors.Is(err, domain.ErrUserNotFound) {
		httpapi.WriteProblem(c, http.StatusNotFound, "not_found", nil)
		return
	}
	if err != nil {
		httpapi.WriteProblem(c, http.StatusServiceUnavailable, "dependency_unavailable", nil)
		return
	}
	c.JSON(http.StatusOK, profile)
}
