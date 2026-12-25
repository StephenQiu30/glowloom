package script_test

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	labels "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

func TestStoryScopeAndCorrections(t *testing.T) {
	a, b, p := uuid.New(), uuid.New(), uuid.New()
	idx, err := domain.IndexSubjects([]domain.SceneSubject{
		{ID: a, Name: "林青", Aliases: []string{"姐姐"}, Kind: "character", VersionID: uuid.New()},
		{ID: b, Name: "小雨", Aliases: []string{"姐姐"}, Kind: "character", VersionID: uuid.New()},
		{ID: p, Name: "戒指", Kind: "prop", VersionID: uuid.New()},
	})
	require.NoError(t, err)
	line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: "姐姐握住戒指。"}
	require.Empty(t, idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{}))
	line.Text = "💍林青把戒指交给小雨。"
	facts := idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
	require.Len(t, facts, 2)
	require.Equal(t, "hands_over", facts[0].Relation)
	require.Equal(t, b, facts[1].SubjectID)
	require.Equal(t, "holds", facts[1].Relation)
	for _, f := range facts {
		require.True(t, line.CheckQuote(f.Quotes[0]))
	}
	facts[1].Rejected = true
	require.Empty(t, idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{Facts: facts}))
	line.Text = "林青没有出现。"
	facts = idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
	require.Len(t, facts, 1)
	require.Equal(t, "negative", facts[0].Polarity)
	line.Type = "voiceover"
	line.Speaker = "林青"
	line.Text = "小雨握住戒指。"
	facts = idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
	require.Len(t, facts, 3)
	require.Equal(t, "voice", facts[0].Relation)
	require.Equal(t, "mentioned", facts[1].Relation)
	line.Type = "action"
	line.Speaker = ""
	line.Text = "林青是小雨的母亲。"
	facts = idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
	require.Len(t, facts, 1)
	require.Equal(t, "parent_of", facts[0].Relation)
	require.Equal(t, b, *facts[0].ObjectID)
}

func TestStoryFromAdoptedManuscript(t *testing.T) {
	db, owner := scriptTestDB(t)
	user, pid := scriptActorProject(t, owner)
	actor := scriptActor(user)
	ctx := t.Context()
	identities := bible.NewService(biblewire.ProvideBibleStoreWithObjects(db, nil, nil), time.Now)
	ids := map[string]uuid.UUID{}
	for _, name := range []string{"林青", "小雨", "戒指"} {
		cmd := bible.Command{Key: uuid.New(), RequestID: uuid.New(), ProjectID: pid, Kind: labels.KindCharacter, Action: "create", Character: &bible.CharacterInput{Name: name}}
		if name == "戒指" {
			cmd.Kind = labels.KindProp
			cmd.Character = nil
			cmd.Prop = &labels.PropContent{Name: name}
		}
		made, err := identities.Change(ctx, biblewire.Actor(user), cmd)
		require.NoError(t, err)
		_, err = identities.Change(ctx, biblewire.Actor(user), bible.Command{Key: uuid.New(), RequestID: uuid.New(), ProjectID: pid, EntryID: made.EntryID, ExpectedRevision: made.Revision, Action: "confirm", Kind: made.Kind})
		require.NoError(t, err)
		ids[name] = made.EntryID
	}
	store := scriptStore(db)
	objects := &sourceObjects{data: make(map[string][]byte)}
	sources := app.NewSourceService(store, objects, time.Now)
	_, in := sourceCommand()
	in.ProjectID = pid
	in.Sources[0].Status = domain.SourceStatusReady
	episodes := []string{"💍林青握住戒指。\n林青与小雨结盟。\n林青假扮小雨。\n", "第一场 闪回\n小雨拿起戒指。\n", "林青把戒指交给小雨。\n小雨背叛林青。\n林青推门。\n她原来就是小雨。"}
	text := strings.Join(episodes, "")
	in.Sources[0].Document.Content[0].Content[0].Text = text
	saved, err := sources.Write(ctx, actor, in)
	require.NoError(t, err)
	var spans []domain.EpisodeBoundary
	start := 0
	for i, s := range episodes {
		end := start + len([]rune(s))
		spans = append(spans, domain.EpisodeBoundary{SeqNo: i + 1, Title: "旧约", Start: start, End: end})
		start = end
	}
	formal, err := store.ConfirmSplit(ctx, actor, app.SplitCommand{ProjectID: pid, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: 1, CandidateSetID: saved.SplitSetID, Boundaries: spans}, time.Now().UTC())
	require.NoError(t, err)
	_, err = app.NewAdoptService(store, time.Now).Adopt(ctx, actor, app.AdoptCommand{ProjectID: pid, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: formal.ScriptRevision, ExpectedSplitRevision: formal.SplitRevision})
	require.NoError(t, err)
	ref := evidencepg.ScriptIndexRequest{ActorID: user.ID, OrgID: user.OrgID, ProjectID: pid, VersionID: saved.VersionID}
	var job taskruntime.Job
	require.NoError(t, db.Raw("SELECT kind,business_id,reference FROM infra.task_work WHERE kind=? AND business_id=?", evidencepg.ScriptIndexTask, ref.BusinessID()).Scan(&job).Error)
	_, err = agentwire.EvidenceIndexHandler(db, objects)(ctx, job)
	require.NoError(t, err)
	query := app.OccurrenceQuery{Timeline: true, Relation: "betrays"}
	page, err := store.Occurrences(ctx, actor, pid, query)
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	item := page.Items[0]
	require.True(t, item.Automatic)
	require.NotNil(t, item.Previous)
	require.Equal(t, "allies", item.Previous.Relation)
	require.Equal(t, 1, item.Previous.EpisodeNo)
	require.Equal(t, 0, page.VisibleScenes)
	require.False(t, page.Coverage.Complete)
	require.Equal(t, "episode_passage", item.Evidence[0].Kind)
	query.ThroughEpisode = &formal.Episodes[1].ID
	page, err = store.Occurrences(ctx, actor, pid, query)
	require.NoError(t, err)
	require.Empty(t, page.Items)
	query.Relation = "identity_reveal"
	page, err = store.Occurrences(ctx, actor, pid, query)
	require.NoError(t, err)
	require.Empty(t, page.Items)
	query.ThroughEpisode = nil
	page, err = store.Occurrences(ctx, actor, pid, query)
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	reveal := page.Items[0]
	require.Len(t, reveal.Evidence, 2)
	require.Equal(t, "林青推门。", reveal.Evidence[1].Quote.Text)
	require.NotNil(t, reveal.Previous)
	require.Equal(t, "impersonates", reveal.Previous.Relation)
	require.Equal(t, 1, reveal.Previous.EpisodeNo)
	ring := ids["戒指"]
	query = app.OccurrenceQuery{Timeline: true, SubjectID: &ring, Narrative: "present", Limit: 1}
	page, err = store.Occurrences(ctx, actor, pid, query)
	require.NoError(t, err)
	require.NotEmpty(t, page.Next)
	query.Cursor = page.Next
	page, err = store.Occurrences(ctx, actor, pid, query)
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Equal(t, "hands_over", page.Items[0].Relation)
	require.NotNil(t, page.Items[0].Previous)
	require.Equal(t, 1, page.Items[0].Previous.EpisodeNo)
	page, err = store.Occurrences(ctx, actor, pid, app.OccurrenceQuery{})
	require.NoError(t, err)
	require.Empty(t, page.Items)
	other, _ := scriptActorProject(t, owner)
	_, err = store.Occurrences(ctx, scriptActor(other), pid, query)
	require.Error(t, err)
}

