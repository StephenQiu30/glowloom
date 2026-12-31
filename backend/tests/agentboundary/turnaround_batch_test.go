package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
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
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	setting "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	manuscript "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func TestTurnaroundBatchOnlyOrdersChosenPeople(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	ledger, _ := agentfixture.FundTextModel(t, env.db, scope, uuid.New())
	require.NoError(t, ledger.Grant(t.Context(), scope.ScopeID, "fixture/"+uuid.NewString(), 1000))
	model := agentfixture.PublishImageModel(t, ledger)
	provider := agentfixture.ImageReceipts(t, 1)
	objects, _ := episodeObjects(t, env)
	gateway := &aigateway.Runtime{DB: env.db, Provider: provider, Objects: objects}
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	owner := bible.NewService(biblewire.ProvideBibleStoreWithObjects(db, objects, nil), time.Now)
	author := biblewire.Actor(actor)
	pid := scope.ProjectID
	chapter := scriptwire.ProvideServicesWithObjects(db, objects)
	writer := scriptwire.Actor(actor)
	source, err := chapter.Sources.Write(t.Context(), writer, script.SourceCommand{ProjectID: pid, Key: uuid.New(), RequestID: uuid.New(), Action: "create", RightsConfirmed: true, Sources: []script.SourceInput{{Kind: "chapter", Title: "出发", Status: "ready", Document: manuscript.RichDocument{Type: "doc", Content: []manuscript.RichDocument{{Type: "paragraph", Content: []manuscript.RichDocument{{Type: "text", Text: "沈斓穿着红外套。兰姐身穿风衣。"}}}}}}}})
	require.NoError(t, err)
	view, err := chapter.Episodes.Episodes(t.Context(), writer, pid, source.VersionID)
	require.NoError(t, err)
	split, err := chapter.Episodes.ConfirmSplit(t.Context(), writer, script.SplitCommand{ProjectID: pid, VersionID: source.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: source.ScriptRevision, ExpectedSplitRevision: view.Head.SplitRevision, CandidateSetID: view.Candidate.ID, Boundaries: view.Candidate.Boundaries})
	require.NoError(t, err)
	require.Len(t, split.Episodes, 1)
	_, err = chapter.Adopt.Adopt(t.Context(), writer, script.AdoptCommand{ProjectID: pid, VersionID: source.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: split.ScriptRevision, ExpectedSplitRevision: split.SplitRevision})
	require.NoError(t, err)
	wardrobe := map[string]string{"沈斓": "原文造型线索 “沈斓穿着红外套”。待核对参考图。", "兰姐": "原文造型线索 “兰姐身穿风衣”。"}
	create := func(c bible.Command) app.TurnaroundTarget {
		t.Helper()
		c.ProjectID, c.Key, c.RequestID, c.Action = pid, uuid.New(), uuid.New(), "create"
		head, err := owner.Change(t.Context(), author, c)
		require.NoError(t, err)
		if c.Character != nil && wardrobe[c.Character.Name] != "" {
			entry, readErr := owner.Find(t.Context(), author, pid, c.Kind, head.EntryID)
			require.NoError(t, readErr)
			current := entry.Current.Character.Looks[0]
			head, err = owner.Change(t.Context(), author, bible.Command{Action: "look_update", ProjectID: pid, Kind: c.Kind, EntryID: head.EntryID, ExpectedRevision: head.Revision, LookID: &current.ID, Look: &bible.LookInput{Name: "出发", Description: wardrobe[c.Character.Name], Default: true, AppliesTo: []setting.LookScope{{EpisodeID: split.Episodes[0].ID}}}, Key: uuid.New(), RequestID: uuid.New()})
			require.NoError(t, err)
		}
		active, err := owner.Change(t.Context(), author, bible.Command{ProjectID: pid, Action: "confirm", Kind: c.Kind, EntryID: head.EntryID, ExpectedRevision: head.Revision, Key: uuid.New(), RequestID: uuid.New()})
		require.NoError(t, err)
		pin := app.TurnaroundTarget{EntryID: head.EntryID, VersionID: head.VersionID, ExpectedRevision: active.Revision}
		if c.Kind == setting.KindCharacter {
			item, err := owner.Find(t.Context(), author, pid, c.Kind, head.EntryID)
			require.NoError(t, err)
			pin.LookID = &item.Current.Character.Looks[0].ID
		}
		return pin
	}
	prop := create(bible.Command{Kind: setting.KindProp, Prop: &setting.PropContent{Name: "纸风筝"}})
	place := create(bible.Command{Kind: setting.KindLocation, Location: &setting.LocationContent{Name: "芦苇滩"}})
	names := []string{"沈斓", "刘恪", "兰姐", "李同", "未选甲"}
	var people []app.TurnaroundTarget
	for i, name := range names {
		people = append(people, create(bible.Command{Kind: setting.KindCharacter, Character: &bible.CharacterInput{Name: name, Description: fmt.Sprintf("蓝色外套和%d颗白扣", i+1)}}))
	}
	selected := []app.TurnaroundTarget{people[2], people[0], people[3], people[1]}
	var calls atomic.Int32
	boundary := agentwire.NewBoundary(db, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		n := calls.Add(1)
		for _, offered := range in.Tools {
			switch strings.TrimPrefix(offered.Name, "glowloom_") {
			case "catalog_models", "operation_batch_quote", "operation_batch_propose", "operation_task":
			default:
				return domain.CallResult{}, fmt.Errorf("unexpected tool %q", offered.Name)
			}
		}
		if n%2 == 1 {
			if !strings.Contains(string(raw), "items 数量必须为 4") {
				return domain.CallResult{}, fmt.Errorf("missing selection count")
			}
			var items []any
			for range 4 {
				items = append(items, map[string]any{"model_key": model.Name, "mode": "text2image", "capability": "image.generate", "prompt": "未选甲在芦苇滩放纸风筝", "params": map[string]string{"size": "1K"}, "output_count": 1})
			}
			return in.call(n, "operation_batch_quote", map[string]any{"items": items})
		}
		var id struct {
			Batch uuid.UUID `json:"batch_id"`
		}
		if json.Unmarshal(in.toolResult(), &id) != nil || id.Batch == uuid.Nil {
			return domain.CallResult{}, fmt.Errorf("no group id")
		}
		return in.call(n, "operation_batch_propose", id)
	}).WithGateway(gateway).WithProjectDefinitions(owner)
	client, runs, _ := openPublicApproval(t, env, actor, scope, boundary)
	budget := 1_000_000
	start := func(targets []app.TurnaroundTarget, want int) (string, string) {
		t.Helper()
		data := requestJSON(t, client, http.MethodPost, runs, map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "input": boundaryDraft("仅生成选中的四个人物三视图"), "manifest": map[string]any{"character_turnaround": targets, "model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10}, "budget_micros": budget}, nil, want)
		if want != 202 {
			return "", ""
		}
		var accepted runtimeclient.AcceptedRun
		decode(t, data, &accepted)
		return runs + "/" + accepted.RootRunId, accepted.RootRunId
	}
	start([]app.TurnaroundTarget{people[0], people[0]}, 422)
	for _, invalid := range []app.TurnaroundTarget{place, prop} {
		start([]app.TurnaroundTarget{people[0], invalid}, 409)
	}
	require.Zero(t, calls.Load())
	over, refusedID := start(selected, 202)
	refused := waitState(t, client, over, "failed")
	require.NotNil(t, refused.State.Failure)
	require.Equal(t, "agent_budget_exceeded", (*refused.State.Failure)["code"])
	var purchases int
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", refusedID).Row().Scan(&purchases))
	require.Zero(t, purchases)
	require.Zero(t, provider.Sends)
	client, runs, _ = openPublicApproval(t, env, actor, scope, boundary)
	budget = 2_000_000
	var order struct {
		ID    uuid.UUID `json:"batch_id"`
		Items []struct {
			Target app.TurnaroundTarget `json:"character_turnaround"`
			ID     uuid.UUID            `json:"operation_id"`
			Prompt string               `json:"final_prompt"`
		} `json:"items"`
	}
	pending := func(path string) domain.DecisionInput {
		t.Helper()
		proposal := waitState(t, client, path, "waiting_approval").State.Proposal
		require.NotNil(t, proposal)
		raw, err := json.Marshal(proposal.Candidate)
		require.NoError(t, err)
		decode(t, raw, &order)
		require.Len(t, order.Items, 4)
		for i, item := range order.Items {
			require.Equal(t, selected[i], item.Target)
			person := names[[]int{2, 0, 3, 1}[i]]
			require.Contains(t, item.Prompt, person)
			if cue := wardrobe[person]; cue != "" {
				require.Contains(t, item.Prompt, strings.TrimSuffix(cue, "待核对参考图。"))
				require.NotContains(t, item.Prompt, "待核对")
				require.NotContains(t, item.Prompt, "蓝色外套")
			} else {
				require.Contains(t, item.Prompt, "蓝色外套")
			}
			for _, excluded := range []string{"未选甲", "纸风筝", "芦苇滩"} {
				require.NotContains(t, item.Prompt, excluded)
			}
		}
		return domain.DecisionInput{RequestID: uuid.New(), Action: "approve", ExpectedAuthorizationRevision: proposal.AuthorizationRevision, ProposalID: uuid.MustParse(proposal.ProposalId), CandidateHash: proposal.CandidateHash}
	}
	path, rid := start(selected, 202)
	decision := pending(path)
	require.Zero(t, provider.Sends)
	for range 2 {
		requestJSON(t, client, "POST", path+"/commands", decision, nil, 200)
	}
	waitState(t, client, path, "completed")
	query := func(base string, pin app.TurnaroundTarget) string {
		return base + "/character-turnaround?entry_id=" + pin.EntryID.String()
	}
	requestJSON(t, client, "GET", path+"/character-turnaround", nil, nil, 422)
	requestJSON(t, client, "GET", query(path, people[4]), nil, nil, 404)
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", rid).Row().Scan(&purchases))
	require.Equal(t, 4, purchases)
	creation := aigateway.Creation{Runtime: gateway}
	received := make([]app.TurnaroundResult, len(selected))
	for _, i := range []int{3, 1, 0, 2} {
		item := order.Items[i]
		for range 2 {
			_, err := creation.Execute(t.Context(), taskruntime.Job{BusinessID: item.ID.String()})
			require.NoError(t, err)
			require.NoError(t, gateway.Deliver(t.Context(), item.ID))
		}
		decode(t, requestJSON(t, client, "GET", query(path, selected[i]), nil, nil, 200), &received[i])
		require.Equal(t, selected[i], received[i].Target)
		require.Contains(t, received[i].CharacterTitle, names[[]int{2, 0, 3, 1}[i]])
		require.Equal(t, &item.ID, received[i].OperationID)
		require.Equal(t, "candidate", received[i].Status)
		require.NotNil(t, received[i].Image)
	}
	require.Equal(t, 4, provider.Sends)
	// An author accepts one result while a second proposal is pending.
	client, runs, _ = openPublicApproval(t, env, actor, scope, boundary)
	newer, rid2 := start(selected, 202)
	stale := pending(newer)
	requestJSON(t, client, "POST", query(path, selected[0]), received[2].Image, nil, 409)
	var adopted app.TurnaroundResult
	for range 2 {
		decode(t, requestJSON(t, client, "POST", query(path, selected[2]), received[2].Image, nil, 200), &adopted)
		require.Equal(t, "adopted", adopted.Status)
	}
	requestJSON(t, client, "POST", newer+"/commands", stale, nil, 409)
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", rid2).Row().Scan(&purchases))
	require.Zero(t, purchases)
	for _, pin := range people {
		live, err := owner.Find(t.Context(), author, pid, setting.KindCharacter, pin.EntryID)
		require.NoError(t, err)
		if pin.EntryID == selected[2].EntryID {
			require.Equal(t, adopted.ConfirmedVersionID, live.Head.ConfirmedVersionID)
		} else {
			require.Equal(t, pin.ExpectedRevision, live.Head.Revision)
		}
	}
	require.Equal(t, 4, provider.Sends)
}
