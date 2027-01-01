package application

import (
	"context"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
)

const (
	// CreateLibraryRole identifies the durable library role creation command.
	CreateLibraryRole = "library_role_create"
	// DeleteLibraryRole identifies the durable library role deletion command.
	DeleteLibraryRole = "library_role_delete"
	// OpenLibraryRole identifies the durable command that opens a library role on Canvas.
	OpenLibraryRole = "library_role_open"
	// OpenLibraryAsset places one selected character, location or prop by its stable entry ID.
	OpenLibraryAsset = "library_asset_open"
)

// LibraryRoleInput identifies one source from the short-drama asset list.
type LibraryRoleInput struct {
	Source           string     `json:"source"`
	CanvasID         uuid.UUID  `json:"canvas_id,omitempty"`
	ImageID          *uuid.UUID `json:"image_id,omitempty"`
	SubjectID        *uuid.UUID `json:"subject_id,omitempty"`
	SubjectVersionID *uuid.UUID `json:"subject_version_id,omitempty"`
}

func (in LibraryRoleInput) valid() bool {
	if (in.SubjectID == nil) != (in.SubjectVersionID == nil) ||
		in.SubjectID != nil && (*in.SubjectID == uuid.Nil || *in.SubjectVersionID == uuid.Nil) ||
		in.ImageID != nil && *in.ImageID == uuid.Nil {
		return false
	}
	switch in.Source {
	case "upload":
		return in.ImageID != nil && in.SubjectID == nil
	case "library":
		return in.CanvasID != uuid.Nil && (in.ImageID == nil) != (in.SubjectID == nil)
	case "canvas":
		return in.CanvasID != uuid.Nil && in.ImageID == nil && in.SubjectID == nil
	default:
		return false
	}
}

// LibraryRoleCanvas applies short-drama role projections through the canvas owner
// in the same transaction as the Bible change.
type LibraryRoleCanvas interface {
	CreateRoleNode(context.Context, Actor, uuid.UUID, uuid.UUID, LibraryRoleInput, domain.Version) error
	EnsureAssetNode(context.Context, Actor, uuid.UUID, uuid.UUID, LibraryRoleInput, domain.Version) (uuid.UUID, error)
	DeleteRoleNodes(context.Context, Actor, uuid.UUID, uuid.UUID, uuid.UUID) ([]uuid.UUID, error)
}

type libraryRoleTransaction interface {
	NextRoleName(context.Context) (string, error)
	RoleCanvas() LibraryRoleCanvas
}

func buildLibraryRole(ctx context.Context, tx Transaction, actor Actor, c Command, v *domain.Version) error {
	role, ok := tx.(libraryRoleTransaction)
	if !ok {
		return ErrUnavailable
	}
	name, err := role.NextRoleName(ctx)
	if err != nil {
		return err
	}
	if err := setContent(v, Command{Kind: c.Kind, Character: &CharacterInput{Name: name}}); err != nil {
		return err
	}
	if c.LibraryRole.ImageID == nil {
		return nil
	}
	if tx.Media() == nil {
		return ErrUnavailable
	}
	image, err := tx.Media().Reference(ctx, actor, c.ProjectID, *c.LibraryRole.ImageID, "image")
	if err != nil {
		return err
	}
	v.Character.Looks[0].References = []domain.ImageReference{{Role: domain.RolePrimary, Media: image}}
	return nil
}

// openLibraryAsset links existing definitions on demand without changing their
// approved version or duplicating a node already present in the project.
func openLibraryAsset(ctx context.Context, tx Transaction, actor Actor, c Command, h domain.Head, v domain.Version) (Receipt, error) {
	role, ok := tx.(libraryRoleTransaction)
	if !ok || role.RoleCanvas() == nil {
		return Receipt{}, ErrUnavailable
	}
	canvas, err := role.RoleCanvas().EnsureAssetNode(ctx, actor, c.ProjectID, c.Key, *c.LibraryRole, v)
	if err != nil {
		return Receipt{}, err
	}
	return Receipt{
		EntryID: h.ID, Kind: h.Kind, Revision: h.Revision, VersionID: v.ID,
		VersionNumber: v.Number, ContentSHA256: v.ContentSHA256,
		ConfirmedVersionID: h.ConfirmedVersionID, ProjectRevision: tx.Project().Revision,
		CanvasIDs: []uuid.UUID{canvas},
	}, nil
}
