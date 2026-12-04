package identity_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
)

func TestProfileShareOnlyReturnsCurrentPublicFields(t *testing.T) {
	owner, asset := uuid.New(), uuid.New()
	readCount := 0
	profile := identity.ShareProfileFields{DisplayName: "创作者", Bio: "剪辑", AvatarAssetID: &asset}
	var disabled, removeAvatar bool
	shares := identity.NewProfileShares(v2Proof{}, func(_ context.Context, id uuid.UUID) (identity.ShareProfileFields, error) {
		readCount++
		if id != owner || disabled {
			return identity.ShareProfileFields{}, domain.ErrUserNotFound
		}
		return profile, nil
	}, func(_ context.Context, id, avatar uuid.UUID) (string, error) {
		if id != owner || avatar != asset {
			t.Fatal("wrong avatar binding")
		}
		if removeAvatar {
			profile.AvatarAssetID = nil
		}
		return "https://example.invalid/preview", nil
	})
	token := shares.Token(owner)
	if len(token) != 64 || shares.Token(owner) != token {
		t.Fatal("expected a stable link")
	}
	for _, invalid := range []string{"", owner.String(), strings.Repeat("A", 64)} {
		if _, err := shares.Resolve(t.Context(), invalid); !errors.Is(err, domain.ErrUserNotFound) {
			t.Fatal("invalid link resolved")
		}
	}
	if readCount != 0 {
		t.Fatal("invalid token reached account storage")
	}
	got, err := shares.Resolve(t.Context(), token)
	if err != nil || got.DisplayName != profile.DisplayName || got.Bio != profile.Bio || got.AvatarURL == "" {
		t.Fatalf("resolve: %+v %v", got, err)
	}
	removeAvatar = true
	got, err = shares.Resolve(t.Context(), token)
	if err != nil || got.AvatarURL != "" {
		t.Fatal("stale avatar after rebind")
	}
	disabled = true
	if _, err := shares.Resolve(t.Context(), token); !errors.Is(err, domain.ErrUserNotFound) {
		t.Fatal("inactive account resolved")
	}
}
