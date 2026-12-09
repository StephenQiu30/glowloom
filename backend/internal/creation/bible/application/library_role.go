package application

import (
	"context"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
)

const (
	CreateLibraryRole = "library_role_create"
	DeleteLibraryRole = "library_role_delete"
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
		return in.CanvasID == uuid.Nil && in.ImageID != nil && in.SubjectID == nil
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
