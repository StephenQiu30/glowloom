package agentboundary_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image/jpeg"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/gatewayfixture"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func followupVideoModel(t *testing.T, store *gatewaypg.Store, model gateway.Model) gateway.Model {
	t.Helper()
	model.ID, model.Name, model.Protocol = uuid.New(), "followup-"+uuid.NewString(), "media"
	model.Capability, model.Modes, model.OutputPolicy = "video.generate", []string{"image2video"}, "provider_success_v1"
	model.Parameters = map[string]gateway.Parameter{"duration": {Type: "integer", Enum: []json.RawMessage{json.RawMessage("5")}}}
	model.Price.Output, model.Price.Request = 0, 100000
	require.NoError(t, store.PublishModel(t.Context(), model))
	cfg := catalog.ProviderConfig{AdapterKey: "openrouter", BaseURL: "https://openrouter.ai/api/v1", Region: "overseas", Capabilities: []string{"video"}, TimeoutSeconds: 30, ConcurrencyLimit: 1, RateLimitPerMin: 60}
	raw, err := json.Marshal(cfg)
	require.NoError(t, err)
	route := gateway.Route{ID: uuid.New(), ModelID: model.ID, Supplier: uuid.New(), Credential: uuid.New(), Group: uuid.NewString(), Protocol: "media", BaseURL: cfg.BaseURL, UpstreamModel: "fixture", Purchase: model.Price, DriverConfig: raw}
	require.NoError(t, store.PublishRoute(t.Context(), route, []byte("synthetic"), "fixture", 100, 10000))
	return model
}

