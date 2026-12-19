package domain

import "github.com/google/uuid"

func timelineTargets(doc Document) map[uuid.UUID]*TimelineConfig {
	targets := make(map[uuid.UUID]*TimelineConfig)
	for i := range doc.Nodes {
		if timeline := doc.Nodes[i].Config.Timeline; timeline != nil {
			targets[doc.Nodes[i].ID] = timeline
		}
	}
	return targets
}

func timelineReferences(timeline *TimelineConfig, source uuid.UUID) bool {
	for _, clip := range timeline.Clips {
		if clip.NodeID != nil && *clip.NodeID == source {
			return true
		}
	}
	return false
}

// Native timeline annotations visualize a clip's live canvas dependency.
// Imported clips without annotations remain valid legacy input.
func validTimelineRelations(doc Document) bool {
	if len(doc.Edges) == 0 {
		return true
	}
	targets := timelineTargets(doc)
	if len(targets) == 0 {
		return true
	}
	for _, edge := range doc.Edges {
		if len(edge.Binding) != 0 {
			continue
		}
		if timeline := targets[edge.TargetNodeID]; timeline != nil && !timelineReferences(timeline, edge.SourceNodeID) {
			return false
		}
	}
	return true
}

// Disconnecting a visual relation must also detach the input in the same candidate.
func validateTimelineRelationChanges(before, after Document) error {
	if len(before.Edges) == 0 && len(after.Edges) == 0 {
		return nil
	}
	targets := timelineTargets(after)
	if len(targets) == 0 {
		return nil
	}
	// Bound editor connections are checked separately. Index only native
	// annotations whose target still has a timeline.
	type relation struct{ source, target uuid.UUID }
	previous := make(map[relation]bool)
	for _, edge := range before.Edges {
		if len(edge.Binding) == 0 && targets[edge.TargetNodeID] != nil {
			previous[relation{edge.SourceNodeID, edge.TargetNodeID}] = false
		}
	}
	added := make(map[uuid.UUID]int)
	for _, edge := range after.Edges {
		if len(edge.Binding) != 0 || targets[edge.TargetNodeID] == nil {
			continue
		}
		key := relation{edge.SourceNodeID, edge.TargetNodeID}
		if _, exists := previous[key]; exists {
			previous[key] = true
			continue
		}
		added[edge.TargetNodeID]++
		if added[edge.TargetNodeID] > 50 {
			return ErrInvalidCommand
		}
	}
	if len(previous) == 0 {
		return nil
	}
	old := timelineTargets(before)
	for key, retained := range previous {
		if !retained && old[key.target] != nil && timelineReferences(targets[key.target], key.source) {
			return ErrInvalidCommand
		}
	}
	return nil
}

// ValidateTimelineSourceDuration checks a linked clip against authorized media metadata.
func ValidateTimelineSourceDuration(clip TimelineClip, durationMS *int32) error {
	if clip.Kind != "video" && clip.Kind != "audio" {
		return nil
	}
	if durationMS == nil || *durationMS < 100 || clip.SourceDurationMS == nil || *clip.SourceDurationMS != int64(*durationMS) || clip.SourceStartMS < 0 || clip.DurationMS < 100 || clip.SourceStartMS+clip.DurationMS > int64(*durationMS) {
		return ErrInvalidCommand
	}
	return nil
}
