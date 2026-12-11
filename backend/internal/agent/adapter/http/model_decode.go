package http

import (
	"github.com/gin-gonic/gin"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// decodeModel reserves a larger, still bounded internal transcript envelope.
// Public JSON and all tool/control inputs retain the ordinary 1MiB limit.
func decodeModel(c *gin.Context, out any) bool {
	return httpapi.DecodeLimit(c, out, domain.MaxModelRequestBytes)
}

func decodeConversation(c *gin.Context, out any) bool { return httpapi.DecodeLimit(c, out, 2<<20) }