// The scripted model knows no asset ID. It can use only the verified image in
// its current context and the quote returned by the actual business MCP.
func TestPublicImageFollowupRequiresNewVideoApproval(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	store, text := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	image := agentfixture.PublishImageModel(t, store)
	video := followupVideoModel(t, store, text)
	pair := gatewayfixture.FrameVideoModel(t, store)
	require.NoError(t, store.Grant(t.Context(), scope.ScopeID, "frame-pair/"+uuid.NewString(), 200))
	provider := agentfixture.ImageReceipts(t, 2)
	objects, _ := episodeObjects(t, env)
	runtimeDB := agentfixture.BusinessDatabase(t, env.adminURL)
	runtime := &aigateway.Runtime{DB: env.db, Provider: provider, Objects: objects}
	var calls, background atomic.Int32
	var discussing atomic.Bool
	var child *os.Process
	env.started = func(p *os.Process) { child = p }
	assetPattern := regexp.MustCompile(`"asset_id":"([0-9a-f-]{36})"`)
	boundary := agentwire.NewBoundary(runtimeDB, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		for _, offered := range in.Tools {
			if strings.TrimPrefix(offered.Name, "glowloom_") == "operation_result_reference" {
				return domain.CallResult{}, fmt.Errorf("private reader exposed")
			}
		}
		if discussing.Load() {
			background.Add(1)
			return completed(`{"output":"将说明分成标题和正文。","usage":{"input_tokens":14,"output_tokens":9},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
		}
		n := calls.Add(1)
		switch n {
		case 1:
			return in.call(n, "operation_quote", map[string]any{"model_key": image.Name, "capability": image.Capability, "mode": "text2image", "prompt": "车站", "output_count": 2, "params": map[string]string{"size": "1K"}})
		case 2, 5, 7, 9:
			var id struct {
				ID uuid.UUID `json:"operation_id"`
			}
			if json.Unmarshal(in.toolResult(), &id) != nil || id.ID == uuid.Nil {
				return domain.CallResult{}, fmt.Errorf("missing quote %d", n)
			}
			return in.call(n, "operation_propose", id)
		case 3:
			for _, offered := range in.Tools {
				if strings.Contains(offered.Name, "operation_") || strings.HasPrefix(offered.Name, "glowloom_canvas") {
					return domain.CallResult{}, fmt.Errorf("unrequested tool during review %q", offered.Name)
				}
			}
			if !strings.Contains(string(raw), "data:image/jpeg;base64,") {
				return domain.CallResult{}, fmt.Errorf("original never reached the model")
			}
			for _, msg := range in.Messages {
				if msg.Role != "user" {
					continue
				}
				var parts []struct {
					Image struct{ URL string } `json:"image_url"`
				}
				if json.Unmarshal(msg.Content, &parts) != nil {
					continue
				}
				for _, part := range parts {
					text, ok := strings.CutPrefix(part.Image.URL, "data:image/jpeg;base64,")
					if !ok {
						continue
					}
					data, err := base64.StdEncoding.DecodeString(text)
					if err != nil {
						return domain.CallResult{}, err
					}
					cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
					if err != nil || cfg.Width <= cfg.Height {
						return domain.CallResult{}, fmt.Errorf("unexpected candidate %dx%d", cfg.Width, cfg.Height)
					}
					return completed(`{"output":"第二张图的宽度略大于高度。","usage":{"input_tokens":9,"output_tokens":3},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
				}
			}
		case 6, 8:
			for _, msg := range in.Messages {
				if msg.Role != "user" {
					continue
				}
				var body string
				if json.Unmarshal(msg.Content, &body) != nil || !strings.Contains(body, "不要交换两端") {
					continue
				}
				matches := assetPattern.FindAllStringSubmatch(body, -1)
				if len(matches) != 2 {
					continue
				}
				frames := []any{map[string]string{"media_asset_id": matches[0][1], "role": "first_frame"}, map[string]string{"media_asset_id": matches[1][1], "role": "last_frame"}}
				return in.call(n, "operation_quote", map[string]any{"model_key": pair.Name, "capability": pair.Capability, "mode": "image2video", "prompt": "列车入站", "params": map[string]any{"duration": 4, "resolution": "720p", "ratio": "16:9"}, "media_inputs": frames})
			}
		case 4:
			for _, msg := range in.Messages {
				if msg.Role != "user" {
					continue
				}
				var body string
				if json.Unmarshal(msg.Content, &body) != nil {
					continue
				}
				match := assetPattern.FindStringSubmatch(body)
				if len(match) != 2 {
					continue
				}
				return in.call(n, "operation_quote", map[string]any{"model_key": video.Name, "capability": video.Capability, "mode": "image2video", "prompt": "镜头推进", "params": map[string]int{"duration": 5}, "media_inputs": []any{map[string]string{"media_asset_id": match[1], "role": "first_frame"}}})
			}
		}
		return domain.CallResult{}, fmt.Errorf("unexpected model request or missing image at turn %d", n)
	}).WithGateway(runtime).WithMediaObjects(mediaobjects.NewRoutedReadObjects(objects))
	client, base, stopRelay := servePublicApproval(t, env, actor, scope, boundary)
	runs, session := newApprovalSession(t, client, base, scope)
	start := func(goal string, version any) (string, uuid.UUID) {
		var accepted runtimeclient.AcceptedRun
		input := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": version, "input": boundaryDraft(goal), "manifest": map[string]any{"model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10}, "budget_micros": 10000000}
		decode(t, requestJSON(t, client, http.MethodPost, runs, input, nil, http.StatusAccepted), &accepted)
		return runs + "/" + accepted.RootRunId, uuid.MustParse(accepted.RootRunId)
	}
	first, _ := start("生成两张车站图片", 0)
	proposal := waitState(t, client, first, "waiting_approval").State.Proposal
	require.NotNil(t, proposal)
	var candidate struct {
		ID uuid.UUID `json:"operation_id"`
	}
	raw, err := json.Marshal(proposal.Candidate)
	require.NoError(t, err)
	decode(t, raw, &candidate)
	require.NotEqual(t, uuid.Nil, candidate.ID)
	decision := domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: proposal.AuthorizationRevision, ProposalID: uuid.MustParse(proposal.ProposalId), CandidateHash: proposal.CandidateHash}
	requestJSON(t, client, http.MethodPost, first+"/commands", decision, nil, http.StatusOK)
	original := waitState(t, client, first, "completed")
	previous := original.State
	creation := aigateway.Creation{Runtime: runtime}
	_, err = creation.Execute(t.Context(), taskruntime.Job{BusinessID: candidate.ID.String()})
	require.NoError(t, err)
	require.NoError(t, runtime.Deliver(t.Context(), candidate.ID))
	task, err := creation.Task(t.Context(), actor, scope.ProjectID, candidate.ID)
	require.NoError(t, err)
	require.Len(t, task.Outputs, 2)
	var initial, second uuid.UUID
	for _, out := range task.Outputs {
		require.NotNil(t, out.MediaAssetID)
		var assetRevision int64
		require.NoError(t, env.db.Raw("SELECT revision FROM media.media_asset WHERE project_id=? AND id=?", scope.ProjectID, *out.MediaAssetID).Row().Scan(&assetRevision))
		require.Positive(t, assetRevision)
		require.Equal(t, assetRevision, out.MediaAssetRevision)
		if out.Sequence == 0 {
			initial = *out.MediaAssetID
		}
		if out.Sequence == 1 && out.MediaAssetID != nil {
			second = *out.MediaAssetID
		}
	}
	require.NotEqual(t, uuid.Nil, second)
	// Move the image approval outside the protected tail. Ask an unrelated
	// writing method to review the text before a cold restart.
	discussing.Store(true)
	revision := previous.ExecutionRevision
	for i := 1; i <= 9; i++ {
		path, _ := start(fmt.Sprintf("第%d段说明请采用短标题，正文分段，给出文字建议。", i), revision)
		revision = waitState(t, client, path, "completed").State.ExecutionRevision
	}
	require.Eventually(t, func() bool {
		var intervals int
		return env.db.Raw("SELECT count(*) FROM agent.context_summaries WHERE session_id=? AND invalidated_at IS NULL AND from_seq=1 AND through_seq>=6 AND summary_json->>'shortSessionSnapshot' IS NULL", session.Id).Scan(&intervals).Error == nil && intervals > 0
	}, 4*time.Second, 60*time.Millisecond)
	var methods []domain.SkillVersion
	decode(t, requestJSON(t, client, "GET", base+"/skills", nil, nil, 200), &methods)
	const method = "proposal-questions"
	var digest string
	for _, m := range methods {
		if m.Enabled && m.BuiltinName == method {
			digest = m.ResourceHash
		}
	}
	require.Len(t, digest, 64)
	var writing runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, "POST", runs, map[string]any{
		"request_id": uuid.NewString(), "expected_execution_revision": revision, "input": boundaryDraft("检查宣传提案还缺少哪些背景。"), "budget_micros": 1000000,
		"manifest": map[string]any{"model_key": "boundary-fixture", "builtin_skills": []map[string]string{{"name": method, "digest": digest}}},
	}, nil, 202), &writing)
	written := waitState(t, client, runs+"/"+writing.RootRunId, "completed")
	require.Contains(t, fmt.Sprint(written.Manifest["builtin_skills"]), digest)
	require.EqualValues(t, 10, background.Load())
	discussing.Store(false)
	stopRelay()
	require.NoError(t, child.Kill())
	client, base, _ = servePublicApproval(t, env, actor, scope, boundary)
	runs = base + "/sessions/" + session.Id + "/runs"
	// The first slot becomes temporarily unavailable before the next read.
	// It cannot renumber the second slot or displace the approved source.
	var prior struct{ Status, Moderation string }
	require.NoError(t, env.db.Raw("SELECT status,moderation_status AS moderation FROM media.media_asset WHERE id=?", initial).Scan(&prior).Error)
	require.NotEmpty(t, prior.Status)
	require.NoError(t, env.db.Exec("UPDATE media.media_asset SET status='processing',moderation_status='pending' WHERE id=?", initial).Error)
	review, reviewRun := start("请复查第二张原图，只核对画幅，不要生成", written.State.ExecutionRevision)
	reviewed := waitState(t, client, review, "completed")
	var reads []string
	require.NoError(t, env.db.Raw("SELECT name FROM agent_business.call_receipt WHERE root_run_id=? AND kind='tool' ORDER BY name", reviewRun).Scan(&reads).Error)
	require.Equal(t, []string{"media_reference_inspect", "operation_result_reference"}, reads)
	var reviewCharges int
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", reviewRun).Row().Scan(&reviewCharges))
	require.Zero(t, reviewCharges)
	require.Equal(t, 1, provider.Sends)
	next, run := start("用第二张做五秒视频", reviewed.State.ExecutionRevision)
	nextProposal := waitState(t, client, next, "waiting_approval").State.Proposal
	require.NotNil(t, nextProposal)
	require.NotEqual(t, proposal.ProposalId, nextProposal.ProposalId)
	raw, err = json.Marshal(nextProposal.Candidate)
	require.NoError(t, err)
	decode(t, raw, &candidate)
	frozen, err := gatewaypg.ReadRunQuoteInputs(t.Context(), env.db, scope.ScopeID, scope.ActorID, run, []uuid.UUID{candidate.ID})
	require.NoError(t, err)
	require.Len(t, frozen, 1)
	require.Equal(t, "image2video", frozen[0].Mode)
	require.EqualValues(t, 5, frozen[0].Params["duration"])
	require.Len(t, frozen[0].References, 1)
	ref := frozen[0].References[0]
	require.Equal(t, "first_frame", ref.Role)
	require.Equal(t, second, ref.ID)
	require.Positive(t, ref.AssetRevision)
	// A confirmation card reads this public task view, never the private input contract.
	detail, err := creation.Task(t.Context(), actor, scope.ProjectID, candidate.ID)
	require.NoError(t, err)
	require.Equal(t, "quoted", string(detail.Status))
	require.NotNil(t, detail.QuoteExpiresAt)
	require.NotNil(t, detail.QuoteMicros)
	require.NotNil(t, nextProposal.QuoteMicros)
	require.Equal(t, *nextProposal.QuoteMicros, *detail.QuoteMicros)
	require.JSONEq(t, `{"duration":5}`, string(detail.Params))
	require.Len(t, detail.Inputs, 2)
	require.Equal(t, "first_frame", detail.Inputs[0].Role)
	require.Equal(t, &second, detail.Inputs[0].MediaAssetID)
	require.Equal(t, "prompt", detail.Inputs[1].Role)
	decline := domain.DecisionInput{RequestID: uuid.New(), Action: "reject", ExpectedAuthorizationRevision: nextProposal.AuthorizationRevision, ProposalID: uuid.MustParse(nextProposal.ProposalId), CandidateHash: nextProposal.CandidateHash}
	requestJSON(t, client, http.MethodPost, next+"/commands", decline, nil, http.StatusOK)
	cancelled := waitState(t, client, next, "cancelled")
	requestJSON(t, client, http.MethodPost, next+"/commands", decline, nil, http.StatusOK)
	var requests int
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", run).Row().Scan(&requests))
	require.Zero(t, requests)
	require.Equal(t, 1, provider.Sends)
	require.EqualValues(t, 5, calls.Load())
	require.NoError(t, env.db.Exec("UPDATE media.media_asset SET status=?,moderation_status=? WHERE id=?", prior.Status, prior.Moderation, initial).Error)
	version := cancelled.State.ExecutionRevision
	for i, goal := range []string{"第一张做尾帧，第二张做首帧，做四秒视频", "第一张做首帧，第二张做尾帧，做四秒视频"} {
		url, runID := start(goal, version)
		want := []uuid.UUID{second, initial}
		if i == 1 {
			want = []uuid.UUID{initial, second}
		}
		probe := &packagingProvider{}
		probe.media, err = exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", []string{"color=c=red:s=1280x720:r=24", "color=c=green:s=1280x720:r=24"}[i], "-t", "4", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
		require.NoError(t, err)
		worker := aigateway.Creation{Runtime: &aigateway.Runtime{DB: env.db, Objects: objects, Provider: probe, ResultDownloads: probe}}
		version = checkApprovedFrames(t, client, url, env, actor, scope, runID, worker, probe, want)
		charge, readErr := store.Read(t.Context(), scope.ScopeID, probe.sends[0])
		require.NoError(t, readErr)
		require.Equal(t, "settled", charge.State)
		require.EqualValues(t, 85, charge.Charged)
	}
	require.EqualValues(t, 9, calls.Load())
	// The same explicit citation can no longer expose a withdrawn version. A
	// prior quoted response or compacted history cannot supply the missing ID.
	require.NoError(t, env.db.Exec("UPDATE media.media_asset SET is_delete=true WHERE id=?", second).Error)
	cited := assistantQuote(t, original)
	var blocked runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, http.MethodPost, runs, map[string]any{
		"request_id": uuid.NewString(), "expected_execution_revision": version, "input": boundaryDraft("请用第二张做五秒视频"),
		"manifest": map[string]any{"model_key": "boundary-fixture"}, "budget_micros": 1000000, "quoted_from": cited,
	}, nil, 202), &blocked)
	reply := waitState(t, client, runs+"/"+blocked.RootRunId, "completed")
	require.Nil(t, reply.State.Proposal)
	require.Contains(t, fmt.Sprint(reply.MessagesPage), "选择")
	require.NotContains(t, fmt.Sprint(reply.MessagesPage), second.String())
	require.EqualValues(t, 9, calls.Load())
	var orders int
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", blocked.RootRunId).Row().Scan(&orders))
	require.Zero(t, orders)
}

