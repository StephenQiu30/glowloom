package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

// Keep the existing deterministic model but use the real session and original
// assistant message for explicit selection among several approved versions.
type quotedFixture struct {
	fixtureInputs
	reader app.QuoteReader
}

func (f quotedFixture) Prepare(ctx context.Context, a identity.Principal, pid, sid uuid.UUID, raw json.RawMessage, ref *app.QuoteRef, model string) (app.AuthorizedConversationInput, app.ConversationModel, error) {
	input, chosen, err := f.fixtureInputs.Prepare(ctx, a, pid, sid, raw, nil, model)
	if err != nil || ref == nil {
		return input, chosen, err
	}
	quote, err := f.reader.ReadConversationQuote(ctx, a, pid, sid, *ref)
	if err != nil {
		return input, chosen, err
	}
	input.Quote = &quote
	input.InputHash = domain.ContentHash(struct {
		Input string
		Quote app.ConversationQuote
	}{input.InputHash, quote})
	return input, chosen, nil
}

func assistantQuote(t *testing.T, source runtimeclient.RunSnapshot) app.QuoteRef {
	t.Helper()
	for _, message := range source.MessagesPage.Items {
		if message.Kind == "assistant" && message.RunId == source.RootRunId {
			require.NotEmpty(t, message.MessageId)
			return app.QuoteRef{RunID: uuid.MustParse(message.RunId), MessageID: message.MessageId}
		}
	}
	t.Fatal("missing original assistant message")
	return app.QuoteRef{}
}

var imageChoice = regexp.MustCompile(`"asset_id":"([a-f0-9-]{36})"`)

func chosenAsset(in modelInput) (string, bool) {
	for i := len(in.Messages) - 1; i >= 0; i-- {
		msg := in.Messages[i]
		if msg.Role != "user" {
			continue
		}
		var text string
		var parts []struct {
			Text  string               `json:"text"`
			Image struct{ URL string } `json:"image_url"`
		}
		var pixels bool
		if json.Unmarshal(msg.Content, &text) != nil {
			if json.Unmarshal(msg.Content, &parts) != nil {
				continue
			}
			for _, part := range parts {
				pixels = pixels || strings.HasPrefix(part.Image.URL, "data:image/jpeg;base64,")
				text += part.Text
			}
		}
		found := imageChoice.FindStringSubmatch(text)
		if len(found) == 2 {
			return found[1], pixels
		}
	}
	return "", false
}

type editModel struct {
	calls        atomic.Int32
	image, video string
}

func (m *editModel) answer(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
	var in modelInput
	if err := json.Unmarshal(raw, &in); err != nil {
		return domain.CallResult{}, err
	}
	n := m.calls.Add(1)
	switch n {
	case 1:
		return in.call(n, "operation_quote", map[string]any{"model_key": m.image, "mode": "text2image", "capability": "image.generate", "prompt": "雨天的车站", "output_count": 1, "params": map[string]string{"size": "1K"}})
	case 2, 4, 6, 8:
		var op struct {
			ID uuid.UUID `json:"operation_id"`
		}
		if json.Unmarshal(in.toolResult(), &op) != nil || op.ID == uuid.Nil {
			return domain.CallResult{}, fmt.Errorf("invalid quote at %d", n)
		}
		return in.call(n, "operation_propose", op)
	case 3, 5, 7:
		asset, pixels := chosenAsset(in)
		if asset == "" || (n == 3) != pixels {
			return domain.CallResult{}, fmt.Errorf("reference not verified for %d", n)
		}
		ref := map[string]string{"role": "first_frame", "media_asset_id": asset}
		if n == 3 {
			ref["role"] = "reference_image"
			return in.call(n, "operation_quote", map[string]any{"model_key": m.image, "mode": "image2image", "capability": "image.generate", "prompt": "保留车站构图，只把雨天改成晴天", "output_count": 1, "params": map[string]string{"size": "1K"}, "media_inputs": []any{ref}})
		}
		return in.call(n, "operation_quote", map[string]any{"model_key": m.video, "mode": "image2video", "capability": "video.generate", "prompt": "从车站横移", "params": map[string]int{"duration": 5}, "media_inputs": []any{ref}})
	}
	return domain.CallResult{}, fmt.Errorf("unexpected call %d", n)
}

