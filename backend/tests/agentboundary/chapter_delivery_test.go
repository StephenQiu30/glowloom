package agentboundary_test

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	scriptobjects "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/objects"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	toolapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	tool "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

// Only the model response and uploaded colored video fixtures are synthetic.
// Every request below goes through a public handler and checks the restored work.
type chapterResponses struct {
	mu                        sync.Mutex
	review, step, storyboards int
	pins                      []evidence.Item
}

func (m *chapterResponses) answer(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var input modelInput
	if err := json.Unmarshal(raw, &input); err != nil {
		return domain.CallResult{}, err
	}
	reply := map[string]any{"model_key": "boundary-fixture", "output": "", "stop_reason": "stop", "usage": map[string]int{"input_tokens": 7, "output_tokens": 2}}
	var question, last string
	for _, item := range input.Messages {
		switch item.Role {
		case "user":
			question += string(item.Content)
		case "tool":
			if err := json.Unmarshal(item.Content, &last); err != nil {
				return domain.CallResult{}, err
			}
		}
	}
	call := func(tool string, args any) {
		reply["tool_calls"] = []any{map[string]any{"id": fmt.Sprintf("chapter-%d-%d", m.review, m.step), "name": "glowloom_" + tool, "arguments": args}}
		reply["stop_reason"] = "tool_use"
	}
	switch {
	case strings.Contains(question, "只返回新对白"):
		if !strings.Contains(question, "这枚银扣很牢固") {
			return domain.CallResult{}, fmt.Errorf("missing original line")
		}
		reply["output"] = "阿禾：这枚红扣很牢固。"
	case strings.Contains(question, "对照两集原文"):
		expected := "这枚银扣很牢固"
		if m.review == 1 {
			expected = "这枚红扣很牢固"
		}
		if !strings.Contains(question, expected) {
			return domain.CallResult{}, fmt.Errorf("missing pinned shot in review %d", m.review)
		}
		m.step++
		switch m.step {
		case 1:
			call(evidence.SearchTool, map[string]any{"occurrences": map[string]any{"relation": "visible", "narrative": "present"}})
		case 2:
			var facts struct {
				Occurrences struct {
					Visible int `json:"visible_scenes"`
				}
			}
			if json.Unmarshal(input.toolResult(), &facts) != nil || facts.Occurrences.Visible != 2 {
				return domain.CallResult{}, fmt.Errorf("missing confirmed on-screen inventory")
			}
			call(evidence.SearchTool, map[string]any{"query": "行李箱", "kinds": []string{"episode_passage"}})
		case 3:
			var originals evidence.Result
			if json.Unmarshal(input.toolResult(), &originals) != nil || len(originals.Items) != 2 || originals.Items[0].ID == originals.Items[1].ID {
				return domain.CallResult{}, fmt.Errorf("missing both full source excerpts")
			}
			m.pins = originals.Items
			call(evidence.ReadTool, m.pins[0].Reference)
		case 4, 5:
			var source struct {
				Citation string
				Items    []evidence.Item
			}
			if json.Unmarshal([]byte(last), &source) != nil || len(source.Items) != 1 || source.Items[0].Reference != m.pins[m.step-4].Reference || source.Citation != fmt.Sprintf("E%d", m.step-2) {
				return domain.CallResult{}, fmt.Errorf("incorrect review citation on step %d: %.185s", m.step, last)
			}
			if m.step == 4 {
				call(evidence.ReadTool, m.pins[1].Reference)
			} else {
				if !strings.Contains(m.pins[0].Excerpt+m.pins[1].Excerpt, "红色") || !strings.Contains(m.pins[0].Excerpt+m.pins[1].Excerpt, "银色") {
					return domain.CallResult{}, fmt.Errorf("mismatched counter-evidence")
				}
				if m.review == 0 {
					reply["output"] = `{"findings":[{"judgment":"contradicted","statement":"第一集站台对白把红扣说成了后集的银扣。","citations":["E1","E2","E3"]}]}`
				} else {
					reply["output"] = `{"findings":[{"judgment":"supported","statement":"站台对白改为红扣，银扣只在返程出现。","citations":["E1","E2","E3"]}]}`
				}
				m.review++
				m.step = 0
			}
		default:
			return domain.CallResult{}, fmt.Errorf("extra evidence read")
		}
	default:
		if !strings.Contains(string(raw), "铜扣红箱") {
			return domain.CallResult{}, fmt.Errorf("lost approved prop")
		}
		name := "出发"
		line := "这枚银扣很牢固。"
		if strings.Contains(string(raw), "车厢内") {
			name = "返程"
			line = "银扣换好了。"
		}
		cards := []map[string]string{}
		for i, size := range []string{"全景", "中景", "特写"} {
			body := "阿禾提着行李箱。\n景别：" + size
			if i == 1 {
				body += "\n对白：阿禾：" + line
			}
			cards = append(cards, map[string]string{"kind": "shot", "title": name + " · " + size, "text": body})
		}
		text, _ := json.Marshal(map[string]any{"cards": cards, "reply": "本集分镜已完成"})
		reply["output"] = string(text)
		m.storyboards++
	}
	encoded, err := json.Marshal(reply)
	return domain.CallResult{Status: domain.CallStatusCompleted, Result: encoded}, err
}

