package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	manuscript "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

type chapterStudio struct {
	episodeStudio
	prop, propVersion uuid.UUID
	episodes          []manuscript.Episode
	chapters          []script.ReviewSheet
	assemblies        []script.InventoryCommand
}

func (s *chapterStudio) request(t *testing.T, path string, in, out any, status int) {
	t.Helper()
	method := "POST"
	if in == nil {
		method = "GET"
	}
	r := requestJSON(t, s.public.Client(), method, s.public.URL+"/api/projects/"+s.project.String()+path, in, map[string]string{"Idempotency-Key": uuid.NewString()}, status)
	if out != nil {
		decode(t, r, out)
	}
}

func (s *chapterStudio) inventory(t *testing.T, i int) script.InventoryCommand {
	t.Helper()
	var view script.InventoryPreview
	s.request(t, "/script-occurrences/inventory/"+s.episodes[i].ID.String()+"/lines", nil, &view, 200)
	c := script.InventoryCommand{EpisodeID: view.EpisodeID, Key: uuid.New(), Revision: view.Revision, EpisodeRevision: view.EpisodeRevision, VersionID: view.VersionID, BaseVersion: view.BaseVersion, SourceHash: view.SourceHash, AckInvalidate: view.RequiresAck}
	for _, line := range view.Lines {
		c.Choices = append(c.Choices, manuscript.LineChoice{Key: line.Key, Type: line.Suggested})
	}
	return c
}
func (s *chapterStudio) sheet(t *testing.T, i int) script.ReviewSheet {
	t.Helper()
	var out script.ReviewSheet
	var page script.OccurrencePage
	s.request(t, "/script-occurrences/query", script.OccurrenceQuery{EpisodeID: &s.episodes[i].ID, Queue: true}, &page, 200)
	require.Len(t, page.Queue, 1)
	scene := page.Queue[0]
	s.request(t, "/script-occurrences/"+scene.StructureID.String()+"/"+scene.SceneKey.String(), nil, &out, 200)
	return out
}
func (s *chapterStudio) setupChapters(t *testing.T) {
	t.Helper()
	s.setupScript(t, true, "第一场 站台\n阿禾放下行李箱，扣子是红色。\n", "第一场 车厢内\n阿禾提起同一只行李箱，扣子是银色。")
}
func (s *chapterStudio) setupScript(t *testing.T, verifyProp bool, a, b string) {
	t.Helper()
	post := func(path string, body, out any) { s.request(t, path, body, out, 200) }
	var prop bible.Receipt
	post("/bible/prop", map[string]any{"expected_revision": 0, "prop": map[string]string{"name": "行李箱", "description": "铜扣红箱"}}, &prop)
	post("/bible/prop/"+prop.EntryID.String()+"/confirm", map[string]any{"expected_revision": prop.Revision}, &prop)
	s.prop = prop.EntryID
	s.propVersion = prop.VersionID
	var source script.SourceReceipt
	post("/script-sources", map[string]any{"expected_revision": 0, "rights_confirmed": true, "source_kind": "chapter", "title": "回程", "status": "ready", "document": episodeDocument(a + b), "provenance": map[string]any{}}, &source)
	var view script.EpisodeView
	post("/episodes?version_id="+source.VersionID.String(), nil, &view)
	raw, marshalErr := json.Marshal(episodeDocument(a + b))
	require.NoError(t, marshalErr)
	doc, parseErr := manuscript.DecodeRichDocument(raw)
	require.NoError(t, parseErr)
	plain, parseErr := doc.PlainText()
	require.NoError(t, parseErr)
	start := strings.Index(plain, "第一场 车厢内")
	require.Positive(t, start)
	boundary := len([]rune(plain[:start]))
	var split script.SplitReceipt
	post("/episodes/split/confirm", map[string]any{"version_id": source.VersionID, "expected_revision": source.ScriptRevision, "expected_split_revision": view.Head.SplitRevision, "candidate_set_id": view.Candidate.ID, "boundaries": []manuscript.EpisodeBoundary{{SeqNo: 1, Title: "出发", Start: 0, End: boundary}, {SeqNo: 2, Title: "返程", Start: boundary, End: len([]rune(plain))}}}, &split)
	s.episodes = split.Episodes
	require.Len(t, s.episodes, 2)
	var adopted script.AdoptReceipt
	post("/script-versions/"+source.VersionID.String()+"/adopt", map[string]any{"expected_revision": split.ScriptRevision, "expected_split_revision": split.SplitRevision}, &adopted)
	for i := range s.episodes {
		c := s.inventory(t, i)
		want := 2
		if !verifyProp && i == 1 {
			want = 3
		}
		require.Len(t, c.Choices, want)
		require.Equal(t, "heading", c.Choices[0].Type)
		require.Equal(t, "action", c.Choices[1].Type)
		bad := c
		bad.Choices = c.Choices[:1]
		s.request(t, "/script-occurrences/inventory/confirm-lines", bad, nil, 422)
		var accepted, repeated script.StructureReceipt
		post("/script-occurrences/inventory/confirm-lines", c, &accepted)
		post("/script-occurrences/inventory/confirm-lines", c, &repeated)
		require.Equal(t, accepted, repeated)
		require.NotEqual(t, uuid.Nil, accepted.StructureID)
		bad.Choices = append([]manuscript.LineChoice(nil), c.Choices...)
		bad.Choices[1].Type = "voiceover"
		s.request(t, "/script-occurrences/inventory/confirm-lines", bad, nil, 409)
		s.assemblies = append(s.assemblies, c)
		if !verifyProp {
			continue
		}
		sheet := s.sheet(t, i)
		require.Len(t, sheet.Hits, 1)
		require.Len(t, sheet.Lines, 2)
		line := sheet.Lines[1]
		fact := manuscript.OccurrenceDecision{SubjectID: s.prop, Kind: "prop", Relation: "visible", Narrative: "present", Polarity: "positive", Quotes: []manuscript.SceneQuote{{LineKey: line.Key, Field: "text", Start: 0, End: len([]rune(line.Text)), Text: line.Text}}}
		dec := manuscript.SceneDecision{Status: "verified", Reviewed: []uuid.UUID{sheet.Lines[0].Key, line.Key}, Facts: []manuscript.OccurrenceDecision{fact}}
		post("/script-occurrences/decisions", script.ReviewCommand{Key: uuid.New(), ExpectedRevision: sheet.Revision, StructureID: sheet.Position.StructureID, SceneKey: sheet.Position.SceneKey, Decision: dec}, nil)
		s.chapters = append(s.chapters, s.sheet(t, i))
	}
}