func TestReviewBeforeEditingAndExplicitVersionSelection(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	ledger, planner := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	image := agentfixture.PublishImageModel(t, ledger)
	video := followupVideoModel(t, ledger, planner)
	probe := editModel{image: image.Name, video: video.Name}
	objects, _ := episodeObjects(t, env)
	provider := agentfixture.ImageReceipts(t, 1)
	runtime := &aigateway.Runtime{DB: env.db, Provider: provider, Objects: objects}
	boundary := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), probe.answer).WithGateway(runtime).WithMediaObjects(mediaobjects.NewRoutedReadObjects(objects))
	client, runs, session := openPublicApproval(t, env, actor, scope, boundary)
	var revision int64
	prepare := func(goal string, source *runtimeclient.RunSnapshot) map[string]any {
		t.Helper()
		in := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": revision, "input": boundaryDraft(goal), "manifest": map[string]any{"model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10}, "budget_micros": 10_000_000}
		if source != nil {
			in["quoted_from"] = assistantQuote(t, *source)
		}
		return in
	}
	send := func(goal string, source *runtimeclient.RunSnapshot) string {
		t.Helper()
		in := prepare(goal, source)
		var accepted runtimeclient.AcceptedRun
		decode(t, requestJSON(t, client, http.MethodPost, runs, in, nil, 202), &accepted)
		return runs + "/" + accepted.RootRunId
	}
	decide := func(path, action string, expected uuid.UUID) (uuid.UUID, runtimeclient.RunSnapshot) {
		t.Helper()
		snap := waitState(t, client, path, "waiting_approval")
		p := snap.State.Proposal
		require.NotNil(t, p)
		raw, err := json.Marshal(p.Candidate)
		require.NoError(t, err)
		var op struct {
			ID uuid.UUID `json:"operation_id"`
		}
		decode(t, raw, &op)
		frozen, err := gatewaypg.ReadRunQuoteInputs(t.Context(), env.db, scope.ScopeID, scope.ActorID, uuid.MustParse(snap.RootRunId), []uuid.UUID{op.ID})
		require.NoError(t, err)
		require.Len(t, frozen, 1)
		if expected == uuid.Nil {
			require.Empty(t, frozen[0].References)
		} else {
			require.Len(t, frozen[0].References, 1)
			ref := frozen[0].References[0]
			require.Equal(t, expected, ref.ID)
			require.Positive(t, ref.AssetRevision)
			if action == "approve" {
				require.Equal(t, "reference_image", ref.Role)
			} else {
				require.Equal(t, "first_frame", ref.Role)
			}
		}
		decision := domain.DecisionInput{RequestID: uuid.New(), Action: action, ExpectedAuthorizationRevision: p.AuthorizationRevision, ProposalID: uuid.MustParse(p.ProposalId), CandidateHash: p.CandidateHash}
		requestJSON(t, client, http.MethodPost, path+"/commands", decision, nil, 200)
		state := "completed"
		if action == "reject" {
			state = "cancelled"
		}
		snap = waitState(t, client, path, state)
		revision = snap.State.ExecutionRevision
		return op.ID, snap
	}
	clarify := func(text string, calls int32) {
		t.Helper()
		snap := waitState(t, client, send(text, nil), "completed")
		revision = snap.State.ExecutionRevision
		require.Equal(t, calls, probe.calls.Load())
		require.Contains(t, fmt.Sprint(snap.MessagesPage), "选择")
	}
	archive := func(op uuid.UUID) uuid.UUID {
		t.Helper()
		creation := aigateway.Creation{Runtime: runtime}
		_, err := creation.Execute(t.Context(), taskruntime.Job{BusinessID: op.String()})
		require.NoError(t, err)
		require.NoError(t, runtime.Deliver(t.Context(), op))
		detail, err := creation.Task(t.Context(), actor, scope.ProjectID, op)
		require.NoError(t, err)
		require.Len(t, detail.Outputs, 1)
		require.NotNil(t, detail.Outputs[0].MediaAssetID)
		return *detail.Outputs[0].MediaAssetID
	}
	initial, base := decide(send("生成一张车站图", nil), "approve", uuid.Nil)
	clarify("请复查刚才生成的那张图", 2)
	require.Zero(t, provider.Sends)
	original := archive(initial)
	revised, edit := decide(send("复查刚才生成的那张图，把雨天改成晴天，再生成一张图", nil), "approve", original)
	require.Equal(t, 1, provider.Sends)
	updatedProvider := agentfixture.PixelReceipt(t, 36, 32)
	runtime.Provider = updatedProvider
	updated := archive(revised)
	require.NotEqual(t, original, updated)
	var digests int
	require.NoError(t, env.db.Raw("SELECT count(DISTINCT sha256) FROM media.media_asset WHERE project_id=? AND id IN (?,?) AND status='ready'", scope.ProjectID, original, updated).Row().Scan(&digests))
	require.Equal(t, 2, digests)
	clarify("请用第一张做五秒视频", 4)
	for _, test := range []struct {
		snapshot runtimeclient.RunSnapshot
		asset    uuid.UUID
	}{{base, original}, {edit, updated}} {
		id, _ := decide(send("请用第一张做五秒视频", &test.snapshot), "reject", test.asset)
		var count int
		require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE id=?", id).Row().Scan(&count))
		require.Zero(t, count)
	}
	// A valid assistant message from this project is still private to its session.
	sessions := strings.TrimSuffix(runs, "/"+session.Id+"/runs")
	var other runtimeclient.SessionView
	decode(t, requestJSON(t, client, http.MethodPost, sessions, map[string]any{"request_id": uuid.NewString(), "title": "另一个版本"}, nil, http.StatusCreated), &other)
	foreign := prepare("请用第一张做五秒视频", &base)
	foreign["expected_execution_revision"] = 0
	requestJSON(t, client, http.MethodPost, sessions+"/"+other.Id+"/runs", foreign, nil, http.StatusNotFound)
	require.EqualValues(t, 8, probe.calls.Load())
	require.Equal(t, 1, provider.Sends)
	require.Equal(t, 1, updatedProvider.Sends)
}
