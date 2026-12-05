// Package evidence defines bounded, project-scoped retrieval and stable citations.
package evidence

import (
	"errors"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

// ErrInvalid reports a malformed or out-of-range evidence request.
var ErrInvalid = errors.New("invalid project evidence request")

// The tool names and receipt bound are shared by the project evidence contract.
const (
	SearchTool       = "search_project_evidence"
	ReadTool         = "read_project_evidence"
	MaxReceipts      = 64
	MaxShotDecisions = 12
)

var kinds = []string{"brief", "decision", "canvas_node", "storyboard_shot", "shot_decision", "script_source", "project_text", "episode", "episode_passage", "scene", "script_line", "character", "location", "prop", "media", "transcript"}

// ReadableKinds returns every evidence kind accepted by a versioned direct read.
func ReadableKinds() []string { return slices.Clone(kinds) }

// SearchableKinds excludes the shot-scoped direct-read kind.
func SearchableKinds() []string {
	return slices.DeleteFunc(ReadableKinds(), func(kind string) bool { return kind == "shot_decision" })
}

// EmbeddingKinds enumerates source kinds admitted by the existing project embedding policy.
func EmbeddingKinds() []string {
	return []string{"brief", "decision", "canvas_node", "storyboard_shot", "script_source", "scene", "script_line", "character", "location", "prop", "media", "transcript"}
}

// Query searches published sources or locates an exact object by stable ID.
type Query struct {
	Text        string     `json:"query"`
	EpisodeID   *uuid.UUID `json:"episode_id,omitempty"`
	AfterPart   int        `json:"after_part,omitempty"`
	ShotID      *uuid.UUID `json:"shot_id,omitempty"`
	Kinds       []string   `json:"kinds,omitempty"`
	Limit       int        `json:"limit,omitempty"`
	LexicalOnly bool       `json:"lexical_only,omitempty"`
} // @name ProjectEvidenceQuery

// Normalize bounds retrieval work before accessing the project corpus.
func (q Query) Normalize() (Query, error) {
	if !utf8.ValidString(q.Text) || strings.IndexFunc(q.Text, func(r rune) bool { return unicode.IsControl(r) && !unicode.IsSpace(r) }) >= 0 {
		return Query{}, ErrInvalid
	}
	if q.EpisodeID != nil && (*q.EpisodeID == uuid.Nil || q.ShotID != nil) {
		return Query{}, ErrInvalid
	}
	q.Text = strings.Join(strings.Fields(q.Text), " ")
	if q.AfterPart < 0 || q.AfterPart > 10000 || (q.AfterPart > 0 && !q.ListsEpisodePassages()) {
		return Query{}, ErrInvalid
	}
	if q.Limit == 0 {
		q.Limit = 6
	}
	if q.ShotID != nil {
		if *q.ShotID == uuid.Nil || q.Text != "" || len(q.Kinds) > 0 {
			return Query{}, ErrInvalid
		}
		q.Limit = MaxShotDecisions
		return q, nil
	}
	if q.Text == "" || utf8.RuneCountInString(q.Text) > 160 || q.Limit < 1 || q.Limit > 12 || len(q.Kinds) > len(kinds) {
		return Query{}, ErrInvalid
	}
	for _, k := range q.Kinds {
		if !slices.Contains(kinds, k) || k == "shot_decision" {
			return Query{}, ErrInvalid
		}
	}
	return q, nil
}

// ListsEpisodePassages identifies a sequential read of one adopted episode.
func (q Query) ListsEpisodePassages() bool {
	return q.EpisodeID != nil && strings.EqualFold(q.Text, q.EpisodeID.String()) && len(q.Kinds) == 1 && q.Kinds[0] == "episode_passage"
}

// AllowsEmbedding reports whether a normalized query can use an external embedding.
func (q Query) AllowsEmbedding() bool {
	if q.LexicalOnly {
		return false
	}
	if _, err := uuid.Parse(q.Text); q.EpisodeID != nil || q.ShotID != nil || err == nil {
		return false
	}
	allowed := EmbeddingKinds()
	for _, kind := range q.Kinds {
		if !slices.Contains(allowed, kind) {
			return false
		}
	}
	return true
}

// Reference pins the exact authorized excerpt. Part is one-based.
type Reference struct {
	Kind    string    `json:"kind"`
	ID      uuid.UUID `json:"id"`
	Part    int       `json:"part,omitempty"`
	Version string    `json:"version,omitempty"`
}

// Normalize accepts an unpinned ID only for a direct request.
func (ref Reference) Normalize() (Reference, error) {
	if ref.Part == 0 {
		ref.Part = 1
	}
	if !slices.Contains(kinds, ref.Kind) || ref.ID == uuid.Nil || ref.Part < 1 || ref.Part > 10000 ||
		(ref.Version != "" && (len(ref.Version) != 64 || strings.Trim(ref.Version, "0123456789abcdef") != "")) {
		return Reference{}, ErrInvalid
	}
	return ref, nil
}

// Item is a source excerpt with a stable object, version and optional position.
type Item struct {
	Reference
	Revision     int64      `json:"revision"`
	Title        string     `json:"title"`
	Excerpt      string     `json:"excerpt"`
	ParentID     *uuid.UUID `json:"parent_id,omitempty"`
	Start        *int64     `json:"start,omitempty"`
	End          *int64     `json:"end,omitempty"`
	PositionUnit string     `json:"position_unit,omitempty"`
	Draft        bool       `json:"draft,omitempty"`
} // @name ProjectEvidenceItem

// Result distinguishes an empty search, ambiguous names and an outdated locator.
type Result struct {
	RetrievalMode      string `json:"retrieval_mode,omitempty"`
	NextAfterPart      int    `json:"next_after_part,omitempty"`
	Exact              bool   `json:"-"` // An exact title, alias or business locator needs no semantic lookup.
	Status             string `json:"status"`
	Items              []Item `json:"items"`
	ScriptIndexPending bool   `json:"script_index_pending,omitempty"`
} // @name ProjectEvidenceResult
