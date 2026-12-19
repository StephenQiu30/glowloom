package postgres

import (
	"math"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// Versions belong to accepted content, not layout changes or candidate evaluation.
// Effects include these increments so replay and undo can reconstruct any base.
func advanceContentVersions(before domain.Document, after *domain.Document) error {
	previous := make(map[uuid.UUID]domain.Node, len(before.Nodes))
	for _, node := range before.Nodes {
		previous[node.ID] = node
	}
	for i := range after.Nodes {
		node := &after.Nodes[i]
		prior, exists := previous[node.ID]
		if !exists {
			// A trusted undo may restore a former entity. Its content identity
			// must advance as well instead of reusing a historical version.
			if node.ContentVersion == math.MaxInt64 {
				return &domain.OperationError{Code: "content_version_limit"}
			}
			node.ContentVersion++
			continue
		}
		same, err := domain.SameNodeContent(prior, *node)
		if err != nil {
			return err
		}
		node.ContentVersion = prior.ContentVersion
		if !same {
			if node.ContentVersion == math.MaxInt64 {
				return &domain.OperationError{Code: "content_version_limit"}
			}
			node.ContentVersion++
		}
	}
	return nil
}
