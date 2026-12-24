package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// Episodes retains proposed and formal states separately in authorized project scope.
func (s *SourceStore) Episodes(ctx context.Context, actor application.Actor, project, version uuid.UUID) (application.EpisodeView, error) {
	var result application.EpisodeView
	err := s.transaction(ctx, actor, project, false, func(tx *gorm.DB, _ application.ProjectAccess, _ application.ProjectFacts) error {
		head, err := readVersionHead(tx, actor.OrgID, project, version, false)
		if err != nil {
			return err
		}
		candidate, err := readSplitSet(tx, actor.OrgID, project, head.CandidateSetID)
		if err != nil {
			return err
		}
		episodes, err := readEpisodes(tx, actor.OrgID, project, version, false)
		if err != nil {
			return err
		}
		result = application.EpisodeView{VersionID: version, Head: head, Candidate: candidate, Episodes: episodes}
		return tx.Table("script.episode AS e").
			Select("e.id").
			Joins("JOIN agent_business.episode_production p ON p.episode_id = e.id").
			Where("e.org_id = ? AND e.project_id = ? AND e.id IN ? AND NOT e.is_delete AND jsonb_array_length(p.definitions) > 0",
				actor.OrgID, project, episodeIDs(episodes)).
			Scan(&result.LockedEpisodeIDs).Error
	})
	return result, err
}

// Episode resolves only own organization metadata before current project authorization.
func (s *SourceStore) Episode(ctx context.Context, actor application.Actor, id uuid.UUID) (domain.Episode, error) {
	if s == nil || s.db == nil {
		return domain.Episode{}, application.ErrUnavailable
	}
	var row scriptEpisodeRow
	if err := s.db.WithContext(ctx).Select("project_id").Where("org_id = ? AND id = ?", actor.OrgID, id).Take(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return domain.Episode{}, application.ErrNotFound
		}
		return domain.Episode{}, err
	}
	if row.ProjectID == uuid.Nil {
		return domain.Episode{}, application.ErrNotFound
	}
	var result domain.Episode
	err := s.transaction(ctx, actor, row.ProjectID, false, func(tx *gorm.DB, _ application.ProjectAccess, _ application.ProjectFacts) error {
		var err error
		result, err = readEpisode(tx, actor.OrgID, id, false)
		return err
	})
	return result, err
}

func reviewHash(action string, input any) (string, error) {
	data, err := json.Marshal(struct {
		Action string `json:"action"`
		Input  any    `json:"input"`
	}{action, input})
	if err != nil {
		return "", err
	}
	return domain.ContentSHA(data), nil
}
func replayReview(tx *gorm.DB, actor application.Actor, project, key uuid.UUID, action, hash string, out any) (bool, error) {
	if err := checkRequestScope(tx, actor, project, key, action, hash); err != nil {
		return false, err
	}
	var row scriptReviewCommandRow
	err := tx.Where("actor_id = ? AND request_id = ?", actor.ID, key).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	if row.OrgID != actor.OrgID || row.ProjectID != project || row.Action != action || row.RequestHash != hash {
		return false, application.ErrIdempotencyConflict
	}
	if err := json.Unmarshal(row.Response, out); err != nil {
		return false, application.ErrUnavailable
	}
	return true, nil
}
func saveReview(tx *gorm.DB, actor application.Actor, project, key uuid.UUID, action, hash string, result any, now time.Time) error {
	data, err := json.Marshal(result)
	if err != nil {
		return err
	}
	if err := registerRequest(tx, actor, project, key, action, hash, now); err != nil {
		return err
	}
	row := scriptReviewCommandRow{ActorID: actor.ID, RequestID: key, OrgID: actor.OrgID, ProjectID: project, Action: action, RequestHash: hash, Response: scriptJSON(data), CreatedAt: now}
	return exactlyOne(tx.Create(&row))
}

func rejectPendingWrite(tx *gorm.DB, org, project uuid.UUID) error {
	if err := rejectPendingSourceExcept(tx, org, project, uuid.Nil); err != nil {
		return err
	}
	return rejectPendingImport(tx, org, project, uuid.Nil)
}

