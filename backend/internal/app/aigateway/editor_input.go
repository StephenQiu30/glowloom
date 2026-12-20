package aigateway

import (
	"encoding/json"
	"strconv"

	"github.com/google/uuid"
	"gorm.io/gorm"

	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func readEditorModel(tx *gorm.DB, version string) (domain.Model, error) {
	var row struct{ Document []byte }
	q := tx.Raw("SELECT document FROM ai.model_current WHERE id=? AND enabled AND document->>'protocol'<>?", version, domain.EmbeddingProtocol).Scan(&row)
	if q.Error != nil {
		return domain.Model{}, q.Error
	}
	var model domain.Model
	if q.RowsAffected != 1 || json.Unmarshal(row.Document, &model) != nil {
		return domain.Model{}, domain.ErrUnavailable
	}
	return model, nil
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
