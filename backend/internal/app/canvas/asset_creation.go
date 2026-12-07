package canvas

import (
	"context"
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

type assetCreationAccess struct{ tx *gorm.DB }

// AssetCreationAuthority binds the actual workspace creator to the canvas transaction.
func AssetCreationAuthority(tx *gorm.DB) application.AssetCreationAccess {
	return assetCreationAccess{tx: tx}
}

func (a assetCreationAccess) AuthorizeAssetCreation(ctx context.Context, actor identity.Principal) error {
	return assetMutationAccess{tx: a.tx}.AuthorizeAssetCommand(ctx, actor, true)
}

func (a assetCreationAccess) CreateAssetProject(ctx context.Context, actor identity.Principal, key uuid.UUID, name string) (application.AssetProject, error) {
	project, err := workspaceapp.NewCreateProjectCommand(workspacewire.ProvideWorkspaceLifecycleStore(a.tx), time.Now).ExecuteIdempotent(ctx, actor, key, workspacesource.CreateProjectInput{Name: name, AspectRatio: "16:9", StyleType: "realistic", RequestID: key.String()})
	if errors.Is(err, workspacesource.ErrIdempotencyConflict) {
		return application.AssetProject{}, application.ErrIdempotencyConflict
	}
	if err != nil {
		return application.AssetProject{}, assetMutationError(err)
	}
	return application.AssetProject{ProjectID: project.ID, CanvasID: project.CanvasID}, nil
}

// SaveStudioDraft uses the same transaction and private project authorization as project creation.
func (a assetCreationAccess) SaveStudioDraft(ctx context.Context, actor identity.Principal, project, key uuid.UUID, b application.StudioBrief) (uuid.UUID, error) {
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
