package application

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
)

type stubDirectorySigner struct{}

func (stubDirectorySigner) Digest(string, uuid.UUID, string) []byte { return []byte("sig") }

type stubPlatformDirectoryStore struct {
	items  []UserSummary
	detail UserDetail
}

func (s *stubPlatformDirectoryStore) ReadDirectory(context.Context, Principal, DirectoryFilter, DirectoryPosition, func() time.Time) ([]UserSummary, error) {
	out := make([]UserSummary, len(s.items))
	copy(out, s.items)
	return out, nil
}

func (s *stubPlatformDirectoryStore) ReadUserDetail(context.Context, Principal, uuid.UUID, func() time.Time) (UserDetail, error) {
	return s.detail, nil
}

func TestPlatformDirectoryAvatarURLs(t *testing.T) {
	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	actor := Principal{ID: uuid.New(), SessionID: uuid.New(), PlatformRole: "platform_admin"}
	assetA := uuid.New()
	assetMissing := uuid.New()
	assetOverflow := uuid.New()

	t.Run("List batch-resolves avatar URLs for returned page only", func(t *testing.T) {
		store := &stubPlatformDirectoryStore{
			items: []UserSummary{
				{ID: uuid.New(), DisplayName: "WithAvatar", AvatarAssetID: &assetA, CreatedAt: now},
				{ID: uuid.New(), DisplayName: "NoAvatar", AvatarAssetID: nil, CreatedAt: now.Add(-time.Second)},
				{ID: uuid.New(), DisplayName: "UnavailableAvatar", AvatarAssetID: &assetMissing, CreatedAt: now.Add(-2 * time.Second)},
				{ID: uuid.New(), DisplayName: "LookaheadOverflow", AvatarAssetID: &assetOverflow, CreatedAt: now.Add(-3 * time.Second)},
			},
		}
		resolveCalls := 0
		var requested []uuid.UUID
		dir := NewPlatformDirectory(store, stubDirectorySigner{}, func() time.Time { return now }).WithAvatarURLs(func(_ context.Context, ids []uuid.UUID) map[uuid.UUID]string {
			resolveCalls++
			requested = append([]uuid.UUID(nil), ids...)
			return map[uuid.UUID]string{
				assetA: "https://storage.example/a.png?sig=1",
			}
		})

		page, err := dir.List(t.Context(), actor, DirectoryFilter{Limit: 3})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if resolveCalls != 1 {
			t.Fatalf("expected 1 batch resolve call, got %d", resolveCalls)
		}
		if len(requested) != 2 || requested[0] != assetA || requested[1] != assetMissing {
			t.Fatalf("unexpected requested asset IDs: %v", requested)
		}
		if len(page.Items) != 3 {
			t.Fatalf("expected 3 items, got %d", len(page.Items))
		}
		if page.Items[0].AvatarURL != "https://storage.example/a.png?sig=1" {
			t.Fatalf("expected resolved avatar URL, got %q", page.Items[0].AvatarURL)
		}
		if page.Items[1].AvatarURL != "" {
			t.Fatalf("expected empty avatar URL for user without avatar, got %q", page.Items[1].AvatarURL)
		}
		if page.Items[2].AvatarURL != "" {
			t.Fatalf("expected empty avatar URL for unavailable avatar, got %q", page.Items[2].AvatarURL)
		}
	})

	t.Run("List skips resolver when no user on page has an avatar", func(t *testing.T) {
		store := &stubPlatformDirectoryStore{
			items: []UserSummary{{ID: uuid.New(), DisplayName: "NoAvatar", CreatedAt: now}},
		}
		called := false
		dir := NewPlatformDirectory(store, stubDirectorySigner{}, func() time.Time { return now }).WithAvatarURLs(func(context.Context, []uuid.UUID) map[uuid.UUID]string {
			called = true
			return nil
		})
		if _, err := dir.List(t.Context(), actor, DirectoryFilter{Limit: 10}); err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if called {
			t.Fatal("resolver must not be called when no user has an avatar")
		}
	})

	t.Run("Detail attaches avatar URL when user has an avatar", func(t *testing.T) {
		targetID := uuid.New()
		store := &stubPlatformDirectoryStore{
			detail: UserDetail{User: UserSummary{ID: targetID, DisplayName: "WithAvatar", AvatarAssetID: &assetA}},
		}
		dir := NewPlatformDirectory(store, stubDirectorySigner{}, func() time.Time { return now }).WithAvatarURLs(func(_ context.Context, ids []uuid.UUID) map[uuid.UUID]string {
			if len(ids) != 1 || ids[0] != assetA {
				t.Fatalf("unexpected detail asset IDs: %v", ids)
			}
			return map[uuid.UUID]string{assetA: "https://storage.example/a.png?sig=2"}
		})
		detail, err := dir.Detail(t.Context(), actor, targetID)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if detail.User.AvatarURL != "https://storage.example/a.png?sig=2" {
			t.Fatalf("got %q, want resolved avatar URL", detail.User.AvatarURL)
		}
	})
}
