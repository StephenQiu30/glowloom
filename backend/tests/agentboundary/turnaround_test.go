package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	setting "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

// A creator chooses one confirmed appearance. Kill the process once before
// approval and once after order acceptance. A ready image stays a candidate.
func TestCharacterTurnaroundApprovalRestartAndAdoption(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	ledger, _ := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	model := agentfixture.PublishImageModel(t, ledger)
	provider := agentfixture.ImageReceipts(t, 1)
	objects, _ := episodeObjects(t, env)
	gateway := &aigateway.Runtime{DB: env.db, Provider: provider, Objects: objects}
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	owner := bible.NewService(biblewire.ProvideBibleStoreWithObjects(db, objects, nil), time.Now)
	author := biblewire.Actor(actor)
	pid := scope.ProjectID
	char := bible.Command{Action: "create", ProjectID: pid, Kind: setting.KindCharacter, Character: &bible.CharacterInput{Name: "阿禾", Description: "靛蓝风衣", Definition: setting.CharacterDefinition{MultiViewPrompt: "保留银色纽扣"}}, Key: uuid.New(), RequestID: uuid.New()}
	role, err := owner.Change(t.Context(), author, char)
	require.NoError(t, err)
	current := func() bible.Detail {
		t.Helper()
		v, err := owner.Find(t.Context(), author, pid, setting.KindCharacter, role.EntryID)
		require.NoError(t, err)
		return v
	}
	look := current().Current.Character.Looks[0].ID
	pin := app.TurnaroundTarget{EntryID: role.EntryID, VersionID: role.VersionID, ExpectedRevision: role.Revision, LookID: &look}
	var calls atomic.Int32
	boundary := agentwire.NewBoundary(db, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		for _, offered := range in.Tools {
			switch strings.TrimPrefix(offered.Name, "glowloom_") {
			case "catalog_models", "operation_quote", "operation_task", "operation_propose":
			default:
				return domain.CallResult{}, fmt.Errorf("unexpected tool %q", offered.Name)
			}
		}
		n := calls.Add(1)
		if n == 1 {
			if !strings.Contains(string(raw), "output_count=1") {
				return domain.CallResult{}, fmt.Errorf("missing single-image context")
			}
			return in.call(n, "operation_quote", map[string]any{"model_key": model.Name, "capability": model.Capability, "mode": "text2image", "prompt": "中性背景", "output_count": 1, "params": map[string]string{"size": "1K"}})
		}
		var id struct {
			ID uuid.UUID `json:"operation_id"`
		}
		if n != 2 || json.Unmarshal(in.toolResult(), &id) != nil || id.ID == uuid.Nil {
			return domain.CallResult{}, fmt.Errorf("missing single quote at %d", n)
		}
		return in.call(n, "operation_propose", id)
	}).WithGateway(gateway).WithProjectDefinitions(owner)
	var child *os.Process
	env.started = func(p *os.Process) { child = p }
	client, runs, session := openPublicApproval(t, env, actor, scope, boundary)
	start := func(target app.TurnaroundTarget, want int) runtimeclient.AcceptedRun {
		t.Helper()
		var run runtimeclient.AcceptedRun
		in := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "input": boundaryDraft("给阿禾生成一张角色三视图"), "manifest": map[string]any{"character_turnaround": target, "model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10}, "budget_micros": 10000000}
		data := requestJSON(t, client, http.MethodPost, runs, in, nil, want)
		if want == 202 {
			decode(t, data, &run)
		}
		return run
	}
	start(pin, 409)
	role, err = owner.Change(t.Context(), author, bible.Command{ProjectID: pid, Action: "confirm", Kind: setting.KindCharacter, EntryID: role.EntryID, ExpectedRevision: role.Revision, Key: uuid.New(), RequestID: uuid.New()})
	require.NoError(t, err)
	pin.ExpectedRevision = role.Revision
	wrong := pin
	other := uuid.New()
	wrong.LookID = &other
	start(wrong, 409)
	require.Zero(t, calls.Load())
	run := start(pin, 202)
	path := runs + "/" + run.RootRunId
	sheet := "/character-turnaround"
	restart := func() {
		t.Helper()
		require.NoError(t, child.Kill())
		var next string
		client, next, _ = openPublicApproval(t, env, actor, scope, boundary)
		runs = next
		path = strings.Split(next, "/sessions/")[0] + "/sessions/" + session.Id + "/runs/" + run.RootRunId
	}
	proposal := waitState(t, client, path, "waiting_approval").State.Proposal
	require.NotNil(t, proposal)
	var quote struct {
		ID uuid.UUID `json:"operation_id"`
	}
	raw, err := json.Marshal(proposal.Candidate)
	require.NoError(t, err)
	decode(t, raw, &quote)
	require.NotEqual(t, uuid.Nil, quote.ID)
	read := func() app.TurnaroundResult {
		t.Helper()
		var result app.TurnaroundResult
		decode(t, requestJSON(t, client, "GET", path+sheet, nil, nil, 200), &result)
		require.Equal(t, pin, result.Target)
		return result
	}
	require.Equal(t, "not_ordered", read().Status)
	require.Zero(t, provider.Sends)
	restart()
	decision := domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: proposal.AuthorizationRevision, ProposalID: uuid.MustParse(proposal.ProposalId), CandidateHash: proposal.CandidateHash}
	requestJSON(t, client, "POST", path+"/commands", decision, nil, 200)
	waitState(t, client, path, "completed")
	restart()
	requestJSON(t, client, "POST", path+"/commands", decision, nil, 200)
	pending := read()
	require.Equal(t, quote.ID, *pending.OperationID)
	require.Nil(t, pending.Image)
	requestJSON(t, client, "POST", path+sheet, app.TurnaroundImage{AssetID: uuid.New(), AssetRevision: 1}, nil, 409)
	creation := aigateway.Creation{Runtime: gateway}
	for range 2 {
		_, e := creation.Execute(t.Context(), taskruntime.Job{BusinessID: quote.ID.String()})
		require.NoError(t, e)
		require.NoError(t, gateway.Deliver(t.Context(), quote.ID))
	}
	require.Equal(t, 1, provider.Sends)
	require.EqualValues(t, 2, calls.Load())
	candidate := read()
	require.Equal(t, "candidate", candidate.Status)
	require.NotNil(t, candidate.Image)
	require.Equal(t, role.Revision, current().Head.Revision)
	require.Empty(t, current().Current.Character.Looks[0].References)
	changed := *candidate.Image
	changed.AssetID = uuid.New()
	requestJSON(t, client, "POST", path+sheet, changed, nil, 409)
	changed = *candidate.Image
	changed.AssetRevision++
	requestJSON(t, client, "POST", path+sheet, changed, nil, 409)
	var adopted app.TurnaroundResult
	for range 2 {
		decode(t, requestJSON(t, client, "POST", path+sheet, *candidate.Image, nil, 200), &adopted)
		require.Equal(t, "adopted", adopted.Status)
		require.Equal(t, adopted, read())
	}
	v := current()
	require.Equal(t, role.Revision+1, v.Head.Revision)
	require.Equal(t, v.Head.ConfirmedVersionID, adopted.ConfirmedVersionID)
	require.Equal(t, role.VersionID, *v.Current.PreviousID)
	require.Equal(t, char.Character.Definition, v.Current.Character.Definition)
	refs := v.Current.Character.Looks[0].References
	require.Len(t, refs, 2)
	require.Equal(t, []setting.ImageRole{setting.RolePrimary, setting.RoleTurnaround}, []setting.ImageRole{refs[0].Role, refs[1].Role})
	require.Equal(t, refs[0].Media, refs[1].Media)
	require.Equal(t, candidate.Image.AssetID, refs[0].Media.AssetID)
	require.NotEqual(t, uuid.Nil, refs[0].Media.RenditionID)

	// A different creator decision at an already-reviewed role does not
	// consume the pending quote. The image path is independent and free.
	char.Key, char.RequestID = uuid.New(), uuid.New()
	char.Character = &bible.CharacterInput{Name: "小米", Description: "红色外套"}
	second, err := owner.Change(t.Context(), author, char)
	require.NoError(t, err)
	head, err := owner.Find(t.Context(), author, pid, setting.KindCharacter, second.EntryID)
	require.NoError(t, err)
	appearance := head.Current.Character.Looks[0].ID
	revise := func(cmd bible.Command) {
		t.Helper()
		cmd.EntryID, cmd.ProjectID, cmd.ExpectedRevision = second.EntryID, pid, second.Revision
		cmd.Kind, cmd.Key, cmd.RequestID = setting.KindCharacter, uuid.New(), uuid.New()
		var editErr error
		second, editErr = owner.Change(t.Context(), author, cmd)
		require.NoError(t, editErr)
	}
	revise(bible.Command{Action: "references", LookID: &appearance, References: []bible.ReferenceInput{{Role: setting.RoleSide, AssetID: candidate.Image.AssetID}}})
	revise(bible.Command{Action: "confirm"})
	calls.Store(0)
	alternative := start(app.TurnaroundTarget{EntryID: second.EntryID, VersionID: second.VersionID, ExpectedRevision: second.Revision, LookID: &appearance}, 202)
	another := runs + "/" + alternative.RootRunId
	pendingApproval := waitState(t, client, another, "waiting_approval").State.Proposal
	require.NotNil(t, pendingApproval)
	bindPath := strings.Split(runs, "/sessions/")[0] + "/characters/" + second.EntryID.String() + "/turnaround"
	existing := app.BindCharacterImage{TurnaroundImage: *candidate.Image, VersionID: second.VersionID, ExpectedRevision: second.Revision, LookID: &appearance}
	var bound app.TurnaroundResult
	for range 2 {
		decode(t, requestJSON(t, client, "POST", bindPath, existing, nil, 200), &bound)
		require.Equal(t, "adopted", bound.Status)
		require.Nil(t, bound.OperationID)
	}
	head, err = owner.Find(t.Context(), author, pid, setting.KindCharacter, second.EntryID)
	require.NoError(t, err)
	require.Equal(t, second.Revision+1, head.Head.Revision)
	require.Equal(t, head.Head.ConfirmedVersionID, bound.ConfirmedVersionID)
	preserved := head.Current.Character.Looks[0].References
	require.Len(t, preserved, 3)
	var roles []setting.ImageRole
	for _, ref := range preserved {
		roles = append(roles, ref.Role)
	}
	require.ElementsMatch(t, []setting.ImageRole{setting.RolePrimary, setting.RoleSide, setting.RoleTurnaround}, roles)
	stale := domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: pendingApproval.AuthorizationRevision, ProposalID: uuid.MustParse(pendingApproval.ProposalId), CandidateHash: pendingApproval.CandidateHash}
	requestJSON(t, client, "POST", another+"/commands", stale, nil, 409)
	require.Equal(t, 1, provider.Sends)
	requestJSON(t, client, "GET", another+sheet, nil, nil, 200)
	require.Equal(t, adopted, read())
}
