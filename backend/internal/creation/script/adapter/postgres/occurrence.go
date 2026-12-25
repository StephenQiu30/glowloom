package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func occurrenceRevision(tx *gorm.DB, org, project uuid.UUID) (string, error) {
	var signature string
	if err := tx.Table("script.occurrence_revision").
		Select("signature").
		Where("project_id = ? AND org_id = ?", project, org).
		Row().Scan(&signature); err != nil {
		return "", fmt.Errorf("read current occurrence revision: %w", err)
	}
	return signature, nil
}

func sceneLabels(tx *gorm.DB, org, project uuid.UUID) ([]domain.SceneSubject, error) {
	var rows []struct {
		ID, VersionID uuid.UUID
		Name, Kind    string
		Aliases       platformdb.JSONB
	}
	if err := tx.Table("bible.script_labels").
		Select("id, version_id, name, kind, aliases").
		Where("project_id = ? AND org_id = ?", project, org).
		Order("kind, id").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	result := make([]domain.SceneSubject, 0, len(rows))
	for _, r := range rows {
		v := domain.SceneSubject{ID: r.ID, Name: r.Name, VersionID: r.VersionID, Kind: r.Kind}
		if err := json.Unmarshal(r.Aliases, &v.Aliases); err != nil {
			return nil, app.ErrUnavailable
		}
		result = append(result, v)
	}
	return result, nil
}

// Use the authoritative split membership, including inherited episodes. A saved
// but unconfirmed edit suspends all older decisions for that episode.
func reviewEpisodes(tx *gorm.DB, org, project, version uuid.UUID) ([]app.ReviewEpisode, error) {
	heads, err := readEpisodes(tx, org, project, version, false)
	if err != nil {
		return nil, err
	}
	result := make([]app.ReviewEpisode, len(heads))
	positions := map[uuid.UUID]int{}
	ids := []uuid.UUID{}
	for i, h := range heads {
		result[i].Head = h
		if h.ConfirmedStructureID == nil || h.CurrentStructureID == nil || *h.CurrentStructureID != *h.ConfirmedStructureID {
			continue
		}
		ids = append(ids, *h.ConfirmedStructureID)
		positions[*h.ConfirmedStructureID] = i
	}
	if len(ids) == 0 {
		return result, nil
	}
	var rows []scriptEpisodeStructureRow
	if err := tx.Where("org_id=? AND project_id=? AND id IN ?", org, project, ids).Find(&rows).Error; err != nil {
		return nil, err
	}
	if len(rows) != len(ids) {
		return nil, app.ErrConflict
	}
	for _, r := range rows {
		pos, ok := positions[r.ID]
		if !ok || r.EpisodeID != heads[pos].ID {
			return nil, app.ErrConflict
		}
		h, err := r.structure()
		if err != nil {
			return nil, err
		}
		result[pos].Structure = &h
	}
	return result, nil
}

