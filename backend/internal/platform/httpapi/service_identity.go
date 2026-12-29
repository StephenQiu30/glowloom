package httpapi

import (
	"crypto/subtle"

	"github.com/gin-gonic/gin"
)

// ServiceIdentity checks both the direction-specific bearer and its audience.
// Duplicate headers are rejected to avoid different intermediary interpretations.
func ServiceIdentity(c *gin.Context, token, audience string) bool {
	return len(token) >= 32 && audience != "" && len(c.Request.Header.Values("Authorization")) == 1 && len(c.Request.Header.Values("X-Agent-Audience")) == 1 && subtle.ConstantTimeCompare([]byte(c.GetHeader("Authorization")), []byte("Bearer "+token)) == 1 && c.GetHeader("X-Agent-Audience") == audience
}