// The reviewer must discover the two original versioned lines, not repeat a
// candidate label. The private history becomes unavailable after a correction.
func TestSceneOccurrencesThroughPiAndLiveCorrection(t *testing.T) {
	var s chapterStudio
	var calls atomic.Int32
	var pins []evidence.Reference
	model := func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var input modelInput
		if err := json.Unmarshal(raw, &input); err != nil {
			return domain.CallResult{}, err
		}
		step := calls.Add(1)
		reply := map[string]any{"model_key": "boundary-fixture", "output": "", "stop_reason": "stop", "usage": map[string]int{"input_tokens": 5, "output_tokens": 3}}
		call := func(tool string, args any) {
			reply["tool_calls"] = []any{map[string]any{"id": fmt.Sprintf("proof-%d", step), "name": "glowloom_" + tool, "arguments": args}}
			reply["stop_reason"] = "tool_use"
		}
		switch step {
		case 1:
			call(evidence.SearchTool, map[string]any{"occurrences": map[string]any{"subject_id": s.prop.String()}})
		case 2:
			var result struct {
				Items       []evidence.Item
				Occurrences script.OccurrencePage
			}
			if err := json.Unmarshal(input.toolResult(), &result); err != nil || len(result.Items) != 2 || !result.Occurrences.Coverage.Complete || result.Occurrences.VisibleScenes != 2 {
				return domain.CallResult{}, fmt.Errorf("live projection missing: %.220s", input.toolResult())
			}
			for i, item := range result.Items {
				if item.Kind != "script_line" || item.ID != result.Occurrences.Items[i].Evidence[0].ID || item.Excerpt != s.chapters[i].Lines[1].Text {
					return domain.CallResult{}, fmt.Errorf("incorrect source %d", i)
				}
				pins = append(pins, item.Reference)
			}
			call(evidence.ReadTool, pins[0])
		case 3, 4:
			var text string
			for _, m := range input.Messages {
				if m.Role == "tool" {
					if err := json.Unmarshal(m.Content, &text); err != nil {
						return domain.CallResult{}, err
					}
				}
			}
			var val struct {
				Citation string
				Items    []evidence.Item
			}
			if json.Unmarshal([]byte(text), &val) != nil || val.Citation != fmt.Sprintf("E%d", step-2) || len(val.Items) != 1 || val.Items[0].Reference != pins[step-3] {
				return domain.CallResult{}, fmt.Errorf("incorrect evidence read %d", step)
			}
			if step == 3 {
				call(evidence.ReadTool, pins[1])
			} else {
				reply["output"] = `{"findings":[{"judgment":"contradicted","statement":"行李箱扣子从红色变为银色，原文没有换扣记录。","citations":["E1","E2"]}]}`
			}
		default:
			return domain.CallResult{}, fmt.Errorf("unexpected model step %d", step)
		}
		data, err := json.Marshal(reply)
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: data}, err
	}
	s.episodeStudio = openCreativeStudio(t, true, model)
	s.setupChapters(t)
	var catalog []domain.SkillVersion
	s.request(t, "/agent/skills", nil, &catalog, 200)
	var digest string
	for _, sk := range catalog {
		if sk.BuiltinName == "project-evidence-review" {
			digest = sk.ResourceHash
		}
	}
	require.Len(t, digest, 64)
	var session runtimeclient.SessionView
	s.request(t, "/agent/sessions", map[string]any{"request_id": uuid.NewString(), "title": "跨集审稿", "canvas_id": s.canvas}, &session, 201)
	var run runtimeclient.AcceptedRun
	path := "/agent/sessions/" + session.Id + "/runs"
	s.request(t, path, map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft("核对两集中行李箱扣子的颜色。"), "expected_execution_revision": 0, "budget_micros": 1000000, "manifest": map[string]any{"model_key": "boundary-fixture", "builtin_skills": []map[string]string{{"name": "project-evidence-review", "digest": digest}}}}, &run, 202)
	url := s.public.URL + "/api/projects/" + s.project.String() + path + "/" + run.RootRunId
	snap := waitState(t, s.public.Client(), url, "completed")
	require.Contains(t, fmt.Sprint(snap.MessagesPage), "[E1] [E2]")
	require.EqualValues(t, 4, calls.Load())
	latest := s.sheet(t, 1)
	latest.Decision.Facts[0].Narrative = "dream"
	s.request(t, "/script-occurrences/decisions", script.ReviewCommand{Key: uuid.New(), ExpectedRevision: latest.Revision, StructureID: latest.Position.StructureID, SceneKey: latest.Position.SceneKey, Decision: latest.Decision}, nil, 200)
	hidden := readSnapshot(t, s.public.Client(), url)
	require.NotNil(t, hidden.HistoryIncomplete)
	require.True(t, *hidden.HistoryIncomplete)
	require.Empty(t, hidden.MessagesPage.Items)
	require.Empty(t, hidden.Events)
	changed := s.inventory(t, 1)
	require.True(t, changed.AckInvalidate)
	changed.Choices[1].Type = "voiceover"
	changed.AckInvalidate = false
	s.request(t, "/script-occurrences/inventory/confirm-lines", changed, nil, 409)
	changed.AckInvalidate = true
	s.request(t, "/script-occurrences/inventory/confirm-lines", changed, nil, 200)
	recheck := s.sheet(t, 1)
	require.Equal(t, "context_changed", recheck.Position.Reason)
	require.Equal(t, "verified", s.sheet(t, 0).Position.Status)
	require.Equal(t, strings.TrimSpace(latest.Lines[1].Text), recheck.Lines[1].Text)
}