func (s *chapterStudio) runSkill(t *testing.T, name, goal string, input map[string]any) (string, runtimeclient.RunSnapshot) {
	t.Helper()
	return s.runSkillUntil(t, name, goal, input, "completed")
}

func (s *chapterStudio) runSkillUntil(t *testing.T, name, goal string, input map[string]any, want string) (string, runtimeclient.RunSnapshot) {
	t.Helper()
	var methods []domain.SkillVersion
	s.request(t, "/agent/skills", nil, &methods, 200)
	var digest string
	for _, sk := range methods {
		if sk.BuiltinName == name {
			digest = sk.ResourceHash
		}
	}
	require.Len(t, digest, 64)
	var session runtimeclient.SessionView
	s.request(t, "/agent/sessions", map[string]any{"request_id": uuid.NewString(), "title": goal, "canvas_id": s.canvas}, &session, 201)
	var run runtimeclient.AcceptedRun
	path := "/agent/sessions/" + session.Id + "/runs"
	input["model_key"] = "boundary-fixture"
	input["builtin_skills"] = []map[string]string{{"name": name, "digest": digest}}
	s.request(t, path, map[string]any{"request_id": uuid.NewString(), "canvas_id": s.canvas, "input": boundaryDraft(goal), "expected_execution_revision": 0, "budget_micros": 1000000, "manifest": input}, &run, 202)
	url := s.public.URL + "/api/projects/" + s.project.String() + path + "/" + run.RootRunId
	return url, waitState(t, s.public.Client(), url, want)
}

func (s *chapterStudio) episode(t *testing.T, chapter int, refs []app.EpisodeReference) (app.EpisodeProduction, app.EpisodeAssembly, app.SceneTimeline) {
	t.Helper()
	path := "/agent/episodes/" + s.episodes[chapter].ID.String()
	var plan app.EpisodeProduction
	decode(t, requestJSON(t, s.public.Client(), "PUT", s.public.URL+"/api/projects/"+s.project.String()+path+"/production", app.EpisodeSettings{References: refs}, nil, 200), &plan)
	require.NotEmpty(t, plan.Continuity)
	require.Len(t, plan.Scenes, 1)
	for range 2 {
		s.runSkill(t, "drama-scene-shots", "制作整集分镜", map[string]any{"script_episode": map[string]any{"episode_id": plan.EpisodeID, "continuity": plan.Continuity}})
	}
	s.request(t, path+"/production", nil, &plan, 200)
	require.Len(t, plan.Scenes[0].Deliveries, 1)
	choice := app.EpisodeAssembly{Continuity: plan.Continuity, Commands: []uuid.UUID{plan.Scenes[0].Deliveries[0].CommandID}}
	var preview app.SceneTimeline
	s.request(t, path+"/timeline", choice, &preview, 200)
	require.Len(t, preview.Shots, 3)
	return plan, choice, preview
}

