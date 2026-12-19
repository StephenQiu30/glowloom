package aigateway

import (
	"context"
	"encoding/json"
	"errors"
	"slices"

	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"

	"github.com/google/uuid"
	"gorm.io/gorm"

	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func nativePrompt(m domain.Model, raw json.RawMessage) string {
	if m.Protocol == "media" {
		var v domain.MediaInput
		_ = json.Unmarshal(raw, &v)
		return v.Prompt
	}
	var v struct {
		Input    string `json:"input"`
		Messages []struct {
			Content string `json:"content"`
		} `json:"messages"`
	}
	_ = json.Unmarshal(raw, &v)
	if len(v.Messages) > 0 {
		return v.Messages[0].Content
	}
	return v.Input
}

// CanvasGenerationReader resolves saved editor inputs and ordinary node versions.
type CanvasGenerationReader interface {
	subjectwire.CanvasInputOwner
	ReadShotSource(context.Context, uuid.UUID, canvasapp.QuoteSourceKey, bool) (canvasapp.QuoteSource, error)
	GenerationInputs(uuid.UUID) prompt.CanvasInputs
	NodeVersion(context.Context, uuid.UUID, uuid.UUID, uuid.UUID, uuid.UUID, int64) (int64, error)
}

func (c Creation) editorInputs(tx *gorm.DB, scope uuid.UUID) *promptwire.EditorInputs {
	if c.Runtime.CanvasInputs != nil {
		return promptwire.WithCanvasInputs(tx, subjectwire.IndependentPromptSources(c.Runtime.CanvasInputs), c.Runtime.CanvasInputs.GenerationInputs(scope))
	}
	return promptwire.ProvideEditorInputs(tx, subjectwire.NewPromptSources)
}

type editorQuoteInput struct {
	TargetContentVersion *int64
	Draft                promptdomain.Draft
	Compiled             promptdomain.CompiledDraft
}

func (c Creation) quoteInput(ctx context.Context, tx *gorm.DB, a identity.Principal, p uuid.UUID, in operationhttp.QuoteItemRequest) (domain.Model, json.RawMessage, *editorQuoteInput, error) {
	var model domain.Model
	var editor *editorQuoteInput
	name, mode, text, params := in.ModelKey, in.Mode, in.Prompt, in.Params
	refs := []domain.Reference{}
	for _, item := range in.MediaInputs {
		ref := domain.Reference{ID: item.MediaAssetID, Role: item.Role, AssetRevision: item.ExpectedRevision}
		if item.SubjectBindingID != nil {
			ref.BindingID = *item.SubjectBindingID
		}
		refs = append(refs, ref)
	}
	count := max(1, int(in.OutputCount))
	if in.OutputCount < 0 {
		return model, nil, nil, domain.ErrInvalid
	}
	switch {
	case in.InputSource != nil:
		snapshot, err := c.editorInputs(tx, a.ScopeID).ReadQuoteInput(ctx, a, p, *in.InputSource)
		if err != nil {
			return model, nil, nil, err
		}
		d := snapshot.Draft
		if d.ModelVersion == nil || d.Mode == nil {
			return model, nil, nil, domain.ErrInvalid
		}
		model, err = readEditorModel(tx, *d.ModelVersion)
		if err != nil {
			return model, nil, nil, err
		}
		compiled, err := d.Compile()
		if err != nil {
			return model, nil, nil, err
		}
		editor = &editorQuoteInput{TargetContentVersion: snapshot.TargetContentVersion, Draft: d, Compiled: compiled}
		name = model.Name
		mode = *d.Mode
		text = compiled.Prompt
		editorRefs, err := editorReferences(compiled.Media)
		if err != nil {
			return model, nil, nil, err
		}
		refs = append(refs, editorRefs...)
		values, err := editorParams(d.Params)
		if err != nil {
			return model, nil, nil, err
		}
		params = canonical(values)
		count, err = editorOutputCount(d.Params, model)
		if err != nil {
			return model, nil, nil, err
		}
	case name == "":
		defaults, err := pgworkspace.NewStore(tx).ReadProjectModelDefaults(ctx, p, a.ScopeID)
		if err != nil {
			var invalidType *json.UnmarshalTypeError
			var invalidJSON *json.SyntaxError
			if errors.As(err, &invalidType) || errors.As(err, &invalidJSON) {
				return model, nil, nil, domain.ErrInvalid
			}
			return model, nil, nil, err
		}
		name = defaults.DefaultModels[in.Capability]
		capability := in.Capability
		if capability == "text.structured" {
			capability = "text.generate"
		}
		if capability == domain.EmbeddingCapability {
			return model, nil, nil, domain.ErrUnavailable
		}
		model, err = readAvailableModel(tx, name, capability)
		if err != nil {
			return model, nil, nil, err
		}
	default:
		var rows []struct{ Document []byte }
		if err := tx.Raw("SELECT document FROM ai.model_current WHERE name=? AND enabled AND document->>'protocol'<>? ORDER BY id", name, domain.EmbeddingProtocol).Scan(&rows).Error; err != nil {
			return model, nil, nil, err
		}
		if len(rows) != 1 || json.Unmarshal(rows[0].Document, &model) != nil {
			return model, nil, nil, domain.ErrUnavailable
		}
	}
	capability := "text.generate"
	if model.Protocol == "media" {
		capability = model.Capability
	}
	if in.Source != nil && in.Source.ShotID != nil {
		if capability != "video.generate" || !slices.Contains(model.Modes, mode) {
			return model, nil, nil, domain.ErrUnavailable
		}
		var err error
		params, err = storyboardModelParams(model, params)
		if err != nil {
			return model, nil, nil, err
		}
	}
	if in.Capability != "" && in.Capability != capability && (capability != "text.generate" || in.Capability != "text.structured") {
		return model, nil, nil, domain.ErrInvalid
	}
	if in.PromptTemplate != nil {
		prepared, err := promptwire.ProvideQuoteCompiler(tx).Prepare(ctx, a, *in.PromptTemplate, prompt.RuntimeContext{
			ProjectID: p, Capability: in.Capability, Mode: mode, UserPrompt: text,
		})
		if err != nil {
			return model, nil, nil, err
		}
		text = prepared.FinalPrompt
	}
	if count > model.MaxMediaOutputs() {
		return model, nil, nil, domain.ErrInvalid
	}
	if model.Protocol == "media" {
		values := map[string]any{}
		if len(params) > 0 && json.Unmarshal(params, &values) != nil {
			return model, nil, nil, domain.ErrInvalid
		}
		resolved, err := c.Runtime.freezeReferences(ctx, tx, a, p, model, refs)
		if err != nil {
			return model, nil, nil, err
		}
		return model, canonical(domain.MediaInput{Model: name, Capability: capability, Mode: mode, Prompt: text, Params: values, References: resolved, OutputCount: count}), editor, nil
	}
	if len(refs) > 0 || mode != "text_to_text" || text == "" {
		return model, nil, nil, domain.ErrInvalid
	}
	values := map[string]json.RawMessage{}
	if len(params) > 0 && json.Unmarshal(params, &values) != nil {
		return model, nil, nil, domain.ErrInvalid
	}
	raw, err := nativeCreationText(model, name, text, values)
	return model, raw, editor, err
}

func nativeCreationText(model domain.Model, name, text string, params map[string]json.RawMessage) (json.RawMessage, error) {
	maxTokens := min(int64(8192), model.MaxOutput)
	if value, ok := params["max_tokens"]; ok {
		if json.Unmarshal(value, &maxTokens) != nil {
			return nil, domain.ErrInvalid
		}
		delete(params, "max_tokens")
	}
	return (agentInput{
		ModelKey: name, MaxTokens: int(maxTokens),
		Messages: []json.RawMessage{canonical(map[string]string{"role": "user", "content": text})},
		Params:   params,
	}).native(model.Protocol)
}
