package script_test

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	labels "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	scripthttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/http"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

func TestSceneOccurrencesByEpisodeSubjectAndReviewAuthority(t *testing.T) {
	db, owner := scriptTestDB(t)
	user, pid := scriptActorProject(t, owner)
	other, _ := scriptActorProject(t, owner)
	actor := scriptActor(user)
	store := scriptStore(db)
	ctx := t.Context()
	identities := bible.NewService(biblewire.ProvideBibleStoreWithObjects(db, nil, nil), time.Now)
	identity := func(name, alias string, prop bool, prior *bible.Receipt) bible.Receipt {
		cmd := bible.Command{Key: uuid.New(), RequestID: uuid.New(), ProjectID: pid, Kind: labels.KindCharacter, Action: "create", Character: &bible.CharacterInput{Name: name, Aliases: []string{alias}}}
		if prop {
			cmd.Character = nil
			cmd.Kind = labels.KindProp
			cmd.Prop = &labels.PropContent{Name: name, Aliases: []string{alias}}
		}
		if prior != nil {
			cmd.EntryID = prior.EntryID
			cmd.ExpectedRevision = prior.Revision
			cmd.Action = "update"
			cmd.Character.Description = "只更新服装"
		}
		made, err := identities.Change(ctx, biblewire.Actor(user), cmd)
		require.NoError(t, err)
		confirm := bible.Command{Key: uuid.New(), RequestID: uuid.New(), ProjectID: pid, EntryID: made.EntryID, ExpectedRevision: made.Revision, Action: "confirm", Kind: made.Kind}
		done, err := identities.Change(ctx, biblewire.Actor(user), confirm)
		require.NoError(t, err)
		return done
	}
	sister := identity("邱宁", "姐姐", false, nil)
	namesake := identity("李宁", "姐姐", false, nil)
	ring := identity("红戒指", "戒指", true, nil)
	objs := &sourceObjects{data: make(map[string][]byte)}
	sources := app.NewSourceService(store, objs, time.Now)
	episodes := app.NewEpisodeService(store, sources, time.Now)
	first, second := "港口。💍姐姐握住戒指。", "清晨。姐姐：我没有交给他。"
	split := len([]rune(first))
	end := len([]rune(first + second))
	_, input := sourceCommand()
	input.ProjectID = pid
	input.Sources[0].Status = domain.SourceStatusReady
	input.Sources[0].Document.Content[0].Content[0].Text = first + second
	saved, err := sources.Write(ctx, actor, input)
	require.NoError(t, err)
	formal, err := store.ConfirmSplit(ctx, actor, app.SplitCommand{ProjectID: pid, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: 1, CandidateSetID: saved.SplitSetID, Boundaries: []domain.EpisodeBoundary{{SeqNo: 1, Title: "夜渡", End: split}, {SeqNo: 2, Title: "返程", Start: split, End: end}}}, time.Now().UTC())
	require.NoError(t, err)
	scriptRev := formal.ScriptRevision
	var positions []app.ScenePosition
	var drafts []app.StructureCommand
	for i, h := range formal.Episodes {
		item := domain.StructureItem{Type: domain.StructureItemTypeAction, Key: uuid.New(), Content: "💍姐姐握住戒指。", Start: 3, End: split}
		heading := "港口"
		if i == 1 {
			heading = "清晨"
			item = domain.StructureItem{Type: domain.StructureItemTypeDialogue, Kind: domain.DialogueKindVoiceover, Key: uuid.New(), Speaker: "姐姐", Content: "我没有交给他。", Start: split + 3, End: end}
		}
		scene := domain.StructureScene{Key: uuid.New(), SeqNo: 1, Heading: heading, Start: h.Start, End: h.End, Items: []domain.StructureItem{item}}
		c := app.StructureCommand{ProjectID: pid, EpisodeID: h.ID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: scriptRev, ExpectedEpisodeRevision: h.Revision, Document: domain.StructureDocument{Scenes: []domain.StructureScene{scene}}}
		draft, saveErr := episodes.SaveStructure(ctx, actor, c)
		require.NoError(t, saveErr)
		approve := app.StructureCommand{ProjectID: pid, EpisodeID: h.ID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: draft.ScriptRevision, ExpectedEpisodeRevision: draft.EpisodeRevision, BaseStructureVersionNo: draft.VersionNo}
		result, e := episodes.ConfirmStructure(ctx, actor, approve)
		require.NoError(t, e)
		scriptRev = result.ScriptRevision
		c.ExpectedEpisodeRevision = result.EpisodeRevision
		c.BaseStructureVersionNo = result.VersionNo
		drafts = append(drafts, c)
	}
	_, err = store.Occurrences(ctx, actor, pid, app.OccurrenceQuery{})
	require.ErrorIs(t, err, app.ErrNotFound)
	live, err := app.NewAdoptService(store, time.Now).Adopt(ctx, actor, app.AdoptCommand{ProjectID: pid, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: scriptRev, ExpectedSplitRevision: formal.SplitRevision})
	require.NoError(t, err)
	viewer := actor
	router := gin.New()
	scripthttp.RegisterOccurrences(router.Group("/api"), store, func(*gin.Context) (app.Actor, error) { return viewer, nil })
	call := func(path string, in, out any, status int) {
		t.Helper()
		method := "POST"
		if in == nil {
			method = "GET"
		}
		data, e := json.Marshal(in)
		require.NoError(t, e)
		req := httptest.NewRequestWithContext(ctx, method, "/api/projects/"+pid.String()+"/script-occurrences/"+path, bytes.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		require.Equal(t, status, w.Code, w.Body.String())
		require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		if out != nil {
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), out))
		}
	}
	var page app.OccurrencePage
	call("query", app.OccurrenceQuery{Queue: true}, &page, 200)
	require.Equal(t, 2, page.Coverage.Scenes)
	require.Zero(t, page.Coverage.Verified)
	require.Equal(t, 1, page.Coverage.UnboundSpeakers)
	require.Equal(t, 1, page.Coverage.UncheckedActions)
	positions = page.Queue
	require.Len(t, positions, 2)
	sheet := func(i int) app.ReviewSheet {
		var out app.ReviewSheet
		pos := positions[i]
		call(pos.StructureID.String()+"/"+pos.SceneKey.String(), nil, &out, 200)
		return out
	}
	set := func(i int, facts ...domain.OccurrenceDecision) app.ReviewCommand {
		cur := sheet(i)
		return app.ReviewCommand{StructureID: cur.Position.StructureID, SceneKey: cur.Position.SceneKey, Key: uuid.New(), ExpectedRevision: cur.Revision, Decision: domain.SceneDecision{Status: "verified", Facts: facts, Reviewed: []uuid.UUID{cur.Lines[0].Key, cur.Lines[1].Key}}}
	}
	one := sheet(0)
	require.Len(t, one.Hits, 2)
	require.ElementsMatch(t, []uuid.UUID{sister.EntryID, namesake.EntryID}, one.Hits[0].Candidates)
	quote := one.Hits[0].Quote
	require.Equal(t, 1, quote.Start)
	require.Equal(t, "姐姐", quote.Text)
	visible := domain.OccurrenceDecision{Kind: "character", SubjectID: sister.EntryID, Relation: "visible", Polarity: "positive", Narrative: "present", Quotes: []domain.SceneQuote{quote}}
	rejected := visible
	rejected.SubjectID = namesake.EntryID
	rejected.Rejected = true
	holding := visible
	holding.ObjectID = &ring.EntryID
	holding.Relation = "holds"
	holding.Quotes = []domain.SceneQuote{quote, one.Hits[1].Quote}
	bad := set(0, visible)
	bad.Decision.Facts[0].Quotes = []domain.SceneQuote{quote}
	bad.Decision.Facts[0].Quotes[0].Start = 2
	call("decisions", bad, nil, 422)
	initial := set(0, visible, holding, rejected)
	var wg sync.WaitGroup
	var results [2]app.ReviewReceipt
	var errs [2]error
	for i := range results {
		wg.Go(func() { results[i], errs[i] = store.DecideScene(ctx, actor, pid, initial) })
	}
	wg.Wait()
	require.NoError(t, errs[0])
	require.NoError(t, errs[1])
	require.Equal(t, results[0], results[1])
	require.Positive(t, results[0].Revision)
	stale := initial
	stale.Key = uuid.New()
	call("decisions", stale, nil, 409)
	conflict := initial
	conflict.Decision.Status = "pending"
	call("decisions", conflict, nil, 409)
	two := sheet(1)
	voice := visible
	voice.Quotes = []domain.SceneQuote{two.Hits[0].Quote}
	voice.Relation = "voice"
	voice.Narrative = "flashback"
	negated := holding
	negated.Relation = "hands_over"
	negated.Narrative = "flashback"
	negated.Polarity = "negative"
	negated.Quotes = []domain.SceneQuote{{LineKey: two.Lines[1].Key, Field: "text", Start: 1, End: 5, Text: "没有交给"}}
	call("decisions", set(1, voice, negated), nil, 200)
	read := func(q app.OccurrenceQuery) app.OccurrencePage {
		var v app.OccurrencePage
		call("query", q, &v, 200)
		return v
	}
	q := app.OccurrenceQuery{SubjectID: &sister.EntryID, Limit: 2}
	all := read(q)
	require.True(t, all.Coverage.Complete)
	require.Equal(t, 2, all.EpisodeCount)
	require.Equal(t, 2, all.SceneCount)
	require.Equal(t, 1, all.VisibleScenes)
	require.Equal(t, 1, all.VoiceScenes)
	require.NotEmpty(t, all.Next)
	require.Len(t, all.Items, 2)
	q.Cursor = all.Next
	later := read(q)
	require.Len(t, later.Items, 2)
	require.Empty(t, later.Next)
	require.Equal(t, "negative", later.Items[1].Polarity)
	require.Equal(t, split+3, later.Items[1].Evidence[0].SourceStart)
	require.Empty(t, read(app.OccurrenceQuery{SubjectID: &namesake.EntryID}).Items)
	require.Len(t, read(app.OccurrenceQuery{SubjectID: &ring.EntryID}).Items, 2)
	require.Len(t, read(app.OccurrenceQuery{EpisodeID: &positions[1].EpisodeID, SceneKey: &positions[1].SceneKey}).Items, 2)
	require.Len(t, read(app.OccurrenceQuery{ThroughEpisode: &positions[0].EpisodeID, ThroughScene: &positions[0].SceneKey}).Items, 2)
	changed := q
	changed.SubjectID = &ring.EntryID
	call("query", changed, nil, 409)
	viewer = scriptActor(other)
	_, err = store.Occurrences(ctx, viewer, pid, q)
	require.Error(t, err)
	_, err = store.DecideScene(ctx, viewer, pid, initial)
	require.Error(t, err)
	viewer = actor
	newLook := identity("邱宁", "姐姐", false, &sister)
	require.Len(t, read(app.OccurrenceQuery{}).Items, 4)
	call("query", q, nil, 409)
	identity("邱宁", "小宁", false, &newLook)
	lost := read(app.OccurrenceQuery{})
	require.Empty(t, lost.Items)
	require.False(t, lost.Coverage.Complete)
	require.Equal(t, "context_changed", sheet(0).Position.Reason)
	inc := drafts[1]
	inc.Key = uuid.New()
	inc.RequestID = uuid.New()
	inc.ExpectedRevision = live.ScriptRevision
	inc.Document.Scenes[0].Items[0].Content = "我已交给他。"
	_, err = episodes.SaveStructure(ctx, actor, inc)
	require.NoError(t, err)
	require.Equal(t, []uuid.UUID{positions[1].EpisodeID}, read(app.OccurrenceQuery{}).Coverage.Missing)
	var count int64
	require.NoError(t, owner.Table("script.scene_review").Where("project_id=?", pid).Count(&count).Error)
	require.EqualValues(t, 2, count)
}