func (s *chapterStudio) recheck(t *testing.T, node uuid.UUID, want string) string {
	t.Helper()
	viewed, err := evidencepg.Read(s.business, s.project, evidence.Reference{Kind: "canvas_node", ID: node, Part: 1})
	require.NoError(t, err)
	require.Len(t, viewed.Items, 1)
	require.Contains(t, viewed.Items[0].Excerpt, "很牢固")
	url, review := s.runSkill(t, "episode-continuity-review", "请对照两集原文，跨集审稿并核对所选第一集镜头的扣子。", map[string]any{"project_evidence": viewed.Items[0].Reference, "studio_context": map[string]any{"episode_id": s.episodes[0].ID}})
	require.Contains(t, fmt.Sprint(review.MessagesPage), want)
	require.Contains(t, fmt.Sprint(review.MessagesPage), "[E1] [E2] [E3]")
	return url
}

func (s *chapterStudio) correctLine(t *testing.T, node uuid.UUID) {
	t.Helper()
	before := s.state(t)
	url, result := s.runSkill(t, "canvas-shot-field", "只把站台对白的银扣改为红扣", map[string]any{"shot_field": "dialogue", "canvas_selection": map[string]any{"canvas_id": s.canvas, "revision": fmt.Sprint(before.CommandDocument.Revision), "commit_seq": fmt.Sprint(before.CommitSeq), "node_ids": []uuid.UUID{node}}})
	path := ""
	for _, event := range result.Events {
		if p, ok := event.Payload["shot_field_proposal"].(map[string]any); ok {
			path = url + "/shot-fields/" + p["id"].(string)
		}
	}
	require.NotEmpty(t, path)
	require.Equal(t, before.CommitSeq, s.state(t).CommitSeq)
	for range 2 {
		requestJSON(t, s.public.Client(), "POST", path, map[string]any{"decision": "adopted"}, nil, 200)
	}
	after := s.state(t)
	require.Equal(t, before.CommandDocument.Revision+1, after.CommandDocument.Revision)
	for _, v := range before.CommandDocument.Nodes {
		next := episodeNode(t, after, v.ID)
		if v.ID != node {
			require.Equal(t, v, next)
			continue
		}
		prior, err := v.TextInput()
		require.NoError(t, err)
		current, err := next.TextInput()
		require.NoError(t, err)
		require.Equal(t, strings.Replace(prior.PlainText, "银扣", "红扣", 1), current.PlainText)
	}
}

