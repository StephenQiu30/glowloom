package media_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"

	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
	tool "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
)

// A reviewed cut stays attached to the adopted bytes even if catalog facts change.
func TestTimelineSourceChecksumAtExport(t *testing.T) {
	cut := exportTimeline(t)
	source := imageAsset(uuid.New(), *cut.Clips[0].AssetID)
	first := strings.Repeat("a", 64)
	source.SHA256 = &first
	cut.Clips[0].AssetSHA256 = first
	freeze := func() error { _, err := tool.FreezeInputs(cut, []mediadomain.MediaAsset{source}); return err }
	if err := freeze(); err != nil {
		t.Fatal(err)
	}
	source.Revision++
	if err := freeze(); err != nil {
		t.Fatal("unchanged bytes", err)
	}
	replacement := strings.Repeat("b", 64)
	source.SHA256 = &replacement
	if err := freeze(); !errors.Is(err, tool.ErrInvalidExport) {
		t.Fatalf("replaced source: %v", err)
	}
	cut.Clips[0].AssetSHA256 = ""
	if err := freeze(); err != nil {
		t.Fatal("historical unpinned clip", err)
	}
}