func reviewState(tx *gorm.DB, actor application.Actor, project, version uuid.UUID, revision int64) (domain.ProjectState, error) {
	state, err := readState(tx, actor.OrgID, project, true)
	if err != nil {
		return state, err
	}
	if state.Revision != revision || state.DraftVersionID == nil || *state.DraftVersionID != version {
		return state, application.ErrConflict
	}
	if err := rejectPendingWrite(tx, actor.OrgID, project); err != nil {
		return state, err
	}
	return state, nil
}
func advanceReview(ctx context.Context, tx *gorm.DB, access application.ProjectAccess, actor application.Actor, project application.ProjectFacts, scriptRevision int64, now time.Time) (int64, error) {
	updated := tx.Model(&scriptProjectStateRow{}).Where("org_id = ? AND project_id = ? AND revision = ?", actor.OrgID, project.ProjectID, scriptRevision).
		Updates(map[string]any{"revision": scriptRevision + 1, "updated_at": now})
	if err := exactlyOne(updated); err != nil {
		return 0, err
	}
	return access.TouchContent(ctx, actor, project.ProjectID, project.Revision)
}

// Resplit saves actual rules output as another immutable candidate set.
func (s *SourceStore) Resplit(ctx context.Context, actor application.Actor, input application.SplitCommand, split domain.SplitResult, now time.Time) (application.SplitReceipt, error) {
	var result application.SplitReceipt
	fingerprint := input
	fingerprint.RequestID = uuid.Nil
	hash, err := reviewHash("resplit", fingerprint)
	if err != nil {
		return result, err
	}
	err = s.transaction(ctx, actor, input.ProjectID, true, func(tx *gorm.DB, access application.ProjectAccess, project application.ProjectFacts) error {
		if err := registerCommand(tx, actor, input.ProjectID, input.Key, "resplit", hash, now); err != nil {
			return err
		}
		found, err := replayReview(tx, actor, input.ProjectID, input.Key, "resplit", hash, &result)
		if err != nil || found {
			return err
		}
		state, err := reviewState(tx, actor, input.ProjectID, input.VersionID, input.ExpectedRevision)
		if err != nil {
			return err
		}
		head, err := readVersionHead(tx, actor.OrgID, input.ProjectID, input.VersionID, true)
		if err != nil {
			return err
		}
		if head.SplitRevision != input.ExpectedSplitRevision || head.CandidateSetID != input.CandidateSetID {
			return application.ErrConflict
		}
		v, err := readVersion(tx, actor.OrgID, input.ProjectID, input.VersionID)
		if err != nil {
			return err
		}
		if v.CharCount > 0 && len(split.Episodes) > 0 {
			if err := domain.ValidateBoundaries(split.Episodes, split.Preface, v.CharCount); err != nil {
				return err
			}
		}
		set := domain.SplitSet{ID: uuid.NewSHA1(input.Key, []byte("rules/"+actor.ID.String()+"/"+input.ProjectID.String())), VersionID: input.VersionID, OrgID: actor.OrgID, ProjectID: input.ProjectID, Kind: domain.SplitSetKindCandidate, Origin: domain.SplitSetOriginRules, Preface: split.Preface, Boundaries: split.Episodes, Warnings: split.Warnings, CreatedAt: now}
		if err := insertSplitSet(tx, set); err != nil {
			return err
		}
		if err := exactlyOne(tx.Model(&scriptVersionHeadRow{}).Where("version_id = ? AND org_id = ? AND project_id = ? AND split_revision = ?", input.VersionID, actor.OrgID, input.ProjectID, head.SplitRevision).Updates(map[string]any{"split_revision": head.SplitRevision + 1, "candidate_split_set_id": set.ID})); err != nil {
			return err
		}
		revision, err := advanceReview(ctx, tx, access, actor, project, state.Revision, now)
		if err != nil {
			return err
		}
		result = application.SplitReceipt{ScriptRevision: state.Revision + 1, ProjectRevision: revision, SplitRevision: head.SplitRevision + 1, SplitSetID: set.ID, Episodes: []domain.Episode{}, Mappings: []application.EpisodeMapping{}, RenamedIDs: []uuid.UUID{}}
		if err := saveReview(tx, actor, input.ProjectID, input.Key, "resplit", hash, result, now); err != nil {
			return err
		}
		return reviewAudit(tx, actor, input.ProjectID, input.Key, input.RequestID, "script.rules_split_saved", result.ScriptRevision, input.VersionID, nil, now)
	})
	return result, err
}

