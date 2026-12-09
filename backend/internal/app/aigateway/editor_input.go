package aigateway

import (
	"encoding/json"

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