// Use the publicly visible task to verify the two ends, then check the same
// positions again at the dispatch boundary after replaying the decision.
func checkApprovedFrames(t *testing.T, client *http.Client, url string, env nodeEnvironment, actor identity.Principal, scope domain.Scope, run uuid.UUID, creation aigateway.Creation, provider *packagingProvider, want []uuid.UUID) int64 {
	t.Helper()
	proposal := waitState(t, client, url, "waiting_approval").State.Proposal
	require.NotNil(t, proposal)
	raw, err := json.Marshal(proposal.Candidate)
	require.NoError(t, err)
	var candidate struct {
		ID uuid.UUID `json:"operation_id"`
	}
	decode(t, raw, &candidate)
	frozen, err := gatewaypg.ReadRunQuoteInputs(t.Context(), env.db, scope.ScopeID, scope.ActorID, run, []uuid.UUID{candidate.ID})
	require.NoError(t, err)
	require.Len(t, frozen, 1)
	task, err := creation.Task(t.Context(), actor, scope.ProjectID, candidate.ID)
	require.NoError(t, err)
	require.Equal(t, "quoted", string(task.Status))
	require.NotNil(t, proposal.QuoteMicros)
	require.Equal(t, proposal.QuoteMicros, task.QuoteMicros)
	require.Len(t, task.Inputs, 3)
	require.Len(t, frozen[0].References, 2)
	for i, key := range []string{"first_frame", "last_frame"} {
		require.Equal(t, key, task.Inputs[i].Role)
		require.Equal(t, &want[i], task.Inputs[i].MediaAssetID)
		require.Equal(t, frozen[0].References[i].AssetRevision, task.Inputs[i].MediaAssetRevision)
		require.Equal(t, key, frozen[0].References[i].Role)
		require.Equal(t, want[i], frozen[0].References[i].ID)
		require.Positive(t, frozen[0].References[i].AssetRevision)
	}
	require.Empty(t, provider.sends)
	decision := domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: proposal.AuthorizationRevision, ProposalID: uuid.MustParse(proposal.ProposalId), CandidateHash: proposal.CandidateHash}
	for range 2 {
		requestJSON(t, client, http.MethodPost, url+"/commands", decision, nil, http.StatusOK)
	}
	state := waitState(t, client, url, "completed")
	for range 2 {
		_, err = creation.Execute(t.Context(), taskruntime.Job{BusinessID: candidate.ID.String()})
		require.NoError(t, err)
		require.NoError(t, creation.Runtime.Deliver(t.Context(), candidate.ID))
		handlers := map[string]taskruntime.Handler{}
		creation.Runtime.RegisterWorker(handlers)
		_, err = handlers["ai.settle"](t.Context(), taskruntime.Job{Kind: "ai.settle", BusinessID: candidate.ID.String()})
		require.NoError(t, err)
	}
	require.Equal(t, []uuid.UUID{candidate.ID}, provider.sends)
	require.Len(t, provider.inputs, 1)
	require.Len(t, provider.inputs[0].References, 2)
	for i, key := range []string{"first_frame", "last_frame"} {
		got := provider.inputs[0].References[i]
		require.Equal(t, key, got.Role)
		require.Equal(t, want[i], got.ID)
		require.Equal(t, frozen[0].References[i].AssetRevision, got.AssetRevision)
	}
	task, err = creation.Task(t.Context(), actor, scope.ProjectID, candidate.ID)
	require.NoError(t, err)
	require.Len(t, task.Outputs, 1)
	require.NotNil(t, task.Outputs[0].MediaAssetID)
	return state.State.ExecutionRevision
}
