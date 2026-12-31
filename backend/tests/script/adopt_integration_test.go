package script_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	scriptpg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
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

func TestAdoptedDraftPassagesAndMissingIndexRecovery(t *testing.T) {
	db, owner := scriptTestDB(t)
	for _, tc := range []struct {
		name          string
		legacy, mixed bool
	}{
		{name: "new adoption"},
		{name: "legacy empty publication", legacy: true},
		{name: "legacy partial publication", legacy: true, mixed: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			user, project := scriptActorProject(t, owner)
			actor := scriptActor(user)
			store := scriptStore(db)
			objects := &sourceObjects{data: make(map[string][]byte)}
			sources := app.NewSourceService(store, objects, time.Now)
			_, input := sourceCommand()
			input.ProjectID = project
			const text = "雨停后，渡船驶入芦苇丛。"
			input.Sources[0].Document.Content[0].Content[0].Text = text
			end := len([]rune(text))
			const other = "船头挂着风铃。"
			if tc.mixed {
				_, next := sourceCommand()
				next.Sources[0].Title = "第二章"
				next.Sources[0].Status = domain.SourceStatusReady
				next.Sources[0].Document.Content[0].Content[0].Text = other
				input.Action = domain.SourceActionImport
				input.Sources = append(input.Sources, next.Sources[0])
				end += len([]rune("\n\n" + other))
			}
			saved, err := sources.Write(ctx, actor, input)
			require.NoError(t, err)
			formal, err := store.ConfirmSplit(ctx, actor, app.SplitCommand{
				ProjectID: project, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(),
				ExpectedRevision: 1, CandidateSetID: saved.SplitSetID,
				Boundaries: []domain.EpisodeBoundary{{SeqNo: 1, Title: "归航", Start: 0, End: end}},
			}, time.Now().UTC())
			require.NoError(t, err)
			episode := formal.Episodes[0].ID
			q := evidence.Query{Text: episode.String(), EpisodeID: &episode, Kinds: []string{"episode_passage"}}
			unpublished, err := evidencepg.SearchWithScriptIndex(ctx, db, user.ID, user.OrgID, project, q)
			require.NoError(t, err)
			require.False(t, unpublished.ScriptIndexPending)
			require.Empty(t, unpublished.Items)
			_, err = app.NewAdoptService(store, time.Now).Adopt(ctx, actor, app.AdoptCommand{
				ProjectID: project, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(),
				ExpectedRevision: formal.ScriptRevision, ExpectedSplitRevision: formal.SplitRevision,
			})
			require.NoError(t, err)
			ref := evidencepg.ScriptIndexRequest{ActorID: user.ID, OrgID: user.OrgID, ProjectID: project, VersionID: saved.VersionID}
			if tc.legacy {
				require.NoError(t, owner.Table("workspace.script_evidence_index").Create(map[string]any{
					"project_id": project, "version_id": saved.VersionID, "ready": true,
				}).Error)
				if tc.mixed {
					chunks := evidencepg.ScriptChunks(ref, *saved.Mappings[1].NewSourceID, other)
					require.NoError(t, owner.Table("workspace.script_evidence_chunk").Create(&chunks).Error)
				}
			}
			// Keep the original adoption task in place. A completed task's unique
			// business key cannot be reused for a repair.
			for range 2 {
				status, err := evidencepg.SearchWithScriptIndex(ctx, db, user.ID, user.OrgID, project, q)
				require.NoError(t, err)
				require.True(t, status.ScriptIndexPending)
			}
			query := db.Table("infra.task_work").Select("kind,business_id,reference").
				Where("kind=? AND business_id LIKE ?", evidencepg.ScriptIndexTask, ref.BusinessID()+"%")
			if tc.legacy {
				query = query.Where("business_id <> ?", ref.BusinessID())
			}
			var jobs []taskruntime.Job
			require.NoError(t, query.Scan(&jobs).Error)
			require.Len(t, jobs, 1)
			index := agentwire.EvidenceIndexHandler(db, objects)
			for range 2 {
				_, err = index(ctx, jobs[0])
				require.NoError(t, err)
			}
			result, err := evidencepg.SearchWithScriptIndex(ctx, db, user.ID, user.OrgID, project, q)
			require.NoError(t, err)
			require.False(t, result.ScriptIndexPending)
			require.Len(t, result.Items, len(input.Sources))
			require.Equal(t, text, result.Items[0].Excerpt)
			if tc.mixed {
				require.Equal(t, other, result.Items[1].Excerpt)
			}
			raw, err := evidencepg.Search(db, project, evidence.Query{Text: "芦苇丛", Kinds: []string{"script_source"}})
			require.NoError(t, err)
			require.Empty(t, raw.Items)
			input.Key, input.RequestID, input.Action, input.ExpectedRevision = uuid.New(), uuid.New(), "update", 3
			input.LineageID, input.BaseVersionID = &saved.Mappings[0].LineageID, &saved.VersionID
			input.Sources = input.Sources[:1]
			input.Sources[0].Document.Content[0].Content[0].Text = "未采用的私密修改。"
			draft, err := sources.Write(ctx, actor, input)
			require.NoError(t, err)
			err = sources.VisitAdoptedSourceText(ctx, actor, project, draft.VersionID, nil, func(uuid.UUID, string) error {
				t.Fatal("unadopted body was visited")
				return nil
			})
			require.ErrorIs(t, err, app.ErrConflict)
			current, err := evidencepg.SearchWithScriptIndex(ctx, db, user.ID, user.OrgID, project, q)
			require.NoError(t, err)
			require.Equal(t, result, current)
		})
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
	// Force a failure on the second episode. The first checkpoint must survive.
	writes := 0
	require.NoError(t, db.Callback().Create().Before("gorm:create").Register("test:interrupt", func(tx *gorm.DB) {
		if tx.Statement.Schema != nil && tx.Statement.Schema.Table == "script.episode_analysis" {
			writes++
			if writes == 2 {
				_ = tx.AddError(errors.New("worker interrupted"))
			}
		}
	}))
	_, err = agentwire.EvidenceIndexHandler(db, objects)(ctx, job)
	require.Error(t, err)
	var before, after string
	check := func(dest *string) {
		require.NoError(t, db.Raw("SELECT xmin::text FROM script.episode_analysis WHERE project_id=? AND episode_id=?", project, formal.Episodes[0].ID).Row().Scan(dest))
	}
	check(&before)
	require.NoError(t, db.Callback().Create().Remove("test:interrupt"))
	progress, err := scriptpg.CurrentBookProgress(db, project)
	require.NoError(t, err)
	require.Equal(t, scriptpg.BookProgress{Version: saved.VersionID, Total: 2, Parsed: 1}, progress)
	writes = 0
	require.NoError(t, db.Callback().Create().Before("gorm:create").Register("test:chunks", func(tx *gorm.DB) {
		if tx.Statement.Table == "script_evidence_chunk" {
			writes++
			if writes == 2 {
				_ = tx.AddError(errors.New("interrupted source"))
			}
		}
	}))
	_, err = agentwire.EvidenceIndexHandler(db, objects)(ctx, job)
	require.Error(t, err)
	require.NoError(t, db.Callback().Create().Remove("test:chunks"))
	staged, err := evidencepg.StagedSources(db, ref)
	require.NoError(t, err)
	require.Len(t, staged, 1)
	hidden, err := evidencepg.Search(db, project, evidence.Query{Text: "戒指", EpisodeID: &formal.Episodes[0].ID, Kinds: []string{"episode_passage"}})
	require.NoError(t, err)
	require.Empty(t, hidden.Items)

	_, err = agentwire.EvidenceIndexHandler(db, objects)(ctx, job)
	require.NoError(t, err)
	check(&after)
	require.Equal(t, before, after)
	for _, ep := range formal.Episodes {
		lines, err := store.AnalyzedLines(ctx, scriptActor(actor), ep, domain.ContentSHA([]byte(whole)), whole)
		require.NoError(t, err)
		expected, err := domain.EpisodeLines(ep, whole)
		require.NoError(t, err)
		require.Equal(t, expected, lines)
	}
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
}

