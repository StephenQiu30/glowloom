package postgres

import (
	"encoding/json"
	"slices"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// The confirmation records membership in this version. Existing episode rows
// stay pinned to their original text so production continuity never changes.
func appendEpisode(tx *gorm.DB, p application.WritePlan) (*uuid.UUID, error) {
	v := p.Version
	base, err := readVersion(tx, p.OrgID, v.ProjectID, *p.Command.BaseVersionID)
	if err != nil {
		return nil, err
	}
	if len(p.NewSources) != 1 || len(v.SourceIDs) != len(base.SourceIDs)+1 || !slices.Equal(v.SourceIDs[:len(base.SourceIDs)], base.SourceIDs) || len(v.Spans) != len(v.SourceIDs) {
		return nil, application.ErrConflict
	}
	span := v.Spans[len(v.Spans)-1]
	if span.Start != base.CharCount+2 || span.End <= span.Start {
		return nil, domain.ErrInvalidSource
	}
	eps, err := readEpisodes(tx, p.OrgID, v.ProjectID, base.ID, true)
	if err != nil {
		return nil, err
	}
	if len(eps) == 0 || eps[len(eps)-1].End != base.CharCount {
		return nil, application.ErrConflict
	}
	set := domain.SplitSet{ID: uuid.NewSHA1(v.ID, []byte("append-formal")), VersionID: v.ID, OrgID: p.OrgID, ProjectID: v.ProjectID, Kind: domain.SplitSetKindFormal, Origin: domain.SplitSetOriginManual, CreatedAt: p.CreatedAt}
	if eps[0].Start > 0 {
		set.Preface = &domain.ScalarSpan{End: eps[0].Start}
	}
	eps[len(eps)-1].End = span.Start
	id := uuid.NewSHA1(v.ID, []byte("append-episode"))
	added := domain.Episode{ID: id, OrgID: p.OrgID, ProjectID: v.ProjectID, VersionID: v.ID, SplitSetID: set.ID, SeqNo: len(eps) + 1, Title: p.NewSources[0].Title, Start: span.Start, End: span.End, Revision: 1, InheritStatus: domain.EpisodeInheritStatusNotInherited}
	eps = append(eps, added)
	for i, e := range eps {
		eps[i].VersionID = v.ID
		eps[i].SplitSetID = set.ID
		set.Boundaries = append(set.Boundaries, domain.EpisodeBoundary{SeqNo: e.SeqNo, Title: e.Title, Start: e.Start, End: e.End})
	}
	if err := domain.ValidateBoundaries(set.Boundaries, set.Preface, v.CharCount); err != nil {
		return nil, err
	}
	if err := insertSplitSet(tx, set); err != nil {
		return nil, err
	}
	if err := insertEpisode(tx, added); err != nil {
		return nil, err
	}
	preface, err := json.Marshal(set.Preface)
	if err != nil {
		return nil, err
	}
	episodes, err := json.Marshal(eps)
	if err != nil {
		return nil, err
	}
	confirmation := scriptSplitConfirmationRow{ID: uuid.NewSHA1(v.ID, []byte("append-confirmation")), OrgID: p.OrgID, ProjectID: v.ProjectID, VersionID: v.ID, CandidateSetID: p.Candidate.ID, FormalSetID: set.ID, ActorID: p.ActorID, Revision: 1, Preface: scriptJSON(preface), Episodes: scriptJSON(episodes), CreatedAt: p.CreatedAt}
	if err := exactlyOne(tx.Create(&confirmation)); err != nil {
		return nil, err
	}
	err = exactlyOne(tx.Model(&scriptVersionHeadRow{}).Where("version_id = ? AND org_id = ? AND project_id = ? AND split_revision = 0", v.ID, p.OrgID, v.ProjectID).Updates(map[string]any{"split_revision": 1, "confirmed_split_set_id": set.ID}))
	return &id, err
}

func episodeIDs(eps []domain.Episode) []uuid.UUID {
	ids := make([]uuid.UUID, len(eps))
	for i, e := range eps {
		ids[i] = e.ID
	}
	return ids
}