func loadSceneReviews(tx *gorm.DB, org, project uuid.UUID, book *app.ReviewBook) error {
	book.Decisions = map[app.ReviewLocation]app.SceneReview{}
	ids := []uuid.UUID{}
	for _, ep := range book.Episodes {
		if ep.Structure != nil {
			ids = append(ids, ep.Head.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var rows []struct {
		app.ReviewReceipt                   `gorm:"embedded"`
		EpisodeID                           uuid.UUID
		VersionNo                           int64
		Parser, ContextHash, Status, Reason string
		EmptyScene                          bool
		Reviewed, Facts                     platformdb.JSONB
	}
	heads := tx.Table("script.scene_review AS r").
		Select("DISTINCT ON (s.episode_id, r.scene_key) r.*, s.episode_id, s.version_no").
		Joins("JOIN script.episode_structure s ON (s.org_id, s.project_id, s.id) = (r.org_id, r.project_id, r.structure_id)").
		Where("r.org_id = ? AND r.project_id = ? AND s.episode_id IN ?", org, project, ids).
		Order("s.episode_id, r.scene_key, r.revision DESC")
	err := tx.Table("(?) AS h", heads).
		Select(`h.*, coalesce((SELECT jsonb_agg(to_jsonb(f)-'ordinal'-'review_revision' ORDER BY f.ordinal)
			FROM script.scene_occurrence f WHERE f.review_revision = h.revision), '[]'::jsonb) AS facts`).
		Scan(&rows).Error
	if err != nil {
		return err
	}
	for _, r := range rows {
		dec := domain.SceneDecision{Status: r.Status, Reason: r.Reason, EmptyScene: r.EmptyScene}
		if json.Unmarshal(r.Reviewed, &dec.Reviewed) != nil || json.Unmarshal(r.Facts, &dec.Facts) != nil {
			return app.ErrUnavailable
		}
		book.Decisions[app.ReviewLocation{Episode: r.EpisodeID, Scene: r.SceneKey}] = app.SceneReview{Receipt: r.ReviewReceipt, Parser: r.Parser, ContextHash: r.ContextHash, VersionNo: r.VersionNo, Decision: dec}
	}
	return nil
}

func reviewBook(tx *gorm.DB, org, project uuid.UUID, version *uuid.UUID) (app.ReviewBook, error) {
	var b app.ReviewBook
	if version == nil {
		return b, app.ErrNotFound
	}
	b.VersionID = *version
	var err error
	b.Revision, err = occurrenceRevision(tx, org, project)
	if err != nil {
		return b, err
	}
	b.Subjects, err = sceneLabels(tx, org, project)
	if err != nil {
		return b, err
	}
	b.Index, err = domain.IndexSubjects(b.Subjects)
	if err != nil {
		return b, err
	}
	b.Episodes, err = reviewEpisodes(tx, org, project, *version)
	if err != nil {
		return b, err
	}
	if err = loadSceneReviews(tx, org, project, &b); err != nil {
		return b, err
	}
	after, err := occurrenceRevision(tx, org, project)
	if err != nil {
		return b, err
	}
	if after != b.Revision {
		return b, app.ErrConflict
	}
	return b, nil
}

func (s *SourceStore) readBook(ctx context.Context, actor app.Actor, project uuid.UUID, timeline bool, read func(*app.ReviewBook) error) error {
	return s.transaction(ctx, actor, project, false, func(tx *gorm.DB, _ app.ProjectAccess, _ app.ProjectFacts) error {
		head, err := readState(tx, actor.OrgID, project, true)
		if err != nil {
			return err
		}
		book, err := reviewBook(tx, actor.OrgID, project, head.AdoptedVersionID)
		if err != nil {
			return err
		}
		if timeline {
			if err := loadStoryLines(tx, project, &book); err != nil {
				return err
			}
		}
		return read(&book)
	})
}

// Occurrences is shared by the project API and the read-only agent search tool.
func (s *SourceStore) Occurrences(ctx context.Context, actor app.Actor, project uuid.UUID, q app.OccurrenceQuery) (app.OccurrencePage, error) {
	var out app.OccurrencePage
	err := s.readBook(ctx, actor, project, q.Timeline, func(b *app.ReviewBook) error { var err error; out, err = b.Page(q); return err })
	if err != nil {
		return app.OccurrencePage{}, err
	}
	return out, nil
}

// SceneSheet returns candidates and unresolved dependencies to the creator.
func (s *SourceStore) SceneSheet(ctx context.Context, actor app.Actor, project, structure, key uuid.UUID) (app.ReviewSheet, error) {
	var out app.ReviewSheet
	err := s.readBook(ctx, actor, project, false, func(b *app.ReviewBook) error { var err error; out, err = b.Sheet(structure, key); return err })
	if err != nil {
		return app.ReviewSheet{}, err
	}
	return out, nil
}

// loadStoryLines joins immutable line offsets to currently published excerpts.
// Only complete lines in one retrievable passage can be cited. Never stitch
// across a missing or inaccessible span or duplicate overlapping excerpts.
func loadStoryLines(tx *gorm.DB, p uuid.UUID, book *app.ReviewBook) error {
	byID := map[uuid.UUID]*app.ReviewEpisode{}
	ids := []uuid.UUID{}
	for i := range book.Episodes {
		ep := &book.Episodes[i]
		if ep.Structure == nil {
			byID[ep.Head.ID] = ep
			ids = append(ids, ep.Head.ID)
		}
	}
	if len(ids) == 0 || len(book.Subjects) == 0 {
		return nil
	}
	var records []analysisRow
	if err := tx.Select("episode_id,lines").Where("project_id=? AND version_id=? AND episode_id IN ?", p, book.VersionID, ids).Find(&records).Error; err != nil {
		return err
	}
	if len(records) == 0 {
		return nil
	}
	lines := map[uuid.UUID][]domain.SourceLine{}
	for _, record := range records {
		var list []domain.SourceLine
		if err := json.Unmarshal(record.Lines, &list); err != nil {
			return err
		}
		lines[record.Episode] = list
	}
	var parts []struct {
		ID                     uuid.UUID
		Part, StartPos, EndPos int
		Excerpt                string
	}
	if err := tx.Table("workspace.current_project_evidence").Select("id,part,start_pos,end_pos,excerpt").Where("project_id=? AND parent_id=? AND kind=? AND id IN ?", p, book.VersionID, "episode_passage", ids).Order("id,part").Scan(&parts).Error; err != nil {
		return err
	}
	for _, part := range parts {
		body := []rune(part.Excerpt)
		if len(body) != part.EndPos-part.StartPos {
			return app.ErrConflict
		}
		pending := lines[part.ID]
		for len(pending) > 0 {
			line := pending[0]
			if line.End > part.EndPos {
				break
			}
			pending = pending[1:]
			if line.Start < part.StartPos || line.Start >= line.End {
				continue
			}
			line.Text = string(body[line.Start-part.StartPos : line.End-part.StartPos])
			ep := byID[part.ID]
			ep.Raw = append(ep.Raw, app.StoryLine{Line: domain.CandidateLine(line), Part: part.Part})
		}
		lines[part.ID] = pending
	}
	return nil
}
