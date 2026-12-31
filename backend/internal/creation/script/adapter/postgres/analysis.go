package postgres

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type analysisRow struct {
	Project  uuid.UUID        `gorm:"column:project_id"`
	Version  uuid.UUID        `gorm:"column:version_id"`
	Episode  uuid.UUID        `gorm:"column:episode_id"`
	Hash     string           `gorm:"column:source_hash"`
	Start    int              `gorm:"column:span_start"`
	End      int              `gorm:"column:span_end"`
	Lines    platformdb.JSONB `gorm:"column:lines"`
	Headings int              `gorm:"column:headings"`
	Speeches int              `gorm:"column:speeches"`
	Actions  int              `gorm:"column:actions"`
}

func (analysisRow) TableName() string { return "script.episode_analysis" }

// AnalysisProgress contains only machine suggestions, never confirmed occurrences.
type AnalysisProgress struct {
	Episode  uuid.UUID `gorm:"column:episode_id" json:"episode_id"`
	Headings int       `json:"headings"`
	Speeches int       `json:"speeches"`
	Actions  int       `json:"actions"`
}

// AnalysisForVersion reads counters under the caller's authorized project transaction.
func AnalysisForVersion(tx *gorm.DB, project, version uuid.UUID) ([]AnalysisProgress, error) {
	var rows []AnalysisProgress
	err := tx.Model(&analysisRow{}).Select("episode_id, headings, speeches, actions").Where("project_id=? AND version_id=? AND headings+speeches+actions>0", project, version).Scan(&rows).Error
	return rows, err
}

func (s *SourceStore) currentAnalysis(ctx context.Context, a app.Actor, p, v uuid.UUID, fn func(*gorm.DB) error) error {
	return s.transaction(ctx, a, p, false, func(tx *gorm.DB, _ app.ProjectAccess, _ app.ProjectFacts) error {
		head, err := readState(tx, a.OrgID, p, true)
		if err != nil {
			return err
		}
		if head.AdoptedVersionID == nil || *head.AdoptedVersionID != v {
			return app.ErrConflict
		}
		return fn(tx)
	})
}

// AnalyzeBook checkpoints each episode independently of worker leases and attempts.
func (s *SourceStore) AnalyzeBook(ctx context.Context, a app.Actor, p, v uuid.UUID, text string) error {
	hash := domain.ContentSHA([]byte(text))
	var episodes []domain.Episode
	done := map[uuid.UUID]bool{}
	err := s.currentAnalysis(ctx, a, p, v, func(tx *gorm.DB) error {
		var err error
		episodes, err = readEpisodes(tx, a.OrgID, p, v, false)
		if err != nil {
			return err
		}
		var rows []analysisRow
		if err = tx.Select("episode_id,source_hash,span_start,span_end").Where("project_id=? AND version_id=?", p, v).Find(&rows).Error; err != nil {
			return err
		}
		for _, row := range rows {
			if row.Hash != hash {
				return app.ErrObjectMismatch
			}
			done[row.Episode] = true
		}
		return nil
	})
	if err != nil {
		return err
	}
	runes := []rune(text)
	for _, ep := range episodes {
		if err := ctx.Err(); err != nil {
			return err
		}
		if done[ep.ID] {
			continue
		}
		if ep.Start < 0 || ep.End > len(runes) || ep.Start >= ep.End {
			return domain.ErrInvalidSpan
		}
		lines, err := domain.AnalyzeEpisodeBody(ep, string(runes[ep.Start:ep.End]))
		if err != nil && !errors.Is(err, domain.ErrInvalidStructure) {
			return err
		}
		if lines == nil {
			lines = []domain.SourceLine{}
		}
		row := analysisRow{Project: p, Version: v, Episode: ep.ID, Hash: hash, Start: ep.Start, End: ep.End}
		for i, line := range lines {
			lines[i].Text = ""
			if i == 0 && domain.IsEpisodeHeading(line.Text) {
				continue
			}
			switch line.Suggested {
			case "heading":
				row.Headings++
			case "action":
				row.Actions++
			default:
				row.Speeches++
			}
		}
		row.Lines, err = json.Marshal(lines)
		if err != nil {
			return err
		}
		if err = s.currentAnalysis(ctx, a, p, v, func(tx *gorm.DB) error {
			return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&row).Error
		}); err != nil {
			return err
		}
	}
	return nil
}

// AnalyzedLines rehydrates only from the authorized version's verified original.
func (s *SourceStore) AnalyzedLines(ctx context.Context, a app.Actor, ep domain.Episode, hash, text string) ([]domain.SourceLine, error) {
	var row analysisRow
	err := s.currentAnalysis(ctx, a, ep.ProjectID, ep.VersionID, func(tx *gorm.DB) error {
		return tx.Where("project_id=? AND version_id=? AND episode_id=? AND source_hash=? AND span_start=? AND span_end=?", ep.ProjectID, ep.VersionID, ep.ID, hash, ep.Start, ep.End).Find(&row).Error
	})
	if err != nil || row.Episode == uuid.Nil {
		return nil, err
	}
	var lines []domain.SourceLine
	if err = json.Unmarshal(row.Lines, &lines); err != nil {
		return nil, err
	}
	if len(lines) == 0 {
		return nil, domain.ErrInvalidStructure
	}
	runes := []rune(text)
	for i, line := range lines {
		if line.Start < ep.Start || line.End > ep.End || line.End > len(runes) || line.Start >= line.End {
			return nil, domain.ErrInvalidSpan
		}
		lines[i].Text = string(runes[line.Start:line.End])
	}
	return lines, nil
}

// BookProgress is a count of candidate analyses for the currently adopted split.
type BookProgress struct {
	Version uuid.UUID `json:"version"`
	Total   int       `json:"total"`
	Parsed  int       `json:"parsed"`
}

// CurrentBookProgress uses the adopted split, including inherited episode IDs.
func CurrentBookProgress(tx *gorm.DB, p uuid.UUID) (BookProgress, error) {
	var out BookProgress
	err := tx.Table("script.project_state s").
		Select("s.adopted_version_id AS version, jsonb_array_length(c.episodes) AS total, (SELECT count(*) FROM script.episode_analysis a WHERE a.project_id=s.project_id AND a.version_id=s.adopted_version_id AND a.headings+a.speeches+a.actions>0) AS parsed").
		Joins("JOIN script.split_confirmation c ON c.project_id=s.project_id AND c.org_id=s.org_id AND c.version_id=s.adopted_version_id").
		Where("s.project_id=?", p).Order("c.revision DESC").Limit(1).Scan(&out).Error
	return out, err
}
