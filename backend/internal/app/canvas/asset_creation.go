package canvas

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strconv"
	"time"
	"unicode/utf8"

	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	workspacesource "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application/source"

	workspaceapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"

	workspacewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/workspace"
)

// AssetAccess handles Backend authorization and private studio drafts.
type AssetAccess struct{ tx *gorm.DB }

// AssetCreationAuthority binds request authorization to its database transaction.
func AssetCreationAuthority(tx *gorm.DB) AssetAccess {
	return AssetAccess{tx: tx}
}

// AuthorizeAssetCreation verifies current write access to the selected scope.
func (a AssetAccess) AuthorizeAssetCreation(ctx context.Context, actor identity.Principal) error {
	return assetMutationAccess{tx: a.tx}.AuthorizeAssetCommand(ctx, actor, true)
}

// SaveStudioDraft uses the same transaction and private project authorization as project creation.
func (a AssetAccess) SaveStudioDraft(ctx context.Context, actor identity.Principal, project, key uuid.UUID, b application.StudioBrief) (uuid.UUID, error) {
	// Long imported scripts exceed the generation editor's byte limit.
	// Preserve those originals in the versioned brief without truncating them.
	if utf8.RuneCountInString(b.Text) > 100000 {
		return uuid.Nil, domain.ErrInvalidCommand
	}
	draft := prompt.NewTextDraft(b.Text)
	if draft.Validate() == nil {
		b.Text = ""
	} else {
		draft = prompt.NewTextDraft("")
	}
	meta, err := json.Marshal(b)
	if err != nil {
		return uuid.Nil, err
	}
	// Keep each parameter within the prompt schema limit. Never split UTF-8 characters.
	for part := 0; len(meta) > 0; part++ {
		end := min(10000, len(meta))
		for end < len(meta) && !utf8.RuneStart(meta[end]) {
			end--
		}
		draft.Params["studio_v1_"+strconv.Itoa(part)] = string(meta[:end])
		meta = meta[end:]
	}
	raw, err := json.Marshal(draft)
	if err != nil || len(raw) > 1<<20 || draft.Validate() != nil {
		return uuid.Nil, domain.ErrInvalidCommand
	}
	result, err := promptwire.ProvideDraftStore(a.tx, nil).SaveDraft(ctx, promptwire.ActorFromPrincipal(actor), promptapp.DraftWrite{ProjectID: project, Key: uuid.NewSHA1(key, []byte("studio-brief")), Draft: draft})
	return result.DraftID, err
}

// NewIndependentAssetCreator records the intent before attempting synchronous
// provisioning. The outbox worker can finish the same operation after a crash.
func NewIndependentAssetCreator(db *gorm.DB, client *LifecycleClient) application.AssetCreationStore {
	return independentCreator{db, client}
}

type independentCreator struct {
	db     *gorm.DB
	client *LifecycleClient
}

func (c independentCreator) CreateAsset(ctx context.Context, actor identity.Principal, key uuid.UUID, input application.AssetCreationInput) (application.CreatedAssetCanvas, error) {
	var zero application.CreatedAssetCanvas

	body, err := json.Marshal(input)
	if err != nil {
		return zero, err
	}
	digest := sha256.Sum256(append([]byte("POST /api/canvas-assets/"+actor.OrgID.String()+"/"+actor.ScopeID.String()+"\x00"), body...))
	seed := application.AssetSeed{Key: key, ActorID: actor.ID, RequestHash: hex.EncodeToString(digest[:]), Kind: input.Kind, TemplateKey: input.TemplateKey}
	prior, found, err := c.priorCreation(ctx, actor, seed)
	if err != nil {
		return zero, err
	}
	if found {
		if input.Studio != nil && prior.StudioDraftID == nil {
			id, e := AssetCreationAuthority(c.db).SaveStudioDraft(ctx, actor, prior.ProjectID, key, *input.Studio)
			if e != nil {
				return zero, e
			}
			prior.StudioDraftID = &id
		}
		return prior, nil
	}
	if domain.IsRetiredSystemAssetTemplate(input.TemplateKey) {
		return zero, domain.ErrInvalidCommand
	}
	store := workspacewire.ProvideWorkspaceLifecycleStore(c.db).WithAssetSeed(seed)
	projectKey := uuid.NewSHA1(key, []byte("canvas-assets/owning-project"))
	ratio := "16:9"
	if input.Studio != nil && input.Studio.Ratio != "" {
		ratio = input.Studio.Ratio
	}
	settings := workspacesource.CreateProjectInput{Name: input.Name, AspectRatio: ratio, StyleType: "realistic", RequestID: projectKey.String()}
	if b := input.Studio; b != nil && b.StyleID != "" {
		id, e := uuid.Parse(b.StyleID)
		if e != nil {
			return zero, domain.ErrInvalidCommand
		}
		style, e := workspacewire.ProvideStyleLibraryStore(c.db).ReadStyleLibrary(ctx, actor, id)
		if e != nil {
			return zero, assetMutationError(e)
		}
		if style.Revision != b.StyleRevision {
			return zero, domain.ErrInvalidCommand
		}
		if !style.Owned {
			settings.StylePresetID = id
			switch style.Category {
			case "2d":
				settings.StyleType, settings.StyleSubtype = "stylized", "anime_jp"
			case "3d":
				settings.StyleType, settings.StyleSubtype = "stylized", "cartoon_3d"
			}
		}
	}
	project, err := workspaceapp.NewCreateProjectCommand(store, time.Now).ExecuteIdempotent(ctx, actor, projectKey, settings)
	if errors.Is(err, workspacesource.ErrIdempotencyConflict) {
		return zero, application.ErrIdempotencyConflict
	}
	if err != nil {
		return zero, assetMutationError(err)
	}
	operation := uuid.NewSHA1(project.ID, []byte("initial-canvas/"+project.CanvasID.String()))
	if err := workspaceapp.NewProjectProvisioningWorker(store, c.client).Execute(ctx, operation); err != nil {
		return zero, assetMutationError(err)
	}
	exists, err := c.client.HasDocument(ctx, project.ID, actor.ScopeID, project.CanvasID)
	if err != nil {
		return zero, err
	}
	if !exists {
		return zero, application.ErrNotFound
	}
	result := application.CreatedAssetCanvas{ID: project.CanvasID, ProjectID: project.ID, Name: input.Name, Kind: input.Kind, TemplateKey: input.TemplateKey, Collection: "current", Revision: 1, ProjectRevision: 1}
	if input.Studio != nil {
		id, err := AssetCreationAuthority(c.db).SaveStudioDraft(ctx, actor, project.ID, key, *input.Studio)
		if err != nil {
			return zero, err
		}
		result.StudioDraftID = &id
	}
	return result, nil
}