// ConfirmSplit freezes every current boundary and formal ID, keeping unchanged episodes.
func (s *SourceStore) ConfirmSplit(ctx context.Context, actor application.Actor, input application.SplitCommand, now time.Time) (application.SplitReceipt, error) {
	var result application.SplitReceipt
	fingerprint := input
	fingerprint.RequestID = uuid.Nil
	hash, err := reviewHash("confirm_split", fingerprint)
	if err != nil {
		return result, err
	}
	err = s.transaction(ctx, actor, input.ProjectID, true, func(tx *gorm.DB, access application.ProjectAccess, project application.ProjectFacts) error {
		if err := registerCommand(tx, actor, input.ProjectID, input.Key, "confirm_split", hash, now); err != nil {
			return err
		}
		found, err := replayReview(tx, actor, input.ProjectID, input.Key, "confirm_split", hash, &result)
		if err != nil || found {
			return err
		}
		state, err := reviewState(tx, actor, input.ProjectID, input.VersionID, input.ExpectedRevision)
		if err != nil {
			return err
		}
		head, err := readVersionHead(tx, actor.OrgID, input.ProjectID, input.VersionID, true)
		if err != nil {
			return err
		}
		if head.SplitRevision != input.ExpectedSplitRevision || head.CandidateSetID != input.CandidateSetID {
			return application.ErrConflict
		}
		version, err := readVersion(tx, actor.OrgID, input.ProjectID, input.VersionID)
		if err != nil {
			return err
		}
		if err := domain.ValidateBoundaries(input.Boundaries, input.Preface, version.CharCount); err != nil {
			return err
		}
		sources, err := readSources(tx, actor.OrgID, input.ProjectID, version.SourceIDs)
		if err != nil {
			return err
		}
		for _, boundary := range input.Boundaries {
			if boundary.SourceLineageID != nil && !slices.ContainsFunc(sources, func(r domain.SourceRecord) bool { return r.LineageID == *boundary.SourceLineageID }) {
				return domain.ErrInvalidSpan
			}
		}
		previous, err := readEpisodes(tx, actor.OrgID, input.ProjectID, input.VersionID, true)
		if err != nil {
			return err
		}
		changed := make([]domain.Episode, 0)
		for _, episode := range previous {
			if !slices.ContainsFunc(input.Boundaries, func(b domain.EpisodeBoundary) bool {
				return b.SeqNo == episode.SeqNo && b.Start == episode.Start && b.End == episode.End
			}) {
				changed = append(changed, episode)
			}
		}
		affected := make([]application.AffectedEpisode, 0)
		for _, episode := range changed {
			var original scriptEpisodeRow
			if err := tx.Select("script_version_id").Where("id=?", episode.ID).Take(&original).Error; err != nil {
				return err
			}
			if original.VersionID != input.VersionID {
				continue
			}
			if episode.ConfirmedStructureID != nil {
				affected = append(affected, application.AffectedEpisode{EpisodeID: episode.ID, ConfirmedStructureID: *episode.ConfirmedStructureID, Reason: "boundary_changed"})
			}
		}
		if len(affected) > 0 {
			return &application.ImpactError{Affected: affected, NeedsAck: !input.AckInvalidate}
		}
		setID := head.ConfirmedSetID
		if setID == nil {
			id := uuid.NewSHA1(input.Key, []byte("formal/"+actor.ID.String()+"/"+input.ProjectID.String()))
			setID = &id
			set := domain.SplitSet{ID: id, VersionID: input.VersionID, OrgID: actor.OrgID, ProjectID: input.ProjectID, Kind: domain.SplitSetKindFormal, Origin: domain.SplitSetOriginManual, Preface: input.Preface, Boundaries: input.Boundaries, CreatedAt: now}
			if err := insertSplitSet(tx, set); err != nil {
				return err
			}
		}
		// Release the unique active sequence before inserting any changed head.
		for _, episode := range changed {
			var original scriptEpisodeRow
			if err := tx.Select("script_version_id").Where("id=?", episode.ID).Take(&original).Error; err != nil {
				return err
			}
			if original.VersionID != input.VersionID {
				continue
			}
			if err := exactlyOne(tx.Model(&scriptEpisodeRow{}).Where("id = ? AND org_id = ? AND project_id = ? AND revision = ? AND is_delete = ?", episode.ID, actor.OrgID, input.ProjectID, episode.Revision, false).Updates(map[string]any{"is_delete": true, "revision": episode.Revision + 1})); err != nil {
				return err
			}
		}
		result = application.SplitReceipt{SplitSetID: *setID, SplitRevision: head.SplitRevision + 1, Episodes: make([]domain.Episode, 0, len(input.Boundaries)), Mappings: make([]application.EpisodeMapping, 0), RenamedIDs: make([]uuid.UUID, 0)}
		for _, boundary := range input.Boundaries {
			index := slices.IndexFunc(previous, func(e domain.Episode) bool {
				return e.SeqNo == boundary.SeqNo && e.Start == boundary.Start && e.End == boundary.End
			})
			if index >= 0 {
				episode := previous[index]
				if episode.Title != boundary.Title {
					if err := exactlyOne(tx.Model(&scriptEpisodeRow{}).Where("id = ? AND org_id = ? AND project_id = ? AND revision = ? AND is_delete = ?", episode.ID, actor.OrgID, input.ProjectID, episode.Revision, false).Updates(map[string]any{"title": boundary.Title, "revision": episode.Revision + 1})); err != nil {
						return err
					}
					episode.Title = boundary.Title
					episode.Revision++
					result.RenamedIDs = append(result.RenamedIDs, episode.ID)
				}
				result.Episodes = append(result.Episodes, episode)
				result.Mappings = append(result.Mappings, application.EpisodeMapping{PreviousID: &episode.ID, EpisodeID: &episode.ID, InheritStatus: domain.EpisodeInheritStatusRetained})
				continue
			}
			id := uuid.NewSHA1(input.Key, []byte("episode/"+actor.ID.String()+"/"+input.ProjectID.String()+fmt.Sprint(boundary.SeqNo)))
			episode := domain.Episode{ID: id, OrgID: actor.OrgID, ProjectID: input.ProjectID, VersionID: input.VersionID, SplitSetID: *setID, SeqNo: boundary.SeqNo, Title: boundary.Title, Start: boundary.Start, End: boundary.End, Revision: 1, InheritStatus: domain.EpisodeInheritStatusNotInherited}
			if err := insertEpisode(tx, episode); err != nil {
				return err
			}
			result.Episodes = append(result.Episodes, episode)
			result.Mappings = append(result.Mappings, application.EpisodeMapping{EpisodeID: &id, InheritStatus: domain.EpisodeInheritStatusNotInherited})
		}
		for _, episode := range changed {
			var original scriptEpisodeRow
			if err := tx.Select("script_version_id").Where("id=?", episode.ID).Take(&original).Error; err != nil {
				return err
			}
			if original.VersionID != input.VersionID {
				continue
			}
			result.Mappings = append(result.Mappings, application.EpisodeMapping{PreviousID: &episode.ID, InheritStatus: domain.EpisodeInheritStatusInvalidated})
		}
		confirmationID := uuid.NewSHA1(input.Key, []byte("confirmation/"+actor.ID.String()+"/"+input.ProjectID.String()))
		result.ConfirmationID = &confirmationID
		preface, err := json.Marshal(input.Preface)
		if err != nil {
			return err
		}
		episodes, err := json.Marshal(result.Episodes)
		if err != nil {
			return err
		}
		confirmation := scriptSplitConfirmationRow{ID: confirmationID, OrgID: actor.OrgID, ProjectID: input.ProjectID, VersionID: input.VersionID, CandidateSetID: head.CandidateSetID, FormalSetID: *setID, ActorID: actor.ID, Revision: result.SplitRevision, Preface: scriptJSON(preface), Episodes: scriptJSON(episodes), CreatedAt: now}
		if err := exactlyOne(tx.Create(&confirmation)); err != nil {
			return err
		}
		if err := exactlyOne(tx.Model(&scriptVersionHeadRow{}).Where("version_id = ? AND org_id = ? AND project_id = ? AND split_revision = ?", input.VersionID, actor.OrgID, input.ProjectID, head.SplitRevision).Updates(map[string]any{"split_revision": head.SplitRevision + 1, "confirmed_split_set_id": *setID})); err != nil {
			return err
		}
		projectRevision, err := advanceReview(ctx, tx, access, actor, project, state.Revision, now)
		if err != nil {
			return err
		}
		result.ScriptRevision, result.ProjectRevision = state.Revision+1, projectRevision
		if err := saveReview(tx, actor, input.ProjectID, input.Key, "confirm_split", hash, result, now); err != nil {
			return err
		}
		return reviewAudit(tx, actor, input.ProjectID, input.Key, input.RequestID, "script.split_confirmed", result.ScriptRevision, input.VersionID, nil, now)
	})
	return result, err
}

// ReplaySplit returns the first result with current read authority before any body I/O.
func (s *SourceStore) ReplaySplit(ctx context.Context, actor application.Actor, input application.SplitCommand, action string) (*application.SplitReceipt, error) {
	if action != "resplit" && action != "confirm_split" {
		return nil, domain.ErrInvalidSpan
	}
	fingerprint := input
	fingerprint.RequestID = uuid.Nil
	hash, err := reviewHash(action, fingerprint)
	if err != nil {
		return nil, err
	}
	var result application.SplitReceipt
	found := false
	err = s.transaction(ctx, actor, input.ProjectID, false, func(tx *gorm.DB, _ application.ProjectAccess, _ application.ProjectFacts) error {
		var err error
		found, err = replayReview(tx, actor, input.ProjectID, input.Key, action, hash, &result)
		return err
	})
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, nil
	}
	return &result, nil
}
