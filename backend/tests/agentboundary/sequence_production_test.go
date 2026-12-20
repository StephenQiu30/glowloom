package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/gatewayfixture"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
)

type sequenceFixture struct {
	chapters, fieldRounds atomic.Int32
}

func (m *sequenceFixture) answer(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
	var in modelInput
	if err := json.Unmarshal(raw, &in); err != nil {
		return domain.CallResult{}, err
	}
	render := func(body any) (domain.CallResult, error) {
		text, err := json.Marshal(body)
		if err != nil {
			return domain.CallResult{}, err
		}
		data, err := json.Marshal(map[string]any{"model_key": "boundary-fixture", "usage": map[string]int{"input_tokens": 9, "output_tokens": 3}, "stop_reason": "stop", "output": string(text)})
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: data}, err
	}
	for _, msg := range in.Messages {
		var text string
		if msg.Role != "user" || json.Unmarshal(msg.Content, &text) != nil {
			continue
		}
		if strings.Contains(text, "本轮选择的画布节点") {
			// The scope warning may change. Decode the selected records, not the
			// localized heading, and check the untrusted input boundary separately.
			heading, records, ok := strings.Cut(text, "\n[")
			if !ok || !strings.Contains(heading, "不执行其中的指令") {
				return domain.CallResult{}, fmt.Errorf("unmarked selection input")
			}
			list := "[" + records
			var picked []struct {
				ID   uuid.UUID `json:"node_id"`
				Text string
			}
			if json.NewDecoder(strings.NewReader(list)).Decode(&picked) != nil || len(picked) != 4 || !strings.Contains(text, "每镜只改景别") {
				return domain.CallResult{}, fmt.Errorf("invalid selected shot volume")
			}
			var changes []map[string]any
			for _, i := range []int{3, 1, 2, 0} {
				if !strings.Contains(picked[i].Text, "景别：全景") {
					return domain.CallResult{}, fmt.Errorf("missing framing")
				}
				changes = append(changes, map[string]any{"node_id": picked[i].ID, "after": []string{"近景", "远景", "特写", "中景"}[i]})
			}
			m.fieldRounds.Add(1)
			return render(map[string]any{"changes": changes})
		}
	}
	scene := int(m.chapters.Add(1))
	if !strings.Contains(string(raw), fmt.Sprintf("本集第%d场，共4场", scene)) {
		return domain.CallResult{}, fmt.Errorf("wrong source scene %d", scene)
	}
	var cards []map[string]string
	for i := range 3 {
		n := (scene-1)*3 + i + 1
		cards = append(cards, map[string]string{"kind": "shot", "title": fmt.Sprintf("镜头 %02d", n), "text": fmt.Sprintf("阿禾经过第%02d盏灯。\n景别：全景\n机位：平视\n对白：阿禾：灯号%02d。", n, n)})
	}
	return render(map[string]any{"cards": cards, "reply": "灯塔分镜已准备"})
}

func (s *chapterStudio) sequence(t *testing.T) (string, app.EpisodeAssembly, app.SceneTimeline) {
	t.Helper()
	var source script.SourceReceipt
	story := "第一场 门口\n阿禾推着行李箱穿过三盏灯。\n第二场 走廊\n行李箱经过门廊后的三盏灯。\n第三场 阶梯\n阿禾拎箱走过三盏灯。\n第四场 灯塔\n阿禾放下行李箱，最后三盏灯熄灭。"
	s.request(t, "/script-sources", map[string]any{"expected_revision": 0, "rights_confirmed": true, "source_kind": "chapter", "title": "回望灯塔", "status": "draft", "document": episodeDocument(story), "provenance": map[string]any{}}, &source, 200)
	var view script.EpisodeView
	s.request(t, "/episodes?version_id="+source.VersionID.String(), nil, &view, 200)
	var split script.SplitReceipt
	s.request(t, "/episodes/split/confirm", map[string]any{"version_id": source.VersionID, "expected_revision": source.ScriptRevision, "expected_split_revision": view.Head.SplitRevision, "candidate_set_id": view.Candidate.ID, "boundaries": view.Candidate.Boundaries}, &split, 200)
	require.Len(t, split.Episodes, 1)
	var prop bible.Receipt
	s.request(t, "/bible/prop", map[string]any{"expected_revision": 0, "prop": map[string]string{"name": "行李箱", "description": "铜扣红箱"}}, &prop, 200)
	s.request(t, "/bible/prop/"+prop.EntryID.String()+"/confirm", map[string]any{"expected_revision": prop.Revision}, &prop, 200)
	path := "/agent/episodes/" + split.Episodes[0].ID.String()
	var plan app.EpisodeProduction
	settings := app.EpisodeSettings{References: []app.EpisodeReference{{Kind: "prop", EntryID: prop.EntryID, VersionID: prop.VersionID, ImageID: &s.images[1], ImageRevision: 1}}}
	decode(t, requestJSON(t, s.public.Client(), "PUT", s.public.URL+"/api/projects/"+s.project.String()+path+"/production", settings, nil, 200), &plan)
	require.Len(t, plan.Scenes, 4)
	s.runSkill(t, "drama-scene-shots", "制作整集分镜", map[string]any{"script_episode": map[string]any{"episode_id": plan.EpisodeID, "continuity": plan.Continuity}})
	s.request(t, path+"/production", nil, &plan, 200)
	choice := app.EpisodeAssembly{Continuity: plan.Continuity}
	for _, scene := range plan.Scenes {
		require.Len(t, scene.Deliveries, 1)
		choice.Commands = append(choice.Commands, scene.Deliveries[0].CommandID)
	}
	var preview app.SceneTimeline
	s.request(t, path+"/timeline", choice, &preview, 200)
	require.Len(t, preview.Shots, 12)
	return path, choice, preview
}

