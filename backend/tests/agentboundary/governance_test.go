package agentboundary_test

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Exercise governance from the Go listener with no Agent origin or service key.
// The read must survive an Agent outage and keep project and author isolation.
func reviewApproval(t *testing.T, reader app.GovernanceReader, actor identity.Principal, project uuid.UUID, run string, proposal string, acceptance string, held, spent int64) {
	t.Helper()
	router := gin.New()
	principal := actor
	group := router.Group("/api", func(c *gin.Context) { c.Set("principal", principal) })
	agenthttp.RegisterAdminGovernance(group, "", "", reader)
	read := func(status int) []byte {
		t.Helper()
		w := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/platform/agent-governance/hitl/reviews/"+run+"?projectId="+project.String(), nil)
		router.ServeHTTP(w, req)
		require.Equal(t, status, w.Code, w.Body.String())
		return w.Body.Bytes()
	}
	principal.PlatformRole = "creator"
	read(http.StatusForbidden)
	principal.PlatformRole = "platform_admin"
	principal.ID = uuid.New()
	read(http.StatusNotFound)
	principal.ID = actor.ID
	var review app.RunReview
	deadline := time.Now().Add(5 * time.Second)
	for {
		raw := read(http.StatusOK)
		require.NotContains(t, string(raw), "candidate_hash")
		require.NotContains(t, string(raw), "procurement")
		decode(t, raw, &review)
		if len(review.Decisions) == 1 && review.Decisions[0].Delivery == "applied" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("decision did not reach agent: %+v", review.Decisions)
		}
		time.Sleep(50 * time.Millisecond)
	}
	require.Equal(t, run, review.RunID.String())
	d := review.Decisions[0]
	require.NotNil(t, d.ExecutionRevision)
	require.NotNil(t, d.ProposalID)
	require.Equal(t, proposal, d.ProposalID.String())
	require.Equal(t, "approve", d.Action)
	require.Equal(t, acceptance, d.Confirmation)
	require.NotNil(t, review.Cost)
	require.Equal(t, held, review.Cost.PendingMicros)
	require.Equal(t, spent, review.Cost.SettledMicros)
}
