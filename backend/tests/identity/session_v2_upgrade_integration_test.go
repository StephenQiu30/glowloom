package identity_test

import (
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestSessionV2NearIdle(t *testing.T) {
	for _, touch := range []bool{false, true} {
		t.Run(map[bool]string{false: "no foreground", true: "foreground extends idle"}[touch], func(t *testing.T) {
			_, m, now, a := sessionHTTPAuthFixture(t, false)
			r, err := a.Login(t.Context(), m.user.Email, "short", true)
			if err != nil {
				t.Fatal(err)
			}
			s := m.sessions[r.Session.ID]
			s.LastActiveAt = now.Add(-7*24*time.Hour + 5*time.Second)
			s.CreatedAt = s.LastActiveAt
			m.sessions[s.ID] = s
			child, err := a.Refresh(t.Context(), r.RefreshToken, r.CSRFToken, "peer", uuid.New())
			if err != nil {
				t.Fatal(err)
			}
			if !child.AccessExpiresAt.Equal(now.Add(15 * time.Minute)) {
				t.Fatal("JWT clipped to old idle deadline")
			}
			*now = now.Add(4 * time.Second)
			if touch {
				if _, err = a.CurrentAccess(t.Context(), child.AccessToken, r.CSRFToken, identity.UserActivity); err != nil {
					t.Fatal(err)
				}
			}
			*now = now.Add(2 * time.Second)
			recovered, err := a.Refresh(t.Context(), r.RefreshToken, r.CSRFToken, "peer", uuid.New())
			if touch {
				if err != nil || recovered.AccessToken != child.AccessToken || recovered.RefreshToken != child.RefreshToken {
					t.Fatal("same child lost after previous idle", err)
				}
			} else if !errors.Is(err, identity.ErrSessionInvalid) {
				t.Fatal("idle expiry bypassed", err)
			}
		})
	}
}