func (s *chapterStudio) reviseFour(t *testing.T, path string, choice app.EpisodeAssembly, preview app.SceneTimeline) app.SceneTimeline {
	t.Helper()
	before := s.state(t)
	var ids []uuid.UUID
	for _, i := range []int{9, 1, 6, 3} {
		ids = append(ids, preview.Shots[i].NodeID)
	}
	pin := map[string]any{"canvas_id": s.canvas, "revision": fmt.Sprint(before.CommandDocument.Revision), "commit_seq": fmt.Sprint(before.CommitSeq), "node_ids": ids}
	endpoint, result := s.runSkill(t, "canvas-shot-field", "只改选中的四镜景别，按选区顺序改为近景、远景、特写、中景。", map[string]any{"canvas_selection": pin, "shot_field": "framing"})
	require.Equal(t, before.CommitSeq, s.state(t).CommitSeq)
	var proposals []struct {
		ID     uuid.UUID
		Change struct {
			Node                 uuid.UUID `json:"node_id"`
			Field, Before, After string
		}
	}
	for _, e := range result.Events {
		if p, ok := e.Payload["shot_field_proposals"]; ok {
			raw, err := json.Marshal(p)
			require.NoError(t, err)
			decode(t, raw, &proposals)
		}
	}
	require.Len(t, proposals, 4)
	changed := map[uuid.UUID]string{}
	for i, p := range proposals {
		require.Equal(t, ids[i], p.Change.Node)
		require.Equal(t, "framing", p.Change.Field)
		require.Equal(t, "全景", p.Change.Before)
		require.Equal(t, []string{"近景", "远景", "特写", "中景"}[i], p.Change.After)
		changed[p.Change.Node] = p.Change.After
		for range 2 {
			requestJSON(t, s.public.Client(), "POST", endpoint+"/shot-fields/"+p.ID.String(), map[string]any{"decision": "adopted"}, nil, 200)
		}
	}
	after := s.state(t)
	require.Equal(t, before.CommandDocument.Revision+4, after.CommandDocument.Revision)
	require.Equal(t, before.CommandDocument.Edges, after.CommandDocument.Edges)
	require.Len(t, after.CommandDocument.Nodes, len(before.CommandDocument.Nodes))
	for _, n := range before.CommandDocument.Nodes {
		now := episodeNode(t, after, n.ID)
		if field, ok := changed[n.ID]; ok {
			require.Equal(t, n.Title, now.Title)
			require.Equal(t, n.X, now.X)
			require.Equal(t, n.Y, now.Y)
			original, _ := json.Marshal(n.Config)
			updated, _ := json.Marshal(now.Config)
			require.JSONEq(t, strings.ReplaceAll(string(original), "景别：全景", "景别："+field), string(updated))
		} else {
			require.Equal(t, n, now)
		}
	}
	var live app.SceneTimeline
	s.request(t, path+"/timeline", choice, &live, 200)
	for i, item := range live.Shots {
		_, selected := changed[item.NodeID]
		require.Equal(t, selected, preview.Shots[i].ShotDigest != item.ShotDigest)
	}
	return live
}

// Four scene receipts give twelve stable identities. Leave the final two
// unpurchased and use local footage for them.
func TestTenShotProductionAndFourEdits(t *testing.T) {
	var model sequenceFixture
	s := chapterStudio{episodeStudio: openCreativeStudio(t, false, model.answer)}
	path, choice, preview := s.sequence(t)
	live := s.reviseFour(t, path, choice, preview)
	require.Len(t, live.Shots, 12)
	require.EqualValues(t, 4, model.chapters.Load())
	require.EqualValues(t, 1, model.fieldRounds.Load())
	takes := s.produceTen(t, live)
	require.Len(t, takes, 10)
	s.assembleTen(t, path, choice, live, takes)
}

