package script_test

import (
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

func TestScriptAdoptPGFirstFormalPublicationReplayAndMissingOwnerPreservesOldFacts(t *testing.T) {
	db, owner := scriptTestDB(t)
	actor, pid := scriptActorProject(t, owner)
	store := scriptStore(db)
	objects := &sourceObjects{data: make(map[string][]byte)}
	sources := app.NewSourceService(store, objects, time.Now)
	_, input := sourceCommand()
	input.ProjectID = pid
	input.Sources[0].Status = domain.SourceStatusReady
	input.Sources[0].Document.Content[0].Content[0].Text = "清晨渡轮穿过浓雾，码头渐显。"
	saved, err := sources.Write(t.Context(), scriptActor(actor), input)
	if err != nil {
		t.Fatal(err)
	}
	view, err := store.Episodes(t.Context(), scriptActor(actor), pid, saved.VersionID)
	if err != nil {
		t.Fatal(err)
	}
	formal, err := store.ConfirmSplit(t.Context(), scriptActor(actor), app.SplitCommand{ProjectID: pid, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: 1, CandidateSetID: saved.SplitSetID, Boundaries: view.Candidate.Boundaries}, time.Now().UTC())
	if err != nil {
		t.Fatal(err)
	}
	episodes := evidence.Query{Text: "第1集", Kinds: []string{"episode"}}
	unpublished, err := evidencepg.Search(db, pid, episodes)
	require.NoError(t, err)
	require.Empty(t, unpublished.Items)
	adopt := app.NewAdoptService(store, time.Now)
	command := app.AdoptCommand{ProjectID: pid, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: 2, ExpectedSplitRevision: 1}
	first, err := adopt.Adopt(t.Context(), scriptActor(actor), command)
	if err != nil || !first.Changed || first.ScriptRevision != 3 || first.ProjectRevision != 4 || first.SplitSetID != formal.SplitSetID || first.PreviousVersionID != nil || len(first.Mappings) != 1 || first.Mappings[0].InheritStatus != "not_inherited" {
		t.Fatal("first real adopted content", first, err)
	}
	found, err := evidencepg.Search(db, pid, episodes)
	require.NoError(t, err)
	require.Len(t, found.Items, 1)
	episode := found.Items[0]
	require.Equal(t, formal.Episodes[0].ID, episode.ID)
	require.Equal(t, &saved.VersionID, episode.ParentID)
	require.Equal(t, "character", episode.PositionUnit)
	require.NotNil(t, episode.Start)
	require.NotNil(t, episode.End)
	require.EqualValues(t, 0, *episode.Start)
	require.EqualValues(t, len([]rune(input.Sources[0].Document.Content[0].Content[0].Text)), *episode.End)
	ref := evidencepg.ScriptIndexRequest{ActorID: actor.ID, OrgID: actor.OrgID, ProjectID: pid, VersionID: saved.VersionID}
	var job taskruntime.Job
	if err := db.Raw("SELECT kind,business_id,reference FROM infra.task_work WHERE kind=? AND business_id=?", evidencepg.ScriptIndexTask, ref.BusinessID()).Scan(&job).Error; err != nil || len(job.Reference) == 0 {
		t.Fatal("adopt did not enqueue script indexing", job, err)
	}
	index := agentwire.EvidenceIndexHandler(db, objects)
	for range 2 {
		if _, err := index(t.Context(), job); err != nil {
			t.Fatal("indexing adopted version", err)
		}
	}
	result, err := evidencepg.Search(db, pid, evidence.Query{Text: "渡轮穿过浓雾", Kinds: []string{"script_source"}})
	if err != nil || len(result.Items) != 1 || result.Items[0].Excerpt != "清晨渡轮穿过浓雾，码头渐显。" || result.Items[0].Start == nil || *result.Items[0].Start != 0 {
		t.Fatal("adopted script text not searchable", result, err)
	}
	repeat, err := app.NewAdoptService(scriptStore(db), time.Now).Adopt(t.Context(), scriptActor(actor), command)
	if err != nil || repeat.VersionID != first.VersionID || repeat.ScriptRevision != first.ScriptRevision {
		t.Fatal("permanent original adopt", repeat, err)
	}
	command.Key = uuid.New()
	command.ExpectedRevision = 3
	same, err := adopt.Adopt(t.Context(), scriptActor(actor), command)
	if err != nil || same.Changed || !same.Duplicate || same.ScriptRevision != 3 {
		t.Fatal("same adopted version touch", same, err)
	}
	lineage := saved.Mappings[0].LineageID
	input.Key = uuid.New()
	input.RequestID = uuid.New()
	input.Action = "update"
	input.ExpectedRevision = 3
	input.LineageID = &lineage
	input.BaseVersionID = &saved.VersionID
	input.Sources[0].Document = domain.RichDocument{Type: "doc", Content: []domain.RichDocument{{Type: "paragraph", Content: []domain.RichDocument{{Type: "text", Text: "新的正文"}}}}}
	second, err := sources.Write(t.Context(), scriptActor(actor), input)
	if err != nil {
		t.Fatal(err)
	}
	newView, err := store.Episodes(t.Context(), scriptActor(actor), pid, second.VersionID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.ConfirmSplit(t.Context(), scriptActor(actor), app.SplitCommand{ProjectID: pid, VersionID: second.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: 4, CandidateSetID: second.SplitSetID, Boundaries: newView.Candidate.Boundaries}, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	command.Key = uuid.New()
	command.VersionID = second.VersionID
	command.ExpectedRevision = 5
	command.AckInvalidate = true
	if _, err := adopt.Adopt(t.Context(), scriptActor(actor), command); !errors.Is(err, app.ErrContextUnavailable) {
		t.Fatal("unproved downstream guessed empty", err)
	}
	current, err := sources.Workspace(t.Context(), scriptActor(actor), pid)
	if err != nil || current.State.Revision != 5 || current.State.AdoptedVersionID == nil || *current.State.AdoptedVersionID != saved.VersionID {
		t.Fatal("old adopted facts changed", current, err)
	}
	stillCurrent, err := evidencepg.Read(db, pid, episode.Reference)
	require.NoError(t, err)
	require.Equal(t, []evidence.Item{episode}, stillCurrent.Items)
	var count int64
	if err := owner.Raw(`SELECT count(*) FROM script.review_command WHERE project_id=? AND action='adopt'`, pid).Scan(&count).Error; err != nil || count != 2 {
		t.Fatal("missing owner wrote receipt", count, err)
	}
	if err := owner.Exec("UPDATE script.project_state SET adopted_version_id=NULL WHERE project_id=?", pid).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := index(t.Context(), job); err != nil {
		t.Fatal("late job should finish without reactivating the old version", err)
	}
	withdrawnEpisode, err := evidencepg.Read(db, pid, episode.Reference)
	require.NoError(t, err)
	require.Equal(t, "unavailable", withdrawnEpisode.Status)
	require.Empty(t, withdrawnEpisode.Items)
	removed, err := evidencepg.Read(db, pid, result.Items[0].Reference)
	if err != nil || removed.Status != "unavailable" || len(removed.Items) != 0 {
		t.Fatal("old indexed text was still visible", removed, err)
	}
}

func TestProjectEvidenceLocatesTwoAdoptedEpisodes(t *testing.T) {
	db, owner := scriptTestDB(t)
	actor, project := scriptActorProject(t, owner)
	store := scriptStore(db)
	ctx := t.Context()
	objects := &sourceObjects{data: make(map[string][]byte)}
	sources := app.NewSourceService(store, objects, time.Now)
	_, input := sourceCommand()
	input.ProjectID = project
	input.Sources[0].Status = domain.SourceStatusReady
	firstText, secondText, lastText := "姐姐拿着戒指💍。", "弟弟接过了戒指。", "戒指刻着星星。"
	input.Sources[0].Document.Content[0].Content[0].Text = firstText + secondText
	_, lastSource := sourceCommand()
	lastSource.Sources[0].Title = "第二章"
	lastSource.Sources[0].Status = domain.SourceStatusReady
	lastSource.Sources[0].Document.Content[0].Content[0].Text = lastText
	input.Action = domain.SourceActionImport
	input.Sources = append(input.Sources, lastSource.Sources[0])
	whole := firstText + secondText + "\n\n" + lastText
	saved, err := sources.Write(ctx, scriptActor(actor), input)
	require.NoError(t, err)
	split := len([]rune(firstText))
	formal, err := store.ConfirmSplit(ctx, scriptActor(actor), app.SplitCommand{
		ProjectID: project, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(),
		ExpectedRevision: 1, CandidateSetID: saved.SplitSetID, Boundaries: []domain.EpisodeBoundary{
			{SeqNo: 1, Title: "旧约", Start: 0, End: split},
			{SeqNo: 2, Title: "归还", Start: split, End: len([]rune(whole))},
		},
	}, time.Now().UTC())
	require.NoError(t, err)
	_, err = app.NewAdoptService(store, time.Now).Adopt(ctx, scriptActor(actor), app.AdoptCommand{
		ProjectID: project, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(),
		ExpectedRevision: formal.ScriptRevision, ExpectedSplitRevision: formal.SplitRevision,
	})
	require.NoError(t, err)
	require.Len(t, formal.Episodes, 2)
	for _, label := range []string{"第2集", "归还", formal.Episodes[1].ID.String()} {
		result, err := evidencepg.Search(db, project, evidence.Query{Text: label, Kinds: []string{"episode"}})
		require.NoError(t, err)
		require.Len(t, result.Items, 1)
		item := result.Items[0]
		require.Equal(t, formal.Episodes[1].ID, item.ID)
		require.Equal(t, &saved.VersionID, item.ParentID)
		require.NotNil(t, item.Start)
		require.NotNil(t, item.End)
		require.Equal(t, secondText+"\n\n"+lastText, string([]rune(whole)[*item.Start:*item.End]))
	}
	// Source-local chunks are clipped in canonical Unicode coordinates even when
	// the split falls in the middle of the same stored chunk.
	var job taskruntime.Job
	ref := evidencepg.ScriptIndexRequest{ActorID: actor.ID, OrgID: actor.OrgID, ProjectID: project, VersionID: saved.VersionID}
	require.NoError(t, db.Raw("SELECT kind,business_id,reference FROM infra.task_work WHERE kind=? AND business_id=?", evidencepg.ScriptIndexTask, ref.BusinessID()).Scan(&job).Error)
	_, err = agentwire.EvidenceIndexHandler(db, objects)(ctx, job)
	require.NoError(t, err)
	for i, expected := range [][]string{{firstText}, {secondText, lastText}} {
		scoped := formal.Episodes[i].ID
		result, err := evidencepg.Search(db, project, evidence.Query{Text: "戒指", EpisodeID: &scoped, Kinds: []string{"episode_passage"}})
		require.NoError(t, err)
		require.Len(t, result.Items, len(expected))
		for j, item := range result.Items {
			require.Equal(t, scoped, item.ID)
			require.Equal(t, expected[j], item.Excerpt)
			require.Equal(t, item.Excerpt, string([]rune(whole)[*item.Start:*item.End]))
			reopened, err := evidencepg.Read(db, project, item.Reference)
			require.NoError(t, err)
			require.Equal(t, []evidence.Item{item}, reopened.Items)
		}
	}
	second := formal.Episodes[1].ID
	browse := evidence.Query{EpisodeID: &second, Text: second.String(), Kinds: []string{"episode_passage"}, Limit: 1}
	firstPage, err := evidencepg.Search(db, project, browse)
	require.NoError(t, err)
	require.Len(t, firstPage.Items, 1)
	require.Equal(t, secondText, firstPage.Items[0].Excerpt)
	require.Equal(t, 1, firstPage.NextAfterPart)
	browse.AfterPart = firstPage.NextAfterPart
	secondPage, err := evidencepg.Search(db, project, browse)
	require.NoError(t, err)
	require.Len(t, secondPage.Items, 1)
	require.Equal(t, lastText, secondPage.Items[0].Excerpt)
	require.Zero(t, secondPage.NextAfterPart)
	browse.Text = "戒指"
	_, err = evidencepg.Search(db, project, browse)
	require.ErrorIs(t, err, evidence.ErrInvalid)
	missing, err := evidencepg.MissingPassages(db, evidencepg.Policy{ProjectID: project, ReleaseID: uuid.New()})
	require.NoError(t, err)
	require.NotEmpty(t, missing)
	for _, passage := range missing {
		require.NotEqual(t, "episode", passage.Kind)
		require.NotEqual(t, "episode_passage", passage.Kind)
	}
}
