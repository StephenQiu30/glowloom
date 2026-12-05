package runtimeclient

import (
	"context"
	"errors"

	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/agent"
)

// RunProjectEvidenceShadowPage waits for one Agent-owned Temporal activity page.
func (c *RuntimeClient) RunProjectEvidenceShadowPage(ctx context.Context, lease *agentpb.ProjectEvidenceIndexLease) (*agentpb.ProjectEvidenceShadowPageResult, error) {
	if c.grpc == nil {
		return nil, errors.New("project evidence requires the Agent gRPC transport")
	}
	conn, err := c.grpc.dial()
	if err != nil {
		return nil, err
	}
	defer func() { _ = conn.Close() }()
	return agentpb.NewAgentRuntimeClient(conn).RunProjectEvidenceShadowPage(c.grpc.outgoingContext(ctx), lease)
}

// CleanupProjectEvidenceVectors requests a deletion from the fixed Agent collection.
func (c *RuntimeClient) CleanupProjectEvidenceVectors(ctx context.Context, req *agentpb.CleanupProjectEvidenceVectorsRequest) error {
	if c.grpc == nil {
		return errors.New("project evidence requires the Agent gRPC transport")
	}
	conn, err := c.grpc.dial()
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()
	_, err = agentpb.NewAgentRuntimeClient(conn).CleanupProjectEvidenceVectors(c.grpc.outgoingContext(ctx), req)
	return err
}