func TestOneWorkAcrossChaptersAndSampleRevision(t *testing.T) {
	var model chapterResponses
	s := chapterStudio{episodeStudio: openCreativeStudio(t, true, model.answer)}
	s.setupChapters(t)
	refs := []app.EpisodeReference{{Kind: "prop", EntryID: s.prop, VersionID: s.propVersion, ImageID: &s.images[1], ImageRevision: 1}}
	ref := evidencepg.ScriptIndexRequest{ActorID: s.actor.ID, OrgID: s.actor.OrgID, ProjectID: s.project, VersionID: s.chapters[0].VersionID}
	var index taskruntime.Job
	require.NoError(t, s.admin.Raw("SELECT kind,business_id,reference FROM infra.task_work WHERE kind=? AND business_id=?", evidencepg.ScriptIndexTask, ref.BusinessID()).Scan(&index).Error)
	_, err := agentwire.EvidenceIndexHandler(s.business, scriptobjects.NewRoutedStorage(s.registry, pgmedia.NewStorageRoutes(s.business)))(t.Context(), index)
	require.NoError(t, err)
	first, choice, preview := s.episode(t, 0, refs)
	path := "/agent/episodes/" + first.EpisodeID.String()
	for i := 0; i < 2; i++ {
		shot := preview.Shots[i]
		s.request(t, path+"/takes", app.EpisodeTakeChoice{Continuity: first.Continuity, CommandID: choice.Commands[0], NodeID: shot.NodeID, ShotDigest: shot.ShotDigest, AssetID: s.videos[i], Revision: 1}, nil, 200)
	}
	var live app.SceneTimeline
	s.request(t, path+"/timeline", choice, &live, 200)
	require.Empty(t, live.Digest)
	require.Nil(t, live.Shots[2].AssetID)
	sample := choice
	for i := 0; i < 2; i++ {
		v := live.Shots[i]
		sample.Sample = append(sample.Sample, app.EpisodeSampleShot{NodeID: v.NodeID, ShotDigest: v.ShotDigest, AssetID: s.videos[i], Revision: 1})
	}
	invalid := sample
	invalid.Sample = []app.EpisodeSampleShot{sample.Sample[1], sample.Sample[0]}
	s.request(t, path+"/timeline", invalid, nil, 409)
	invalid.Sample[0] = invalid.Sample[1]
	s.request(t, path+"/timeline", invalid, nil, 422)
	invalid.Sample = sample.Sample[:1]
	s.request(t, path+"/timeline", invalid, nil, 422)
	invalid.Sample = append([]app.EpisodeSampleShot{}, sample.Sample...)
	invalid.Sample[0].Revision++
	s.request(t, path+"/timeline", invalid, nil, 409)
	var cut app.SceneTimeline
	s.request(t, path+"/timeline", sample, &cut, 200)
	require.NotEmpty(t, cut.Digest)
	sample.Digest = cut.Digest
	s.request(t, path+"/timeline", sample, &cut, 200)
	require.NotNil(t, cut.TimelineNodeID)
	require.Len(t, cut.Shots, 2)
	node := episodeNode(t, s.state(t), *cut.TimelineNodeID)
	manual := *node.Config.Timeline
	manual.Clips = slices.Clone(manual.Clips)
	for i, c := range manual.Clips {
		if c.Kind == "subtitle" {
			manual.Clips[i].Text = "列车即将开出"
		}
	}
	manual.Clips[0].DurationMS -= 100
	manual.Clips[0].SourceStartMS = 100
	manual.Tracks = append(slices.Clone(manual.Tracks), graph.TimelineTrack{ID: uuid.New(), Kind: "audio", Label: "人工环境声", Visible: true, Locked: true})
	_, err = canvasfixture.NewEditService(s.cutStore()).Edit(t.Context(), s.collaborator, s.canvas, uuid.NewString(), canvasfixture.EditInput{Operations: []graph.Operation{editorField(t, node, "timeline", map[string]any{"timeline": manual})}})
	require.NoError(t, err)
	// Keep manually edited captions and trim intact while submitting a text change.
	target := live.Shots[1].NodeID
	firstReview := s.recheck(t, target, "存在矛盾")
	s.correctLine(t, target)
	old := readSnapshot(t, s.public.Client(), firstReview)
	require.NotNil(t, old.HistoryIncomplete)
	require.True(t, *old.HistoryIncomplete)
	s.recheck(t, target, "有据支持")
	s.request(t, path+"/timeline", sample, nil, 409)
	var after app.SceneTimeline
	s.request(t, path+"/timeline", choice, &after, 200)
	require.Equal(t, "needs_review", after.Shots[1].Status)
	require.Equal(t, "ready", after.Shots[0].Status)
	require.Nil(t, after.Shots[2].AssetID)
	s.request(t, path+"/takes", app.EpisodeTakeChoice{Continuity: first.Continuity, CommandID: choice.Commands[0], NodeID: target, ShotDigest: after.Shots[1].ShotDigest, AssetID: s.videos[1], Revision: 1, PreviousAssetID: &s.videos[1], PreviousRevision: 1}, nil, 200)
	sample.Sample[1].ShotDigest = after.Shots[1].ShotDigest
	sample.Digest = ""
	second, choice2, preview2 := s.episode(t, 1, refs)
	require.NotEqual(t, first.Continuity, second.Continuity)
	require.NotEqual(t, choice.Commands, choice2.Commands)
	require.NotEqual(t, preview.Shots[0].NodeID, preview2.Shots[0].NodeID)
	require.Equal(t, first.Definitions, second.Definitions)
	var reopened app.SceneTimeline
	s.request(t, path+"/timeline", sample, &reopened, 200)
	require.Equal(t, cut.TimelineNodeID, reopened.TimelineNodeID)
	require.Positive(t, reopened.ExportRevision)
	require.Equal(t, &manual, episodeNode(t, s.state(t), *cut.TimelineNodeID).Config.Timeline)
	s.sampleExport(t, reopened)
	model.mu.Lock()
	defer model.mu.Unlock()
	require.Equal(t, 2, model.review)
	require.Equal(t, 2, model.storyboards)
	var count int64
	require.NoError(t, s.admin.Raw("SELECT count(*) FROM ai.request WHERE project_id=?", s.project).Scan(&count).Error)
	require.Zero(t, count, "adopting existing local shots must not create a paid task")
}