func TestStorySemanticEvidence(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	idx, err := domain.IndexSubjects([]domain.SceneSubject{{ID: a, Name: "林青", Kind: "character", VersionID: uuid.New()}, {ID: b, Name: "小雨", Kind: "character", VersionID: uuid.New()}})
	require.NoError(t, err)
	inline := domain.SceneLine{Key: uuid.New(), Type: "action", Text: "林青推门。她替小雨顶罪。"}
	same := idx.Suggestions([]domain.SceneLine{inline}, domain.SceneDecision{})
	require.Len(t, same, 2)
	require.Equal(t, "shield_motive", same[0].Relation)
	require.Len(t, same[0].Quotes, 2)
	for _, q := range same[0].Quotes {
		require.True(t, inline.CheckQuote(q))
	}
	for _, tc := range []struct {
		context, text, relation string
		subject                 uuid.UUID
	}{
		{"林青推门。", "她替小雨扛下罪名。", "shield_motive", a},
		{"林青与小雨对视。", "后者为了给前者报仇，放弃逃亡。", "revenge_motive", b},
		{"林青与小雨对视。", "她替小雨扛下罪名。", "", uuid.Nil},
		{"林青推门。", "她原来就是小雨。", "identity_reveal", a},
		{"", "林青假扮小雨。", "impersonates", a},
		{"", "林青并不是小雨。", "identity_reveal", a},
		{"", "传闻林青就是小雨。", "", uuid.Nil},
		{"", "林青假装保护小雨。", "", uuid.Nil},
	} {
		lines := []domain.SceneLine{{Key: uuid.New(), Type: "action", Text: tc.context}, {Key: uuid.New(), Type: "action", Text: tc.text}}
		facts := idx.Suggestions(lines, domain.SceneDecision{})
		found := false
		for _, f := range facts {
			if f.ObjectID == nil {
				continue
			}
			require.Equal(t, tc.relation, f.Relation, tc.text)
			require.Equal(t, tc.subject, f.SubjectID)
			if tc.context != "" {
				require.Len(t, f.Quotes, 2)
				require.Equal(t, tc.context, f.Quotes[1].Text)
			}
			if strings.Contains(tc.text, "并不是") {
				require.Equal(t, "negative", f.Polarity)
			}
			found = true
		}
		require.Equal(t, tc.relation != "", found, tc.text)
	}
}
