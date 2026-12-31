package application

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// InventoryPreview is a read-only list of source lines, not an editable copy of
// an earlier manuscript. The author confirms all classifications together.
type InventoryPreview struct {
	Characters      []domain.SceneSubject `json:"characters"`
	VersionID       uuid.UUID             `json:"script_version_id"`
	Revision        int64                 `json:"script_revision"`
	EpisodeID       uuid.UUID             `json:"episode_id"`
	Title           string                `json:"title"`
	EpisodeRevision int64                 `json:"episode_revision"`
	BaseVersion     int64                 `json:"structure_version"`
	SourceHash      string                `json:"source_hash"`
	Lines           []domain.SourceLine   `json:"lines"`
	RequiresAck     bool                  `json:"requires_ack"`
}

// InventoryCommand contains no free text or caller-selected source ranges.
type InventoryCommand struct {
	Key             uuid.UUID           `json:"request_key"`
	VersionID       uuid.UUID           `json:"script_version_id"`
	Revision        int64               `json:"script_revision"`
	EpisodeID       uuid.UUID           `json:"episode_id"`
	EpisodeRevision int64               `json:"episode_revision"`
	BaseVersion     int64               `json:"structure_version"`
	SourceHash      string              `json:"source_hash"`
	Choices         []domain.LineChoice `json:"choices"`
	AckInvalidate   bool                `json:"ack_invalidate"`
}

// InventoryStore checks the original request and publishes save + confirm atomically.
type InventoryStore interface {
	InventoryCharacters(context.Context, Actor, uuid.UUID) ([]domain.SceneSubject, error)
	ReplayInventory(context.Context, Actor, uuid.UUID, InventoryCommand, string) (*StructureReceipt, error)
	PublishInventory(context.Context, Actor, uuid.UUID, InventoryCommand, string, domain.StructureDocument, time.Time) (StructureReceipt, error)
}

// InventoryService resolves immutable text before opening the write transaction.
type InventoryService struct {
	sources  *SourceService
	episodes *EpisodeService
	history  *HistoryService
	store    InventoryStore
}

// NewInventoryService shares the authenticated script source and history ports.
func NewInventoryService(sources *SourceService, episodes *EpisodeService, history *HistoryService, store InventoryStore) *InventoryService {
	return &InventoryService{sources, episodes, history, store}
}

// Preview uses the adopted split only, verifies the canonical source, and
// refuses to overwrite a structure containing independent user changes.
func (s *InventoryService) Preview(ctx context.Context, a Actor, p, id uuid.UUID) (InventoryPreview, error) {
	var out InventoryPreview
	if s == nil || s.store == nil {
		return out, ErrUnavailable
	}
	view, err := s.sources.Workspace(ctx, a, p)
	if err != nil {
		return out, err
	}
	if view.State.AdoptedVersionID == nil {
		return out, ErrNotFound
	}
	version := *view.State.AdoptedVersionID
	episodes, err := s.episodes.Episodes(ctx, a, p, version)
	if err != nil {
		return out, err
	}
	i := slices.IndexFunc(episodes.Episodes, func(e domain.Episode) bool { return e.ID == id })
	if i < 0 {
		return out, ErrNotFound
	}
	ep := episodes.Episodes[i]
	text, err := s.sources.VersionText(ctx, a, p, version)
	if err != nil {
		return out, err
	}
	hash := domain.ContentSHA([]byte(text))
	var lines []domain.SourceLine
	if cache, ok := s.store.(interface {
		AnalyzedLines(context.Context, Actor, domain.Episode, string, string) ([]domain.SourceLine, error)
	}); ok {
		lines, err = cache.AnalyzedLines(ctx, a, ep, hash, text)
	}
	if err == nil && (lines == nil || (ep.CurrentStructureID == nil && domain.HasJoinedTimeCard(lines))) {
		lines, err = domain.EpisodeLines(ep, text)
	}
	if err != nil {
		return out, err
	}
	out = InventoryPreview{VersionID: version, Revision: view.State.Revision, EpisodeID: id, Title: ep.Title, EpisodeRevision: ep.Revision, SourceHash: hash, Lines: lines,
		RequiresAck: ep.ConfirmedStructureID != nil || slices.Contains(episodes.LockedEpisodeIDs, id)}
	if ep.CurrentStructureID != nil {
		prev, e := s.history.Structure(ctx, a, id, 0)
		if e != nil {
			return InventoryPreview{}, e
		}
		if prev.ID != *ep.CurrentStructureID || !domain.RestoreLineChoices(ep, lines, prev.Document) {
			return InventoryPreview{}, ErrConflict
		}
		out.BaseVersion = prev.VersionNo
	}
	if len(out.Lines) > 0 && domain.IsEpisodeHeading(out.Lines[0].Text) {
		out.Lines = out.Lines[1:]
	}
	if len(out.Lines) == 0 {
		return InventoryPreview{}, domain.ErrInvalidStructure
	}
	out.Characters, err = s.store.InventoryCharacters(ctx, a, p)
	if err != nil {
		return InventoryPreview{}, err
	}
	index, err := domain.IndexSubjects(out.Characters)
	if err != nil {
		return InventoryPreview{}, err
	}
	index.SuggestSpeakers(out.Lines)
	return out, nil
}

// Confirm validates the exact reviewed order. A replay never needs to reread
// private text, even if the source was replaced after commit.
func (s *InventoryService) Confirm(ctx context.Context, a Actor, p uuid.UUID, c InventoryCommand) (StructureReceipt, error) {
	var out StructureReceipt
	if s == nil || s.store == nil {
		return out, ErrUnavailable
	}
	if c.Key == uuid.Nil || c.EpisodeID == uuid.Nil || c.VersionID == uuid.Nil || c.EpisodeRevision < 1 || c.Revision < 1 || c.BaseVersion < 0 || len(c.SourceHash) != 64 || len(c.Choices) == 0 {
		return out, domain.ErrInvalidStructure
	}
	data, err := json.Marshal(c)
	if err != nil {
		return out, err
	}
	hash := domain.ContentSHA(data)
	old, err := s.store.ReplayInventory(ctx, a, p, c, hash)
	if err != nil {
		return out, err
	}
	if old != nil {
		return *old, nil
	}
	live, err := s.Preview(ctx, a, p, c.EpisodeID)
	if err != nil {
		return out, err
	}
	if live.Revision != c.Revision || live.VersionID != c.VersionID || live.EpisodeRevision != c.EpisodeRevision || live.BaseVersion != c.BaseVersion || live.SourceHash != c.SourceHash {
		return out, ErrConflict
	}
	if live.RequiresAck && !c.AckInvalidate {
		return out, ErrConfirmationRequired
	}
	ep, err := s.history.Episode(ctx, a, c.EpisodeID)
	if err != nil {
		return out, err
	}
	if ep.ProjectID != p || ep.Revision != c.EpisodeRevision {
		return out, ErrConflict
	}
	doc, err := domain.ClassifyEpisode(ep, live.Lines, c.Choices)
	if err != nil {
		return out, err
	}
	return s.store.PublishInventory(ctx, a, p, c, hash, doc, time.Now().UTC().Truncate(time.Microsecond))
}