func TestStudioBookAcrossSessions(t *testing.T) {
	var s chapterStudio
	var calls atomic.Int32
	model := func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var input modelInput
		if err := json.Unmarshal(raw, &input); err != nil {
			return domain.CallResult{}, err
		}
		var text string
		for _, m := range input.Messages {
			if m.Role == "user" {
				text += string(m.Content)
			}
		}
		for _, key := range []string{"episode_progress", "source_index_pending", "unchecked_actions", "unbound_speakers", s.episodes[0].ID.String(), s.episodes[1].ID.String()} {
			if !strings.Contains(text, key) {
				t.Errorf("missing book data %s", key)
			}
		}
		calls.Add(1)
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: json.RawMessage(`{"output":"已读取全剧核对范围","model_key":"boundary-fixture","stop_reason":"stop","usage":{"input_tokens":5,"output_tokens":2}}`)}, nil
	}
	s.episodeStudio = openCreativeStudio(t, true, model)
	s.setupChapters(t)
	for _, goal := range []string{"全剧核对到哪里了？", "接着上次的工作"} {
		var session runtimeclient.SessionView
		s.request(t, "/agent/sessions", map[string]any{"request_id": uuid.NewString(), "title": "全剧核对", "canvas_id": s.canvas}, &session, 201)
		var run runtimeclient.AcceptedRun
		path := "/agent/sessions/" + session.Id + "/runs"
		s.request(t, path, map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft(goal), "expected_execution_revision": 0, "budget_micros": 1000000, "manifest": map[string]any{"model_key": "boundary-fixture", "studio_context": map[string]any{}}}, &run, 202)
		waitState(t, s.public.Client(), s.public.URL+"/api/projects/"+s.project.String()+path+"/"+run.RootRunId, "completed")
	}
	require.EqualValues(t, 2, calls.Load())
}

