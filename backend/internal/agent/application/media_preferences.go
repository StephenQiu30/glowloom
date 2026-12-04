package application

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ResolveMediaPreference selects a published model whose available mode supports all
// of the creator's choices. A pinned model always takes precedence over the planner.
func ResolveMediaPreference(ctx context.Context, store catalog.ListModelsStore, a identity.Principal, pid uuid.UUID, capability, mode, modelKey string, p domain.MediaPreference) (catalog.ModelCatalogItem, error) {
	if mode == "" {
		return catalog.ModelCatalogItem{}, domain.ErrInvalid
	}
	if p.ModelKey != "" {
		modelKey = p.ModelKey
	}
	query := catalog.NewListModelsQuery(store)
	input := catalog.ListModelsInput{ProjectID: pid, Capability: capability, Mode: mode, ModelKey: modelKey, Limit: 50}
	for {
		page, err := query.Execute(ctx, a, input)
		if err != nil {
			return catalog.ModelCatalogItem{}, err
		}
		for _, m := range page.Models {
			if m.Key == "" || (modelKey != "" && modelKey != m.Key) || m.Capability != capability || !m.Available || m.CurrentVersion == nil || m.CurrentVersion.ID == uuid.Nil || m.ModelAvailability.ReleaseID == uuid.Nil || (p.ReleaseID != uuid.Nil && p.ReleaseID != m.ModelAvailability.ReleaseID) {
				continue
			}
			if m.AvailableForMode(mode) && slices.Contains(m.CurrentVersion.Modes, mode) && supportsPreferenceParams(m.CurrentVersion.ParamSchema, mode, p.Params) {
				return m, nil
			}
		}
		if page.Next == nil {
			return catalog.ModelCatalogItem{}, fmt.Errorf("%w: 项目中没有可按当前模型、模式和参数生成的发布版本，请重新选择媒体设置", domain.ErrUnavailable)
		}
		input.After = page.Next
	}
}

func supportsPreferenceParams(raw json.RawMessage, mode string, params map[string]string) bool {
	if len(params) == 0 {
		return true
	}
	type field struct {
		Field    string   `json:"field"`
		Type     string   `json:"type"`
		Enum     []any    `json:"enum"`
		ForModes []string `json:"for_modes"`
	}
	var fields []field
	if json.Unmarshal(raw, &fields) != nil {
		return false
	}
	for key, value := range params {
		if !slices.ContainsFunc(fields, func(f field) bool {
			return f.Field == key && f.Type == "string" && (len(f.ForModes) == 0 || slices.Contains(f.ForModes, mode)) && slices.Contains(f.Enum, any(value))
		}) {
			return false
		}
	}
	return true
}
