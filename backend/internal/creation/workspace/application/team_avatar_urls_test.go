package application

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type stubTeamCursorSigner struct{}

func (stubTeamCursorSigner) Digest(string, uuid.UUID, string) []byte { return []byte("sig") }

type stubAvatarTeamTx struct {
	TeamTx
	team          Team
	members       []TeamMember
	spaces        []Space
	platformTeams []PlatformTeam
	platformTeam  PlatformTeam
}

func (s *stubAvatarTeamTx) RequirePlatform() error           { return nil }
func (s *stubAvatarTeamTx) CreationEnabled() bool            { return true }
func (s *stubAvatarTeamTx) Spaces() ([]Space, error)         { return append([]Space(nil), s.spaces...), nil }
func (s *stubAvatarTeamTx) LoadTeam(uuid.UUID) (Team, error) { return s.team, nil }
func (s *stubAvatarTeamTx) LoadPlatformTeam(uuid.UUID) (PlatformTeam, error) {
	return s.platformTeam, nil
}
func (s *stubAvatarTeamTx) QueryMembers(uuid.UUID, bool, MemberFilter, MemberPosition) ([]TeamMember, error) {
	return append([]TeamMember(nil), s.members...), nil
}
func (s *stubAvatarTeamTx) QueryPlatformTeams(PlatformTeamFilter, PlatformTeamPosition) ([]PlatformTeam, error) {
	return append([]PlatformTeam(nil), s.platformTeams...), nil
}

type stubAvatarTeamStore struct {
	tx *stubAvatarTeamTx
}

func (s *stubAvatarTeamStore) TeamTransaction(_ context.Context, _ identity.Principal, _ func() time.Time, run func(TeamTx) error) error {
	return run(s.tx)
}

func TestWorkspaceInlineAvatarURLs(t *testing.T) {
	now := time.Date(2026, 12, 22, 12, 0, 0, 0, time.UTC)
	actor := identity.Principal{ID: uuid.New(), SessionID: uuid.New(), PlatformRole: "platform_admin"}
	teamID := uuid.New()
	assetA := uuid.New()
	assetB := uuid.New()

	resolver := func(calls *int) AvatarURLResolver {
		return func(_ context.Context, ids []uuid.UUID) map[uuid.UUID]string {
			*calls++
			out := map[uuid.UUID]string{}
			for _, id := range ids {
				if id == assetA {
					out[id] = "https://cdn.example/a.png"
				}
				if id == assetB {
					out[id] = "https://cdn.example/b.png"
				}
			}
			return out
		}
	}

	t.Run("TeamDirectory.List batch-resolves member avatar URLs", func(t *testing.T) {
		calls := 0
		store := &stubAvatarTeamStore{tx: &stubAvatarTeamTx{
			team: Team{ID: teamID, ActorRole: TeamOwner, MemberCount: 2},
			members: []TeamMember{
				{UserID: uuid.New(), DisplayName: "A", AvatarID: &assetA, JoinedAt: now},
				{UserID: uuid.New(), DisplayName: "B", AvatarID: nil, JoinedAt: now.Add(-time.Second)},
			},
		}}
		dir := NewTeamDirectory(store, stubTeamCursorSigner{}, func() time.Time { return now }).WithAvatarURLs(resolver(&calls))
		page, err := dir.List(t.Context(), actor, teamID, MemberFilter{Limit: 20})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if calls != 1 || page.Items[0].AvatarURL != "https://cdn.example/a.png" || page.Items[1].AvatarURL != "" {
			t.Fatalf("unexpected result: calls=%d items=%+v", calls, page.Items)
		}
	})

	t.Run("PlatformTeams.List and Read resolve team avatar URLs", func(t *testing.T) {
		calls := 0
		store := &stubAvatarTeamStore{tx: &stubAvatarTeamTx{
			platformTeam: PlatformTeam{ID: teamID, Name: "Alpha", AvatarID: &assetA},
			platformTeams: []PlatformTeam{
				{ID: teamID, Name: "Alpha", AvatarID: &assetA, CreatedAt: now},
				{ID: uuid.New(), Name: "Beta", AvatarID: nil, CreatedAt: now.Add(-time.Second)},
			},
		}}
		svc := NewPlatformTeams(store, stubTeamCursorSigner{}, func() time.Time { return now }).WithAvatarURLs(resolver(&calls))
		page, err := svc.List(t.Context(), actor, PlatformTeamFilter{Limit: 20})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if calls != 1 || page.Items[0].AvatarURL != "https://cdn.example/a.png" || page.Items[1].AvatarURL != "" {
			t.Fatalf("unexpected list result: calls=%d items=%+v", calls, page.Items)
		}
		detail, err := svc.Read(t.Context(), actor, teamID)
		if err != nil || detail.AvatarURL != "https://cdn.example/a.png" {
			t.Fatalf("unexpected detail result: err=%v detail=%+v", err, detail)
		}
	})

	t.Run("Teams.Spaces and Read resolve space and team avatar URLs", func(t *testing.T) {
		calls := 0
		store := &stubAvatarTeamStore{tx: &stubAvatarTeamTx{
			team: Team{ID: teamID, Name: "Alpha", AvatarID: &assetA},
			spaces: []Space{
				{ID: uuid.New(), Kind: "personal", Name: "个人空间", AvatarID: &assetB},
				{ID: uuid.New(), Kind: "team", TeamID: &teamID, Name: "Alpha", AvatarID: &assetA},
			},
		}}
		svc := NewTeams(store, func() time.Time { return now }).WithAvatarURLs(resolver(&calls))
		spaces, err := svc.Spaces(t.Context(), actor)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if calls != 1 || spaces.Items[0].AvatarURL != "https://cdn.example/b.png" || spaces.Items[1].AvatarURL != "https://cdn.example/a.png" {
			t.Fatalf("unexpected spaces result: calls=%d items=%+v", calls, spaces.Items)
		}
		team, err := svc.Read(t.Context(), actor, teamID)
		if err != nil || team.AvatarURL != "https://cdn.example/a.png" {
			t.Fatalf("unexpected team read result: err=%v team=%+v", err, team)
		}
	})
}
