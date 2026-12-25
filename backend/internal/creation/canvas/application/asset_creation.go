package application

import (
	"context"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// AssetCreationInput creates a new owning project and its actual primary document.
type AssetCreationInput struct {
	Studio      *StudioBrief `json:"studio,omitempty"`
	Kind        string       `json:"kind,omitempty" enums:"canvas,short_drama"`
	Name        string       `json:"name,omitempty"`
	TemplateKey string       `json:"template_key,omitempty"`
}

// CreatedAssetCanvas identifies one new object, never the reusable system template.
type CreatedAssetCanvas struct {
	StudioDraftID   *uuid.UUID `json:"studio_draft_id,omitempty"`
	ID              uuid.UUID  `json:"id"`
	ProjectID       uuid.UUID  `json:"project_id"`
	Name            string     `json:"name"`
	Kind            string     `json:"kind"`
	Collection      string     `json:"collection"`
	Revision        Revision   `json:"revision" swaggertype:"string"`
	ProjectRevision int64      `json:"project_revision"`
	TemplateKey     string     `json:"template_key"`
	IsTemplate      bool       `json:"is_template"`
}

// AssetTemplateCatalog is the versioned system metadata exposed to asset cards.
type AssetTemplateCatalog struct {
	Items []domain.SystemAssetTemplate `json:"items"`
}

// AssetProject is the minimal trusted result of workspace's atomic creator.
type AssetProject struct{ ProjectID, CanvasID uuid.UUID }

// AssetCreationAccess preserves workspace scope, audit, zero-budget and creation ownership.
type AssetCreationAccess interface {
	AuthorizeAssetCreation(context.Context, identity.Principal) error
	SaveStudioDraft(context.Context, identity.Principal, uuid.UUID, uuid.UUID, StudioBrief) (uuid.UUID, error)
	CreateAssetProject(context.Context, identity.Principal, uuid.UUID, string) (AssetProject, error)
}

// AssetCreationStore commits the project, its seeded canvas and the outer receipt together.
type AssetCreationStore interface {
	CreateAsset(context.Context, identity.Principal, uuid.UUID, AssetCreationInput) (CreatedAssetCanvas, error)
}

// AssetCreator validates direct creation without requiring an existing project.
type AssetCreator struct{ store AssetCreationStore }

// NewAssetCreator injects the transaction owner.
func NewAssetCreator(store AssetCreationStore) *AssetCreator { return &AssetCreator{store: store} }

// NormalizeAssetCreation rejects unknown or mismatched recipes before any writes.
func NormalizeAssetCreation(input AssetCreationInput) (AssetCreationInput, error) {
	kind, err := domain.ParseDocumentKind(input.Kind)
	if err != nil {
		return input, err
	}
	input.Kind = kind
	if b := input.Studio; b != nil {
		if kind != "short_drama" || input.TemplateKey != "" || !b.valid() {
			return input, domain.ErrInvalidCommand
		}
	}
	defaultName := "未命名画布"
	if kind == "short_drama" {
		defaultName = "未命名短剧"
	}
	if input.TemplateKey != "" {
		template, err := domain.SystemAssetTemplateByKey(input.TemplateKey)
		if err != nil || template.Kind != kind {
			return input, domain.ErrInvalidCommand
		}
		defaultName = template.Name
	}
	if input.Name == "" {
		input.Name = defaultName
	}
	if strings.TrimSpace(input.Name) != input.Name || !utf8.ValidString(input.Name) || utf8.RuneCountInString(input.Name) > 50 || input.Name == "" {
		return input, domain.ErrInvalidCommand
	}
	for _, r := range input.Name {
		if unicode.IsControl(r) {
			return input, domain.ErrInvalidCommand
		}
	}
	return input, nil
}

// Create admits only a normalized revision-fenced new object under a UUID key.
func (s *AssetCreator) Create(ctx context.Context, actor identity.Principal, key uuid.UUID, input AssetCreationInput) (CreatedAssetCanvas, error) {
	if s == nil || s.store == nil || key == uuid.Nil {
		return CreatedAssetCanvas{}, domain.ErrInvalidCommand
	}
	input, err := NormalizeAssetCreation(input)
	if err != nil {
		return CreatedAssetCanvas{}, err
	}
	return s.store.CreateAsset(ctx, actor, key, input)
}

// StudioBrief describes private, unsubmitted intent. Pins must be reauthorized before use.
type StudioBrief struct {
	SourceLanguage string      `json:"source_language,omitempty"`
	TargetLanguage string      `json:"target_language,omitempty"`
	Mode           string      `json:"mode"`
	Text           string      `json:"text"`
	Market         string      `json:"market,omitempty"`
	Ratio          string      `json:"ratio,omitempty"`
	Episodes       int64       `json:"episodes,omitempty"`
	Style          string      `json:"style,omitempty"`
	StyleID        string      `json:"style_id,omitempty"`
	StyleRevision  int64       `json:"style_revision,omitempty"`
	ChooseSkill    bool        `json:"choose_skill,omitempty"`
	NeedsFile      bool        `json:"needs_file,omitempty"`
	Pins           []StudioPin `json:"pins,omitempty"`
}

// StudioPin carries identifiers only, never signed media URLs or file bytes.
type StudioPin struct {
	ID            uuid.UUID `json:"id"`
	Revision      int64     `json:"revision"`
	AssetID       uuid.UUID `json:"asset_id"`
	AssetRevision int64     `json:"asset_revision"`
	Slot          string    `json:"slot,omitempty"`
}

func (b StudioBrief) valid() bool {
	if b.Mode != "translation" && (b.SourceLanguage != "" || b.TargetLanguage != "") {
		return false
	}
	switch b.Mode {
	case "translation":
		if !b.NeedsFile || (b.SourceLanguage != "zh" && b.SourceLanguage != "en") || b.TargetLanguage == b.SourceLanguage || b.Text != "" || b.Style != "" || b.StyleID != "" || b.StyleRevision != 0 || len(b.Pins) > 0 || b.Market != "" || b.Ratio != "" || b.ChooseSkill || b.Episodes != 0 {
			return false
		}
		switch b.TargetLanguage {
		case "zh", "en", "ja", "ko", "de", "fr", "pt-BR", "th", "id", "vi", "ms", "fil", "it", "ru", "nl", "pl", "tr", "sv", "es-ES", "es-MX", "ar", "pt-PT", "fi", "da", "no", "cs", "hu", "el", "ro", "hi":
		default:
			return false
		}
	case "create", "commerce":
		if (strings.TrimSpace(b.Text) == "" && len(b.Pins) == 0 && b.Style == "") || b.NeedsFile {
			return false
		}
	case "upload":
		if !b.NeedsFile && strings.TrimSpace(b.Text) == "" {
			return false
		}
	case "redraw":
		if !b.NeedsFile {
			return false
		}
	default:
		return false
	}
	if b.Episodes < 0 || b.Episodes > 9007199254740991 || len(b.Market) > 80 || len(b.Ratio) > 24 || len(b.Style) > 8000 || len(b.StyleID) > 64 || len(b.Pins) > 90 || strings.ContainsRune(b.Text, 0) {
		return false
	}
	for _, p := range b.Pins {
		if p.ID == uuid.Nil || p.AssetID == uuid.Nil || p.Revision < 1 || p.AssetRevision < 1 || len(p.Slot) > 64 {
			return false
		}
	}
	return true
}
