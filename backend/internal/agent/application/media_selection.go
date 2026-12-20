package application

import (
	"strconv"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// MediaSelections is the ordered subset of the authorized draft needed to
// check a future quote. Descriptions, prompts and URLs are never persisted here.
type MediaSelections []prompt.SourceMedia

// Resolve binds one proposed input to this turn. A reference can be used for
// another role (e.g. first frame), but not at another revision or subject scope.
func (pins MediaSelections) Resolve(asset uuid.UUID, binding *uuid.UUID) (int64, error) {
	if asset == uuid.Nil || binding != nil && *binding == uuid.Nil {
		return 0, domain.ErrInvalid
	}
	var revision int64
	for _, pin := range pins {
		if pin.SourceID != asset.String() || (binding == nil) != (pin.BindingID == "") || binding != nil && pin.BindingID != binding.String() {
			continue
		}
		n, err := strconv.ParseInt(pin.SourceVersion, 10, 64)
		if err != nil || n <= 0 || strconv.FormatInt(n, 10) != pin.SourceVersion || revision != 0 && revision != n || pin.MediaKind == "document" {
			return 0, domain.ErrConflict
		}
		revision = n
	}
	if revision == 0 {
		return 0, domain.ErrNotFound
	}
	return revision, nil
}
