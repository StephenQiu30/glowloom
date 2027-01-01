package application

import (
	"context"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// OccurrenceReader reads current data only, never from a caller-supplied project snapshot.
type OccurrenceReader interface {
	Occurrences(context.Context, Actor, uuid.UUID, OccurrenceQuery) (OccurrencePage, error)
}

// OccurrenceOwner reserves all review writes for a currently authorized editor.
type OccurrenceOwner interface {
	OccurrenceReader
	SceneSheet(context.Context, Actor, uuid.UUID, uuid.UUID, uuid.UUID) (ReviewSheet, error)
	DecideScene(context.Context, Actor, uuid.UUID, ReviewCommand) (ReviewReceipt, error)
}

// ReviewCommand binds the whole decision to the revision displayed by the editor.
type ReviewCommand struct {
	Key              uuid.UUID            `json:"request_key"`
	StructureID      uuid.UUID            `json:"structure_id"`
	SceneKey         uuid.UUID            `json:"scene_key"`
	ExpectedRevision string               `json:"expected_revision"`
	Decision         domain.SceneDecision `json:"decision"`
}

// ReviewReceipt is immutable even after a later correction or edition.
type ReviewReceipt struct {
	StructureID uuid.UUID `json:"structure_id"`
	SceneKey    uuid.UUID `json:"scene_key"`
	Revision    int64     `json:"review_revision"`
	ActorID     uuid.UUID `json:"actor_id"`
	CreatedAt   time.Time `json:"created_at"`
}

// ScenePosition identifies a scene in one immutable structure. Scene keys are
// scoped to that structure, never to a label or a displayed episode number.
type ScenePosition struct {
	EpisodeID      uuid.UUID `json:"episode_id"`
	EpisodeNo      int       `json:"episode_no"`
	Title          string    `json:"episode_title"`
	SceneKey       uuid.UUID `json:"scene_key"`
	SceneNo        int       `json:"scene_no"`
	Heading        string    `json:"heading"`
	StructureID    uuid.UUID `json:"structure_id"`
	VersionNo      int64     `json:"structure_version"`
	SourceHash     string    `json:"source_hash"`
	Status         string    `json:"status"`
	Reason         string    `json:"reason,omitempty"`
	ReviewRevision int64     `json:"review_revision"`
	Inherited      bool      `json:"inherited"`
}

// ReviewSheet provides the full input inventory even when no model is available.
type ReviewSheet struct {
	Suggestions []domain.OccurrenceDecision `json:"suggestions,omitempty"`
	Position    ScenePosition               `json:"position"`
	VersionID   uuid.UUID                   `json:"script_version_id"`
	Revision    string                      `json:"revision"`
	Parser      string                      `json:"parser"`
	Lines       []domain.SceneLine          `json:"lines"`
	Gaps        []domain.UnassignedLine     `json:"unassigned"`
	Subjects    []domain.SceneSubject       `json:"subjects"`
	Hits        []domain.SceneMatch         `json:"matches"`
	Decision    domain.SceneDecision        `json:"decision"`
	Last        *ReviewReceipt              `json:"last,omitempty"`
}

// ReviewEpisode records an authoritative member even if it lacks a confirmed structure.
type ReviewEpisode struct {
	Raw       []StoryLine
	Head      domain.Episode
	Structure *domain.EpisodeStructure
}

// SceneReview is the latest stored revision for a scene in the episode lineage.
type SceneReview struct {
	Receipt     ReviewReceipt
	ContextHash string
	Parser      string
	VersionNo   int64
	Decision    domain.SceneDecision
}

// ReviewLocation is independent of mutable names.
type ReviewLocation struct{ Episode, Scene uuid.UUID }

// ReviewBook is built by the store inside one authorized transaction.
type ReviewBook struct {
	VersionID uuid.UUID
	Revision  string
	Index     domain.SubjectIndex
	Subjects  []domain.SceneSubject
	Episodes  []ReviewEpisode
	Decisions map[ReviewLocation]SceneReview
}

func (b *ReviewBook) current(ep ReviewEpisode, scene domain.StructureScene) (ScenePosition, domain.SceneDecision, *ReviewReceipt) {
	head, s := ep.Head, ep.Structure
	pos := ScenePosition{EpisodeID: head.ID, Title: head.Title, EpisodeNo: head.SeqNo, StructureID: s.ID, VersionNo: s.VersionNo, SourceHash: s.SourceHash, SceneKey: scene.Key, SceneNo: scene.SeqNo, Heading: scene.Heading, Status: "unprocessed"}
	blank := domain.SceneDecision{Status: "pending", Facts: []domain.OccurrenceDecision{}, Reviewed: []uuid.UUID{}}
	rev, exists := b.Decisions[ReviewLocation{head.ID, scene.Key}]
	if !exists {
		return pos, blank, nil
	}
	pos.ReviewRevision = rev.Receipt.Revision
	if rev.Parser != domain.ReviewParser || rev.VersionNo > s.VersionNo || rev.VersionNo < s.VersionNo-1 ||
		rev.ContextHash != b.Index.ReviewContext(scene, rev.Decision) || b.Index.ValidateSceneDecision(scene, rev.Decision) != nil {
		pos.Status, pos.Reason = "pending", "context_changed"
		return pos, blank, &rev.Receipt
	}
	pos.Inherited = rev.Receipt.StructureID != s.ID
	pos.Status, pos.Reason = rev.Decision.Status, rev.Decision.Reason
	return pos, rev.Decision, &rev.Receipt
}

// Locate rejects stale or ambiguous coordinates even when old structures are retained.
func (b *ReviewBook) Locate(structure, key uuid.UUID) (ReviewEpisode, domain.StructureScene, error) {
	for _, ep := range b.Episodes {
		if ep.Structure == nil || ep.Structure.ID != structure {
			continue
		}
		for _, scene := range ep.Structure.Document.Scenes {
			if scene.Key == key {
				return ep, scene, nil
			}
		}
	}
	return ReviewEpisode{}, domain.StructureScene{}, ErrNotFound
}

// Sheet exposes candidates separately from adopted decisions and rejected guesses.
func (b *ReviewBook) Sheet(structure, key uuid.UUID) (ReviewSheet, error) {
	ep, scene, err := b.Locate(structure, key)
	if err != nil {
		return ReviewSheet{}, err
	}
	pos, d, last := b.current(ep, scene)
	result := ReviewSheet{Position: pos, VersionID: b.VersionID, Revision: b.Revision, Parser: domain.ReviewParser, Lines: domain.SceneLines(scene), Gaps: ep.Structure.Document.Unassigned,
		Subjects: b.Subjects, Hits: []domain.SceneMatch{}, Decision: d, Last: last}
	context := ep.storyContext(scene.Key)
	result.Suggestions = b.Index.SuggestionsAfter(result.Lines, d, domain.SceneLine{}, &context)
	for _, line := range result.Lines {
		result.Hits = append(result.Hits, b.Index.Matches(line)...)
	}
	return result, nil
}
