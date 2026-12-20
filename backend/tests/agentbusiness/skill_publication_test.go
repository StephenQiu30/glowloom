package agentbusiness_test

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

func TestPublishedMethodCASVisibilityAndPinnedGrants(t *testing.T) {
	s, a, _ := fixture(t)
	ctx := t.Context()
	author := app.Principal(a.Scope)
	a.Scope.ActorID = uuid.New()
	customer := app.Principal(a.Scope)
	pid := a.Scope.ProjectID
	input := domain.SkillInput{Name: "local-dialogue", Body: "---\nname: local-dialogue\ndescription: 检查语气\nallowed-tools: []\n---\n使用附件。"}
	install := func(version, resource string) domain.SkillVersion {
		input.RequestID = uuid.New()
		input.Version = version
		input.Resources = map[string][]byte{resource: []byte("附件" + version)}
		versionRow, err := s.InstallSkill(ctx, author, pid, input)
		require.NoError(t, err)
		input.SkillID = &versionRow.SkillID
		return versionRow
	}
	first := install("one", "references/sample.md")
	second := install("two", "references/sample.md")
	third := install("three", "references/sample.md")
	bad := install("bad", "assets/run.sh")
	defer func() {
		require.NoError(t, agentBusinessDB(t).Exec("DELETE FROM agent_business.skill_version WHERE skill_id=?", first.SkillID).Error)
	}()
	list := func(project uuid.UUID) []domain.SkillVersion {
		rows, err := s.ListSkills(ctx, customer, project)
		require.NoError(t, err)
		var result []domain.SkillVersion
		for _, r := range rows {
			if r.SkillID == first.SkillID {
				result = append(result, r)
			}
		}
		return result
	}
	publish := func(item domain.SkillVersion, audience, expected string) error {
		_, err := s.PublishSkill(ctx, author, pid, item.SkillID, item.Version, domain.SkillPublication{Audience: audience, ResourceHash: item.ResourceHash, ExpectedCurrentHash: expected})
		return err
	}
	admit := func(item domain.SkillVersion, p uuid.UUID) (domain.Admission, error) {
		next := a
		next.RootRunID = uuid.New()
		next.SubmissionID = uuid.New()
		next.RequestID = uuid.New()
		next.Scope.ProjectID = p
		next.SkillPins = []domain.SkillPin{{SkillID: item.SkillID, Version: item.Version, ResourceHash: item.ResourceHash}}
		return next, s.AdmitRun(ctx, next)
	}
	grant := func(in domain.Admission) domain.Grant {
		g, err := s.RegisterGrant(ctx, domain.GrantRequest{RootRunID: in.RootRunID, SubmissionID: in.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
		require.NoError(t, err)
		return g
	}
	read := func(g domain.Grant, v domain.SkillVersion) {
		content, err := s.ReadSkill(ctx, g, v.SkillID, v.Version, v.ResourceHash, "references/sample.md")
		require.NoError(t, err)
		require.Equal(t, "附件"+v.Version, string(content.Content))
	}
	require.Empty(t, list(pid))
	_, err := admit(first, pid)
	require.ErrorIs(t, err, domain.ErrNotFound)
	require.ErrorIs(t, publish(bad, "project", ""), domain.ErrInvalid)
	_, err = s.PublishSkill(ctx, customer, pid, first.SkillID, first.Version, domain.SkillPublication{Audience: "marketplace", ResourceHash: first.ResourceHash})
	require.ErrorIs(t, err, domain.ErrNotFound)
	require.NoError(t, publish(first, "project", ""))
	require.NoError(t, publish(first, "project", ""))
	require.Empty(t, list(uuid.New()))
	require.Len(t, list(pid), 1)
	_, err = admit(first, uuid.New())
	require.ErrorIs(t, err, domain.ErrNotFound)
	original, err := admit(first, pid)
	require.NoError(t, err)
	old := grant(original)
	read(old, first)
	require.ErrorIs(t, publish(first, "marketplace", first.ResourceHash), domain.ErrConflict)
	require.ErrorIs(t, publish(second, "project", ""), domain.ErrConflict)
	results := make(chan error, 2)
	for _, r := range []domain.SkillVersion{second, third} {
		go func() { results <- publish(r, "project", first.ResourceHash) }()
	}
	left, right := <-results, <-results
	if left != nil {
		left, right = right, left
	}
	require.NoError(t, left)
	require.ErrorIs(t, right, domain.ErrConflict)
	current := list(pid)
	require.Len(t, current, 1)
	now := current[0]
	require.NotEqual(t, first.Version, now.Version)
	require.False(t, now.Owned)
	require.Equal(t, "current", now.Publication)
	require.NoError(t, s.AdmitRun(ctx, original))
	_, err = admit(first, pid)
	require.ErrorIs(t, err, domain.ErrNotFound)
	next, err := admit(now, pid)
	require.NoError(t, err)
	latest := grant(next)
	read(old, first)
	read(latest, now)
	require.NoError(t, publish(first, "project", now.ResourceHash))
	require.Equal(t, first.Version, list(pid)[0].Version)
	read(latest, now)
	require.NoError(t, publish(now, "withdrawn", ""))
	_, err = s.ReadSkill(ctx, latest, now.SkillID, now.Version, now.ResourceHash, "")
	require.ErrorIs(t, err, domain.ErrBlocked)
	require.ErrorIs(t, publish(now, "project", first.ResourceHash), domain.ErrConflict)
	read(old, first)
	require.NoError(t, publish(first, "withdrawn", ""))
	require.Empty(t, list(pid))
	_, err = s.SetSkillEnabled(ctx, author, pid, first.SkillID, first.Version, true)
	require.ErrorIs(t, err, domain.ErrNotFound)
	_, err = s.ReadSkill(ctx, old, first.SkillID, first.Version, first.ResourceHash, "")
	require.ErrorIs(t, err, domain.ErrBlocked)
}
