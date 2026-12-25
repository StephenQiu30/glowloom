package gatewayfixture

import (
	"context"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

type directCreationAdmission struct{ creation aigateway.Creation }

func (a directCreationAdmission) AdmitDirectCreation(ctx context.Context, request *agentpb.DirectCreationRequest) (*agentpb.DirectCreationResponse, error) {
	return a.creation.ExecuteDirectCreation(ctx, request)
}

// WithDirectCreationAdmission uses the authoritative callback in tests that
// exercise Go HTTP and persistence without starting the Agent process.
func WithDirectCreationAdmission(c aigateway.Creation) aigateway.Creation {
	c.DirectAdmission = directCreationAdmission{creation: c}
	return c
}