func TestStorySuggestionsAcrossSessions(t *testing.T) {
	t.Run("rejection", func(t *testing.T) { checkStoryMemory(t, false) })
	t.Run("identity", func(t *testing.T) { checkStoryMemory(t, true) })
}
func checkStoryMemory(t *testing.T, identity bool) {
	relation, goal, episode := "holds", "检查第一集的道具流转", 0
	if identity {
		relation, goal, episode = "identity_reveal", "第二集她的真实身份是谁", 1
	}
	var s chapterStudio
	var calls atomic.Int32
	model := func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var input modelInput
		if err := json.Unmarshal(raw, &input); err != nil {
			return domain.CallResult{}, err
		}
		step := calls.Add(1)
		reply := map[string]any{"model_key": "boundary-fixture", "output": "", "stop_reason": "stop", "usage": map[string]int{"input_tokens": 5, "output_tokens": 3}}
		if step%2 == 1 {
			reply["tool_calls"] = []any{map[string]any{"id": fmt.Sprintf("story-%d", step), "name": "glowloom_" + evidence.SearchTool, "arguments": map[string]any{"occurrences": map[string]any{"timeline": true, "relation": relation, "through_episode": s.episodes[episode].ID}}}}
			reply["stop_reason"] = "tool_use"
		} else {
			var result struct {
				Occurrences script.OccurrencePage
				Items       []evidence.Item
			}
			if err := json.Unmarshal(input.toolResult(), &result); err != nil || result.Occurrences.Revision == "" {
				return domain.CallResult{}, fmt.Errorf("missing timeline: %.230s", input.toolResult())
			}
			switch {
			case identity:
				items := result.Occurrences.Items
				if len(items) != 1 || len(items[0].Evidence) != 2 || items[0].Automatic != (step == 2) || items[0].Object == nil || items[0].Object.Name != "小雨" {
					return domain.CallResult{}, fmt.Errorf("identity decision or evidence lost: %.300s", input.toolResult())
				}
				reply["output"] = "第二集有两处身份线索。"
			case step == 2:
				if len(result.Items) != 1 || len(result.Occurrences.Items) != 1 || !result.Occurrences.Items[0].Automatic || result.Occurrences.Items[0].Polarity != "negative" {
					return domain.CallResult{}, fmt.Errorf("expected provisional release: %.300s", input.toolResult())
				}
				reply["output"] = "放下行李箱的动作还需核对。"
			default:
				if len(result.Items) != 0 || len(result.Occurrences.Items) != 0 {
					return domain.CallResult{}, fmt.Errorf("rejected inference resurfaced")
				}
				reply["output"] = "没有已确认的持有记录。"
			}
		}
		data, err := json.Marshal(reply)
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: data}, err
	}
	s.episodeStudio = openCreativeStudio(t, true, model)
	names := []string{"阿禾"}
	if identity {
		s.setupScript(t, false, "第一场 站台\n阿禾假扮小雨。\n", "第一场 车厢内\n阿禾推门。\n她原来就是小雨。")
		names = append(names, "小雨")
	} else {
		s.setupChapters(t)
	}
	for _, name := range names {
		var character bible.Receipt
		s.request(t, "/bible/character", map[string]any{"expected_revision": 0, "character": map[string]string{"name": name}}, &character, 200)
		s.request(t, "/bible/character/"+character.EntryID.String()+"/confirm", map[string]any{"expected_revision": character.Revision}, &character, 200)
	}
	for turn := range 2 {
		var session runtimeclient.SessionView
		s.request(t, "/agent/sessions", map[string]any{"request_id": uuid.NewString(), "title": goal, "canvas_id": s.canvas}, &session, 201)
		path := "/agent/sessions/" + session.Id + "/runs"
		var run runtimeclient.AcceptedRun
		s.request(t, path, map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft(goal), "expected_execution_revision": 0, "budget_micros": 1000000, "manifest": map[string]any{"model_key": "boundary-fixture", "studio_context": map[string]any{}}}, &run, 202)
		waitState(t, s.public.Client(), s.public.URL+"/api/projects/"+s.project.String()+path+"/"+run.RootRunId, "completed")
		if turn == 0 {
			sheet := s.sheet(t, episode)
			require.NotEmpty(t, sheet.Suggestions)
			for _, f := range sheet.Suggestions {
				if f.Relation == relation {
					f.Rejected = !identity
					sheet.Decision.Facts = append(sheet.Decision.Facts, f)
				}
			}
			require.Len(t, sheet.Decision.Facts, 1)
			for _, q := range sheet.Decision.Facts[0].Quotes {
				sheet.Decision.Reviewed = append(sheet.Decision.Reviewed, q.LineKey)
			}
			s.request(t, "/script-occurrences/decisions", script.ReviewCommand{Key: uuid.New(), ExpectedRevision: sheet.Revision, StructureID: sheet.Position.StructureID, SceneKey: sheet.Position.SceneKey, Decision: sheet.Decision}, nil, 200)
		}
	}
	require.EqualValues(t, 4, calls.Load())
}