// Reopen both exports through a fresh HTTP reader, and decode the entire edit.
func (s *chapterStudio) sampleExport(t *testing.T, cut app.SceneTimeline) {
	t.Helper()
	s.verifyCut(t, cut, "两镜样片", []cutColor{{12, 255, 0, 0}, {2, 0, 0, 0}, {15, 0, 128, 0}}, func(xml string) {
		// The 50fps original retains the 100ms source trim (5 source frames).
		require.Contains(t, xml, `start="1/10s" duration="1/2s"`)
		require.Contains(t, xml, "列车即将开出", "the author kept the previously edited timeline and caption")
	})
}

func (s *chapterStudio) verifyCut(t *testing.T, cut app.SceneTimeline, title string, runs []cutColor, checkProject func(string)) {
	t.Helper()
	for _, kind := range []tool.OutputKind{tool.OutputVideo, tool.OutputFCPXML} {
		job := recoverEpisodeJob(t, s.episodeStudio, toolapp.CreateInput{CanvasID: s.canvas, NodeID: *cut.TimelineNodeID, Revision: cut.ExportRevision, OutputKind: kind, Settings: &tool.ExportSettings{FileName: title, Destination: "local", Resolution: 720}})
		s.render(t, job.ID)
		reader := s.newExports(t)
		path := reader.URL + "/api/media-exports/" + job.ID.String()
		query := "?project_id=" + s.project.String()
		var done tool.ExportJob
		decode(t, requestJSON(t, reader.Client(), "GET", path+query, nil, nil, 200), &done)
		require.Equal(t, tool.Succeeded, done.Status)
		body := requestJSON(t, reader.Client(), "GET", path+"/download"+query, nil, nil, 200)
		if kind == tool.OutputVideo {
			file := filepath.Join(t.TempDir(), "sample.mp4")
			require.NoError(t, os.WriteFile(file, body, 0600))
			frames, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-xerror", "-i", file, "-vf", "crop=32:32,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-").Output()
			require.NoError(t, err)
			checkCutFrames(t, frames, runs...)
			retainFixture(t, ".mp4", body)
			continue
		}
		z, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
		require.NoError(t, err)
		var xml string
		media := 0
		for _, f := range z.File {
			if strings.HasSuffix(f.Name, "Info.fcpxml") {
				file, err := f.Open()
				require.NoError(t, err)
				data, err := io.ReadAll(file)
				require.NoError(t, err)
				require.NoError(t, file.Close())
				verifyProjectDTD(t, data)
				xml = string(data)
			}
			if strings.HasSuffix(f.Name, ".mp4") {
				media++
			}
		}
		require.Equal(t, len(cut.Shots), media)
		require.Equal(t, len(cut.Shots), strings.Count(xml, "<asset-clip "))
		checkProject(xml)
		retainFixture(t, ".zip", body)
	}
}
