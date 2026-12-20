package application

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
)

// Turnaround adopts one verified image for a single appearance. When a role
// doesn't have any looks yet, the first one is created in the same version.
type Turnaround struct {
	EntryID          uuid.UUID  `json:"entry_id"`
	VersionID        uuid.UUID  `json:"version_id"`
	ExpectedRevision int64      `json:"expected_revision"`
	LookID           *uuid.UUID `json:"look_id,omitempty"`
	AssetID          uuid.UUID  `json:"asset_id"`
	AssetRevision    int64      `json:"asset_revision"`
	OperationID      *uuid.UUID `json:"operation_id,omitempty"`
	OutputID         *uuid.UUID `json:"output_id,omitempty"`
}

// Key is stable across decisions replayed after a lost acknowledgement.
// A generated output can be adopted only once for its original role.
func (a Turnaround) Key() uuid.UUID {
	if a.OperationID != nil {
		return uuid.NewSHA1(*a.OperationID, []byte("adopt-character-turnaround"))
	}
	b, _ := json.Marshal(a)
	return uuid.NewSHA1(a.EntryID, append([]byte("bind-character-turnaround:"), b...))
}

func (a Turnaround) fingerprint(hash string) string {
	b, _ := json.Marshal(a)
	return domain.ContentSHA(append([]byte(hash), b...))
}

// AdoptTurnaround is invoked only by the authenticated creator path. Generated
// provenance has already been resolved against the owner's archived task.
func (s *Service) AdoptTurnaround(ctx context.Context, actor Actor, pid uuid.UUID, a Turnaround) (Receipt, error) {
	if a.EntryID == uuid.Nil || a.VersionID == uuid.Nil || a.ExpectedRevision < 1 || a.LookID != nil && *a.LookID == uuid.Nil || a.AssetID == uuid.Nil || a.AssetRevision < 1 || (a.OperationID == nil) != (a.OutputID == nil) || a.OperationID != nil && (*a.OperationID == uuid.Nil || *a.OutputID == uuid.Nil) {
		return Receipt{}, domain.ErrInvalidContent
	}
	id := uuid.NewSHA1(a.EntryID, []byte("first-look:"+a.VersionID.String()))
	if a.LookID != nil {
		id = *a.LookID
	}
	c := Command{ProjectID: pid, Kind: domain.KindCharacter, Action: "references", Key: a.Key(), RequestID: a.Key(), EntryID: a.EntryID, ExpectedRevision: a.ExpectedRevision, LookID: &id, References: []ReferenceInput{{Role: domain.RolePrimary, AssetID: a.AssetID}, {Role: domain.RoleTurnaround, AssetID: a.AssetID}}}
	return s.change(ctx, actor, c, nil, &a)
}

func (a Turnaround) attach(ctx context.Context, tx Transaction, actor Actor, c Command, v *domain.Version) error {
	if v.Character == nil || v.PreviousID == nil || *v.PreviousID != a.VersionID {
		return ErrConflict
	}
	if tx.Media() == nil {
		return ErrUnavailable
	}
	if a.LookID == nil && len(v.Character.Looks) == 0 {
		v.Character.Looks = []domain.LookContent{{ID: *c.LookID, Name: "默认造型", Default: true}}
	} else if a.LookID == nil {
		return ErrConflict
	}
	i := slices.IndexFunc(v.Character.Looks, func(l domain.LookContent) bool { return l.ID == *c.LookID })
	if i < 0 {
		return ErrConflict
	}
	fact, err := tx.Media().Reference(ctx, actor, c.ProjectID, a.AssetID, "image")
	if err != nil {
		return err
	}
	if fact.Validate("image") != nil || fact.AssetID != a.AssetID || fact.Revision != a.AssetRevision {
		return ErrConflict
	}
	look := &v.Character.Looks[i]
	refs := []domain.ImageReference{{Role: domain.RolePrimary, Media: fact}, {Role: domain.RoleTurnaround, Media: fact}}
	for _, ref := range look.References {
		if ref.Role != domain.RolePrimary && ref.Role != domain.RoleTurnaround {
			refs = append(refs, ref)
		}
	}
	look.References = refs
	return nil
}
