package application

import (
	"context"

	"github.com/google/uuid"
)

// ParsingQuality counts the current draft and the latest state of each import.
// Missing character bindings are review hints, never inferred occurrences.
type ParsingQuality struct {
	ProjectID       uuid.UUID        `json:"projectId" binding:"required"`
	Revision        int64            `json:"revision" binding:"required"`
	VersionID       *uuid.UUID       `json:"versionId,omitempty"`
	Unprocessed     int              `json:"unprocessed" binding:"required"`
	Candidates      int              `json:"candidates" binding:"required"`
	Confirmed       int              `json:"confirmed" binding:"required"`
	Scenes          int64            `json:"scenes" binding:"required"`
	UnassignedLines int64            `json:"unassignedLines" binding:"required"`
	UnboundSpeakers int64            `json:"unboundSpeakers" binding:"required"`
	FailedImports   int64            `json:"failedImports" binding:"required"`
	PartialImports  int64            `json:"partialImports" binding:"required"`
	FailureCounts   map[string]int64 `json:"failureCounts" binding:"required"`
}

// QualityReader exposes source counts only after checking the authenticated project.
type QualityReader interface {
	ParsingQuality(context.Context, Actor, uuid.UUID) (ParsingQuality, error)
}
