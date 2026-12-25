package aigateway

import (
	"strconv"

	"github.com/google/uuid"
	"gorm.io/gorm"

	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func readEditorModel(tx *gorm.DB, version string) (domain.Model, error) {
	id, err := uuid.Parse(version)
	if err != nil || id == uuid.Nil {
		return domain.Model{}, domain.ErrInvalid
	}
	return readQuoteModel(tx, "", id)
}

// Explicit names must be unique even when an older route is temporarily
// offline. An editor version pins the precise model instead. Legacy drafts
// can still be priced before wiring a route. Admission always checks supply.
func readQuoteModel(tx *gorm.DB, name string, version uuid.UUID) (domain.Model, error) {
	if name == "" && version == uuid.Nil {
		return domain.Model{}, domain.ErrUnavailable
	}
	var rows []catalogCandidate
	logical := tx.Session(&gorm.Session{NewDB: true}).
		Table("ai.logical_model AS m").
		Select("m.current_release_id AS release_id, NULL::jsonb AS document").
		Where("m.enabled AND m.archived_at IS NULL AND m.current_release_id IS NOT NULL AND (m.code = ? OR m.current_release_id = ?)", name, version)
	legacy := tx.Session(&gorm.Session{NewDB: true}).
		Table("ai.model_current AS a").
		Select("NULL::uuid AS release_id, a.document").
		Where("a.enabled AND a.document->>'protocol' <> ? AND (a.name = ? OR a.id = ?)", domain.EmbeddingProtocol, name, version).
		Where("NOT EXISTS (SELECT 1 FROM ai.logical_model m WHERE m.code = a.name AND m.capability IN ('chat', 'image', 'video', 'audio'))")
	q := tx.Table("((?) UNION ALL (?)) AS models", logical, legacy).Scan(&rows)
	if q.Error != nil {
		return domain.Model{}, q.Error
	}
	if len(rows) != 1 {
		return domain.Model{}, domain.ErrUnavailable
	}
	return rows[0].model(tx)
}

func editorReferences(media []promptdomain.CompiledMedia) ([]domain.Reference, error) {
	refs := make([]domain.Reference, 0, len(media))
	for _, m := range media {
		id, err := uuid.Parse(m.SourceID)
		if err != nil {
			return nil, domain.ErrInvalid
		}
		ref := domain.Reference{ID: id, Role: m.Role, Version: m.SourceVersion}
		// Project media uses the exact numeric asset revision stored by the
		// composer. Resolving its digest must not erase that selection. Subject
		// bindings and legacy digest-only references keep their own version format.
		if m.BindingID == "" {
			if revision, parseErr := strconv.ParseInt(m.SourceVersion, 10, 64); parseErr == nil && revision > 0 && strconv.FormatInt(revision, 10) == m.SourceVersion {
				ref.AssetRevision = revision
			}
		}
		if m.BindingID != "" {
			ref.BindingID, err = uuid.Parse(m.BindingID)
			if err != nil {
				return nil, domain.ErrInvalid
			}
		}
		refs = append(refs, ref)
	}
	return refs, nil
}

func editorParams(draftParams map[string]any) (map[string]any, error) {
	params := make(map[string]any, len(draftParams))
	for name, value := range draftParams {
		if name != "output_count" {
			params[name] = value
		}
	}
	return params, nil
}

func editorOutputCount(params map[string]any, model domain.Model) (int, error) {
	value, present := params["output_count"]
	if !present {
		return 1, nil
	}
	number, ok := value.(float64)
	if !ok || number < 1 || number > float64(model.MaxMediaOutputs()) || number != float64(int(number)) {
		return 0, domain.ErrInvalid
	}
	return int(number), nil
}