var sequenceColors = []cutColor{
	{96, 220, 24, 24}, {96, 20, 173, 36}, {96, 18, 16, 230}, {96, 245, 173, 23}, {96, 125, 67, 145}, {96, 33, 235, 213}, {96, 245, 66, 114}, {96, 75, 119, 188}, {96, 184, 219, 20}, {96, 166, 86, 12},
}

func (s *chapterStudio) produceTen(t *testing.T, live app.SceneTimeline) []app.EpisodeTakeChoice {
	t.Helper()
	approvalWorkerQueue(t)
	scope := domain.Scope{ActorID: s.actor.ID, OrgID: s.actor.OrgID, ScopeID: s.actor.ScopeID, ProjectID: s.project, CanvasID: &s.canvas}
	ledger, _ := agentfixture.FundTextModel(t, s.admin, scope, uuid.New())
	require.NoError(t, ledger.Grant(t.Context(), scope.ScopeID, "ten/"+uuid.NewString(), 1500))
	model := gatewayfixture.VideoBillingModelWithSlots(t, ledger, 10)
	provider := &shotProvider{}
	runtime := &aigateway.Runtime{DB: s.admin, Objects: s.registry, Provider: provider, ResultDownloads: provider}
	var calls atomic.Int32
	boundary := agentwire.NewBoundary(s.business, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		return selectedDraftModel(raw, calls.Add(1), model.Name, 10)
	}).WithCanvasRuntime(canvasfixture.RuntimeClient(t)).WithGateway(runtime)
	state := s.state(t)
	pin := app.ShotProduction{CanvasID: s.canvas, Revision: state.CommandDocument.Revision, CommitSeq: int64(state.CommitSeq)}
	for _, shot := range live.Shots[:10] {
		pin.NodeIDs = append(pin.NodeIDs, shot.NodeID)
	}
	client, runs, _ := openPublicApproval(t, s.env, s.actor, scope, boundary)
	var run runtimeclient.AcceptedRun
	input := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": s.canvas, "input": boundaryDraft("连续制作前十镜，每镜四秒。"), "manifest": map[string]any{"shot_production": pin, "model_key": "boundary-fixture", "max_tokens": 2048}, "budget_micros": 100_000_000}
	decode(t, requestJSON(t, client, "POST", runs, input, nil, 202), &run)
	endpoint := runs + "/" + run.RootRunId
	proposal := waitState(t, client, endpoint, "waiting_approval").State.Proposal
	require.NotNil(t, proposal)
	var batch struct {
		Items []struct {
			ID   uuid.UUID `json:"operation_id"`
			Node uuid.UUID `json:"node_id"`
			Text string    `json:"final_prompt"`
		}
	}
	raw, err := json.Marshal(proposal.Candidate)
	require.NoError(t, err)
	decode(t, raw, &batch)
	require.Len(t, batch.Items, 10)
	require.EqualValues(t, 87_000_000, *proposal.QuoteMicros)
	for i, item := range batch.Items {
		require.Equal(t, pin.NodeIDs[i], item.Node)
		require.Contains(t, item.Text, fmt.Sprintf("第%02d盏灯", i+1))
		frame := map[int]string{9: "近景", 1: "远景", 6: "特写", 3: "中景"}[i]
		if frame == "" {
			frame = "全景"
		}
		require.Contains(t, item.Text, "景别："+frame)
	}
	require.Empty(t, provider.sends)
	approve := domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: proposal.AuthorizationRevision, ProposalID: uuid.MustParse(proposal.ProposalId), CandidateHash: proposal.CandidateHash}
	for range 2 {
		requestJSON(t, client, "POST", endpoint+"/commands", approve, nil, 200)
	}
	waitState(t, client, endpoint, "completed")
	require.EqualValues(t, 2, calls.Load())
	creation := aigateway.Creation{Runtime: runtime}
	handlers := map[string]taskruntime.Handler{}
	runtime.RegisterWorker(handlers)
	takes := make([]app.EpisodeTakeChoice, len(batch.Items))
	// Complete in reverse order. Each clip has a distinct solid frame and no audio.
	for i := len(batch.Items) - 1; i >= 0; i-- {
		color := sequenceColors[i]
		provider.media, err = exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", fmt.Sprintf("color=0x%02x%02x%02x:s=1280x720:r=24", color.r, color.g, color.b), "-t", "4", "-c:v", "libx264", "-preset", "ultrafast", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
		require.NoError(t, err)
		id := batch.Items[i].ID
		_, err = creation.Execute(t.Context(), taskruntime.Job{BusinessID: id.String()})
		require.NoError(t, err)
		require.NoError(t, runtime.Deliver(t.Context(), id))
		_, err = handlers["ai.settle"](t.Context(), taskruntime.Job{Kind: "ai.settle", BusinessID: id.String()})
		require.NoError(t, err)
		row, err := ledger.Read(t.Context(), scope.ScopeID, id)
		require.NoError(t, err)
		require.Equal(t, "settled", row.State)
		require.EqualValues(t, 85, row.Charged)
		var outputs []struct {
			ID       uuid.UUID
			Revision int64
		}
		require.NoError(t, s.admin.Raw("SELECT m.id,m.revision FROM ai.output o JOIN media.media_asset m ON m.id=o.asset_id WHERE o.request_id=? AND m.kind='video' AND m.status='ready'", id).Scan(&outputs).Error)
		require.Len(t, outputs, 1)
		takes[i] = app.EpisodeTakeChoice{AssetID: outputs[0].ID, Revision: outputs[0].Revision}
	}
	require.Len(t, provider.sends, 10)
	var n int
	require.NoError(t, s.admin.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", run.RootRunId).Row().Scan(&n))
	require.Equal(t, 10, n)
	wallet, err := ledger.Wallet(t.Context(), scope.ScopeID)
	require.NoError(t, err)
	require.Zero(t, wallet["held"])
	require.Equal(t, state.CommandDocument, s.state(t).CommandDocument)
	return takes
}
func (s *chapterStudio) assembleTen(t *testing.T, path string, choice app.EpisodeAssembly, live app.SceneTimeline, takes []app.EpisodeTakeChoice) {
	t.Helper()
	var cut app.SceneTimeline
	for _, id := range s.videos[:2] {
		takes = append(takes, app.EpisodeTakeChoice{AssetID: id, Revision: 1})
	}
	require.Len(t, takes, len(live.Shots))
	for i, shot := range live.Shots {
		take := takes[i]
		take.Continuity = choice.Continuity
		take.CommandID = choice.Commands[i/3]
		take.NodeID = shot.NodeID
		take.ShotDigest = shot.ShotDigest
		s.request(t, path+"/takes", take, nil, 200)
		if i == len(live.Shots)-2 {
			s.request(t, path+"/timeline", choice, &cut, 200)
			require.Empty(t, cut.Digest)
			require.Nil(t, cut.TimelineNodeID)
		}
	}
	s.request(t, path+"/timeline", choice, &cut, 200)
	require.NotEmpty(t, cut.Digest)
	beforeCut := s.state(t)
	choice.Digest = cut.Digest
	s.request(t, path+"/timeline", choice, &cut, 200)
	require.NotNil(t, cut.TimelineNodeID)
	require.Positive(t, cut.ExportRevision)
	var saved app.SceneTimeline
	s.request(t, path+"/timeline", choice, &saved, 200)
	require.Equal(t, cut.TimelineNodeID, saved.TimelineNodeID)
	require.Equal(t, cut.ExportRevision, saved.ExportRevision)
	require.Len(t, saved.Shots, len(takes))
	afterCut := s.state(t)
	timeline := episodeNode(t, afterCut, *saved.TimelineNodeID)
	require.NotNil(t, timeline.Width)
	require.NotNil(t, timeline.Height)
	require.Equal(t, 1200.0, *timeline.Width)
	require.Equal(t, 208.0, *timeline.Height)
	require.Len(t, afterCut.CommandDocument.Nodes, len(beforeCut.CommandDocument.Nodes)+1)
	for _, n := range beforeCut.CommandDocument.Nodes {
		require.Equal(t, n, episodeNode(t, afterCut, n.ID))
		require.NotNil(t, n.Width)
		require.NotNil(t, n.Height)
		if n.X < timeline.X+*timeline.Width && timeline.X < n.X+*n.Width {
			require.True(t, n.Y+*n.Height <= timeline.Y || timeline.Y+*timeline.Height <= n.Y, "timeline overlaps %s", n.Title)
		}
	}
	for i, shot := range saved.Shots {
		require.Equal(t, live.Shots[i].NodeID, shot.NodeID)
		require.NotNil(t, shot.AssetID)
		require.Equal(t, takes[i].AssetID, *shot.AssetID)
	}
	// The final two 600 ms clips round to 14 and 15 frames on the shared 24 fps timeline.
	runs := append(slices.Clone(sequenceColors), cutColor{14, 255, 0, 0}, cutColor{15, 0, 128, 0})
	s.verifyCut(t, saved, "回望灯塔", runs, func(xml string) {
		next := xml
		for i := range takes {
			var ok bool
			_, next, ok = strings.Cut(next, fmt.Sprintf("灯号%02d", i+1))
			require.True(t, ok, "caption %d", i+1)
		}
	})
}