func TestLongBookAnalysisResumesAtEpisode61(t *testing.T) {
	db, owner := scriptTestDB(t)
	actor, project := scriptActorProject(t, owner)
	store := scriptStore(db)
	ctx := t.Context()
	objects := &sourceObjects{data: make(map[string][]byte)}
	sources := app.NewSourceService(store, objects, time.Now)
	_, in := sourceCommand()
	const total = 120
	body := "第一场 车站\n小雨：你到了吗？\n旁白：天亮了。\n" + strings.Repeat("雨滴划过玻璃，灯光逐渐亮起。💧\n", 64)
	size := len([]rune(body))
	in.ProjectID = project
	in.Sources[0].Status = domain.SourceStatusReady
	in.Sources[0].Document.Content[0].Content[0].Text = strings.Repeat(body, total)
	saved, err := sources.Write(ctx, scriptActor(actor), in)
	require.NoError(t, err)
	boundaries := make([]domain.EpisodeBoundary, total)
	for i := range boundaries {
		boundaries[i] = domain.EpisodeBoundary{SeqNo: i + 1, Title: fmt.Sprintf("第%d集", i+1), Start: i * size, End: (i + 1) * size}
	}
	formal, err := store.ConfirmSplit(ctx, scriptActor(actor), app.SplitCommand{ProjectID: project, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: 1, CandidateSetID: saved.SplitSetID, Boundaries: boundaries}, time.Now().UTC())
	require.NoError(t, err)
	_, err = app.NewAdoptService(store, time.Now).Adopt(ctx, scriptActor(actor), app.AdoptCommand{ProjectID: project, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: formal.ScriptRevision, ExpectedSplitRevision: formal.SplitRevision})
	require.NoError(t, err)
	ref := evidencepg.ScriptIndexRequest{ActorID: actor.ID, OrgID: actor.OrgID, ProjectID: project, VersionID: saved.VersionID}
	var job taskruntime.Job
	require.NoError(t, db.Raw("SELECT kind,business_id,reference FROM infra.task_work WHERE kind=? AND business_id=?", evidencepg.ScriptIndexTask, ref.BusinessID()).Scan(&job).Error)
	count := 0
	require.NoError(t, db.Callback().Create().Before("gorm:create").Register("test:interrupt61", func(tx *gorm.DB) {
		if tx.Statement.Schema != nil && tx.Statement.Schema.Table == "script.episode_analysis" {
			count++
			if count == 61 {
				_ = tx.AddError(errors.New("worker stopped"))
			}
		}
	}))
	_, err = agentwire.EvidenceIndexHandler(db, objects)(ctx, job)
	require.ErrorContains(t, err, "worker stopped")
	progress, err := scriptpg.CurrentBookProgress(db, project)
	require.NoError(t, err)
	require.Equal(t, 60, progress.Parsed)
	require.Equal(t, total, progress.Total)
	_, err = agentwire.EvidenceIndexHandler(db, objects)(ctx, job)
	require.NoError(t, err)
	require.Equal(t, total+1, count)
	rows, err := scriptpg.AnalysisForVersion(db, project, saved.VersionID)
	require.NoError(t, err)
	require.Len(t, rows, total)
	for _, row := range rows {
		require.Equal(t, 1, row.Headings)
		require.Equal(t, 2, row.Speeches)
		require.Equal(t, 64, row.Actions)
	}

	// Simulate a previously indexed edition with one missing episode checkpoint.
	require.NoError(t, owner.Exec("DELETE FROM script.episode_analysis WHERE project_id=? AND episode_id=?", project, formal.Episodes[0].ID).Error)
	result, err := evidencepg.SearchWithScriptIndex(ctx, db, actor.ID, actor.OrgID, project, evidence.Query{Text: "第1集", Kinds: []string{"episode"}})
	require.NoError(t, err)
	require.False(t, result.ScriptIndexPending)
	ref.AnalysisOnly = true
	var repair taskruntime.Job
	require.NoError(t, db.Raw("SELECT kind,business_id,reference FROM infra.task_work WHERE kind=? AND business_id=?", evidencepg.ScriptIndexTask, ref.BusinessID()).Scan(&repair).Error)
	_, err = agentwire.EvidenceIndexHandler(db, objects)(ctx, repair)
	require.NoError(t, err)
	progress, err = scriptpg.CurrentBookProgress(db, project)
	require.NoError(t, err)
	require.Equal(t, total, progress.Parsed)
	require.Equal(t, total+2, count)
}
