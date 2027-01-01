package bible_test

import (
	"errors"
	"testing"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
)

func TestBibleCommandRejectsVoiceRemovalFromLocationAndProp(t *testing.T) {
	for _, kind := range []domain.Kind{domain.KindLocation, domain.KindProp} {
		c := app.Command{ProjectID: uuid.New(), Key: uuid.New(), RequestID: uuid.New(), Kind: kind, Action: "voice_unbind", EntryID: uuid.New(), ExpectedRevision: 1}
		if _, err := c.Fingerprint(); !errors.Is(err, domain.ErrInvalidContent) {
			t.Fatalf("%s voice action accepted before persistence: %v", kind, err)
		}
	}
}

func TestOpenAssetRequiresOneCanvasAndAnExistingRevision(t *testing.T) {
	for _, kind := range []domain.Kind{domain.KindCharacter, domain.KindLocation, domain.KindProp} {
		cmd := app.Command{ProjectID: uuid.New(), Key: uuid.New(), RequestID: uuid.New(), Kind: kind, Action: "library_asset_open", EntryID: uuid.New(), ExpectedRevision: 1, LibraryRole: &app.LibraryRoleInput{Source: "canvas", CanvasID: uuid.New()}}
		if _, err := cmd.Fingerprint(); err != nil {
			t.Fatalf("cannot place %s: %v", kind, err)
		}
		for _, change := range []func(*app.Command){
			func(c *app.Command) { c.ExpectedRevision = 0 },
			func(c *app.Command) { c.LibraryRole = nil },
			func(c *app.Command) { c.LibraryRole = &app.LibraryRoleInput{Source: "canvas"} },
			func(c *app.Command) {
				id := uuid.New()
				c.LibraryRole = &app.LibraryRoleInput{Source: "upload", ImageID: &id}
			},
			func(c *app.Command) { c.Location = &domain.LocationContent{Name: "不允许改写"} },
		} {
			invalid := cmd
			change(&invalid)
			if _, err := invalid.Fingerprint(); !errors.Is(err, domain.ErrInvalidContent) {
				t.Fatal("invalid open command accepted", kind)
			}
		}
	}
}
