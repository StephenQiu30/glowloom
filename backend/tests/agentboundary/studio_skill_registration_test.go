package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	scriptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func adoptedStudioEpisodes(t *testing.T, env nodeEnvironment, actor identity.Principal, project uuid.UUID) []uuid.UUID {
	t.Helper()
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	objects, store := sceneScriptStore(t, db, env.db)
	first, second := "姐姐打开红箱，发现一封署名未来的信。", "弟弟打开银箱，宣读未来的信。"
	doc := scriptdomain.RichDocument{Type: "doc", Content: []scriptdomain.RichDocument{{Type: "paragraph", Content: []scriptdomain.RichDocument{{Type: "text", Text: first + second}}}}}
	saved, err := script.NewSourceService(store, objects, time.Now).Write(t.Context(), scriptwire.Actor(actor), script.SourceCommand{ProjectID: project, Key: uuid.New(), RequestID: uuid.New(), RightsConfirmed: true, Action: "import", Sources: []script.SourceInput{{Kind: "chapter", Title: "未来的信", Status: "ready", Document: doc}}})
	require.NoError(t, err)
	split := len([]rune(first))
	formal, err := store.ConfirmSplit(t.Context(), scriptwire.Actor(actor), script.SplitCommand{ProjectID: project, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: 1, CandidateSetID: saved.SplitSetID, Boundaries: []scriptdomain.EpisodeBoundary{{SeqNo: 1, Title: "来信", Start: 0, End: split}, {SeqNo: 2, Title: "启封", Start: split, End: len([]rune(first + second))}}}, time.Now().UTC())
	require.NoError(t, err)
	_, err = script.NewAdoptService(store, time.Now).Adopt(t.Context(), scriptwire.Actor(actor), script.AdoptCommand{ProjectID: project, VersionID: saved.VersionID, Key: uuid.New(), RequestID: uuid.New(), ExpectedRevision: formal.ScriptRevision, ExpectedSplitRevision: formal.SplitRevision})
	require.NoError(t, err)
	ref := evidencepg.ScriptIndexRequest{ActorID: actor.ID, OrgID: actor.OrgID, ProjectID: project, VersionID: saved.VersionID}
	var job taskruntime.Job
	require.NoError(t, db.Raw("SELECT kind,business_id,reference FROM infra.task_work WHERE kind=? AND business_id=?", evidencepg.ScriptIndexTask, ref.BusinessID()).Scan(&job).Error)
	_, err = agentwire.EvidenceIndexHandler(db, objects)(t.Context(), job)
	require.NoError(t, err)
	return []uuid.UUID{formal.Episodes[0].ID, formal.Episodes[1].ID}
}

// Install the first package beside an unmodified compiled host. Publishing the
// second package is one atomic directory rename while that child is serving.
func TestStudioSkillHotRegistration(t *testing.T) {
	env := boundaryEnvironment(t)
	actor, project := agentfixture.CreationProject(t, env.db)
	episodes := adoptedStudioEpisodes(t, env, actor, project)
	const first = "episode-continuity-review"
	const second = "episode-hook-review"
	source := filepath.Join(env.dir, "capabilities")
	isolated := t.TempDir()
	require.NoError(t, os.MkdirAll(filepath.Join(isolated, ".agents", "skills"), 0700))
	publish := func(id string) {
		staged := filepath.Join(isolated, "capabilities", ".incoming")
		require.NoError(t, os.CopyFS(staged, os.DirFS(filepath.Join(source, id))))
		require.NoError(t, os.Rename(staged, filepath.Join(isolated, "capabilities", id)))
	}
	require.NoError(t, os.CopyFS(filepath.Join(isolated, "dist"), os.DirFS(filepath.Dir(filepath.Dir(env.entrypoint)))))
	require.NoError(t, os.Symlink(filepath.Join(env.dir, "node_modules"), filepath.Join(isolated, "node_modules")))
	require.NoError(t, os.Symlink(filepath.Join(env.dir, "..", "backend", "api", "proto", "glowloom", "agent"), filepath.Join(isolated, "proto")))
	manifest, err := os.ReadFile(filepath.Join(env.dir, "package.json"))
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(isolated, "package.json"), manifest, 0600))
	require.NoError(t, os.Mkdir(filepath.Join(isolated, "capabilities"), 0700))
	publish(first)
	env.dir = isolated
	env.entrypoint = filepath.Join(isolated, "dist", "src", "server.js")

	// The deterministic provider can use only tools present in the actual request.
	// It learns the version pins, source labels and package text from tool results.
	type reviewCase struct{ id, skill, expert, goal, marker, judgment, statement string }
	cases := []reviewCase{
		{first, "short-drama-review", "episode_continuity_reviewer", "请跨集审稿，检查两集的箱子。", "短剧审查", "contradicted", "前一集是红箱，后一集是银箱。"},
		{second, "em-episode-hooks", "episode_hook_reviewer", "请核对集尾钩子，下一集有没有兑现？", "艾玛短剧", "supported", "前一集发现未来的信，下一集宣读来信。"},
	}
	var modelMu sync.Mutex
	var step int
	var refs []evidence.Item
	scope := domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}
	boundary := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		modelMu.Lock()
		defer modelMu.Unlock()
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		if step >= 7*len(cases) && step < 7*len(cases)+4 {
			i := step - 7*len(cases)
			kind := []string{"image", "video"}[i/2]
			method := "short-drama-" + kind + "-prompts"
			step++
			reply := map[string]any{"output": "", "model_key": "boundary-fixture", "stop_reason": "stop", "usage": map[string]int{"input_tokens": 5, "output_tokens": 2}}
			if i%2 == 0 {
				if !strings.Contains(string(raw), "单条提示词请求") {
					t.Logf("missing method body on %s, %d messages", kind, len(in.Messages))
					return domain.CallResult{}, fmt.Errorf("selected method instructions missing")
				}
				reply["stop_reason"] = "tool_use"
				reply["tool_calls"] = []any{map[string]any{"id": fmt.Sprintf("reference-%d", i), "name": "skill_read", "arguments": map[string]string{"skillName": method, "path": "references/format-spec.md"}}}
			} else {
				marker := "图片提示词格式规范"
				if kind == "video" {
					marker = "视频提示词格式规范"
				}
				var text string
				for _, m := range in.Messages {
					if m.Role == "tool" {
						_ = json.Unmarshal(m.Content, &text)
					}
				}
				if !strings.Contains(text, marker) {
					t.Logf("unreadable %s reference: %.160s", kind, text)
					return domain.CallResult{}, fmt.Errorf("method reference missing")
				}
				reply["output"] = "完成节点提示词 " + kind
			}
			data, err := json.Marshal(reply)
			return domain.CallResult{Status: domain.CallStatusCompleted, Result: data}, err
		}
		if step >= 7*len(cases) {
			return domain.CallResult{}, fmt.Errorf("unexpected call")
		}
		review := cases[step/7]
		turn := step % 7
		step++
		reply := map[string]any{"output": "", "model_key": "boundary-fixture", "stop_reason": "stop", "usage": map[string]int{"input_tokens": 5, "output_tokens": 2}}
		var name string
		var args any
		last := ""
		for _, m := range in.Messages {
			if m.Role == "tool" {
				if err := json.Unmarshal(m.Content, &last); err != nil {
					return domain.CallResult{}, err
				}
			}
		}
		switch turn {
		case 0:
			name = "delegate_" + review.expert
			args = map[string]string{"task": review.goal}
		case 1:
			name = "skill_read"
			args = map[string]string{"skillName": review.skill, "path": "SKILL.md"}
		case 2:
			if !strings.Contains(last, review.marker) {
				return domain.CallResult{}, fmt.Errorf("missing pinned method %s: %.300s", review.skill, last)
			}
			name = "glowloom_search_project_evidence"
			args = map[string]any{"query": "未来的信", "kinds": []string{"episode_passage"}}
		case 3:
			var result evidence.Result
			if json.Unmarshal(in.toolResult(), &result) != nil || len(result.Items) != 2 || result.Items[0].ID == result.Items[1].ID {
				return domain.CallResult{}, fmt.Errorf("missing two adopted episode passages")
			}
			refs = result.Items
			name = "glowloom_read_project_evidence"
			args = refs[0].Reference
		case 4, 5:
			var original struct {
				Citation string
				Items    []evidence.Item
			}
			if json.Unmarshal([]byte(last), &original) != nil || len(original.Items) != 1 || original.Items[0].Reference != refs[turn-4].Reference || original.Citation != fmt.Sprintf("E%d", turn-3) {
				return domain.CallResult{}, fmt.Errorf("missing original on turn %d", turn)
			}
			if turn == 4 {
				name = "glowloom_read_project_evidence"
				args = refs[1].Reference
			} else {
				reply["output"] = review.statement + " E1、E2"
			}
		case 6:
			if !strings.Contains(last, review.statement+" E1、E2") {
				return domain.CallResult{}, fmt.Errorf("expert result missing")
			}
			result, _ := json.Marshal(map[string]any{"findings": []map[string]any{{"judgment": review.judgment, "statement": review.statement, "citations": []string{"E1", "E2"}}}})
			reply["output"] = string(result)
		}
		if name != "" {
			found := false
			for _, tool := range in.Tools {
				if tool.Name == name {
					found = true
				}
			}
			if !found {
				return domain.CallResult{}, fmt.Errorf("tool not visible: %s", name)
			}
			reply["tool_calls"] = []any{map[string]any{"id": fmt.Sprintf("studio-%d", step), "name": name, "arguments": args}}
			reply["stop_reason"] = "tool_use"
		}
		payload, err := json.Marshal(reply)
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: payload}, err
	})
	serviceToken, businessToken := uuid.NewString(), uuid.NewString()
	private := gin.New()
	boundary.BusinessHandler(businessToken).Register(private)
	business := httptest.NewServer(private)
	t.Cleanup(business.Close)
	runtime, err := runtimeclient.New(env.start(t, business.URL, serviceToken, businessToken), serviceToken)
	require.NoError(t, err)
	router := gin.New()
	group := router.Group("/api", func(c *gin.Context) { c.Set("principal", actor) })
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).WithRunEvidence(boundary.RunEvidenceCurrent).WithConversationInputs(fixtureInputs{scope: scope}).Register(group)
	agenthttp.RegisterSkillManagement(group, boundary.Store, runtime.ListBuiltinSkills)
	public := httptest.NewServer(router)
	t.Cleanup(public.Close)
	base := public.URL + "/api/projects/" + project.String() + "/agent"
	catalog := func() map[string]string {
		var rows []domain.SkillVersion
		decode(t, requestJSON(t, public.Client(), http.MethodGet, base+"/skills", nil, nil, 200), &rows)
		out := map[string]string{}
		for _, row := range rows {
			out[row.BuiltinName] = row.ResourceHash
		}
		return out
	}
	require.Len(t, catalog()[first], 64)
	require.NotContains(t, catalog(), second)
	var session runtimeclient.SessionView
	decode(t, requestJSON(t, public.Client(), http.MethodPost, base+"/sessions", map[string]any{"request_id": uuid.NewString(), "title": "短剧工作室"}, nil, 201), &session)
	runURL := base + "/sessions/" + session.Id + "/runs"
	for i, item := range cases {
		if i == 1 {
			publish(second)
			require.Len(t, catalog()[second], 64)
		}
		var accepted runtimeclient.AcceptedRun
		input := map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft(item.goal), "expected_execution_revision": i, "manifest": map[string]any{"model_key": "boundary-fixture", "studio_context": map[string]any{"episode_id": episodes[0]}, "skills": []any{}}, "budget_micros": 1000000}
		decode(t, requestJSON(t, public.Client(), http.MethodPost, runURL, input, nil, 202), &accepted)
		result := waitState(t, public.Client(), runURL+"/"+accepted.RootRunId, "completed")
		require.Contains(t, fmt.Sprint(result.MessagesPage), item.statement+" [E1] [E2]")
		var sources []map[string]any
		var pinned map[string]any
		for _, event := range result.Events {
			if event.EventType == "run.accepted" {
				pinned = event.Payload
			}
			if event.EventType == "run.completed" {
				b, err := json.Marshal(event.Payload["project_evidence"])
				require.NoError(t, err)
				require.NoError(t, json.Unmarshal(b, &sources))
			}
		}
		require.Contains(t, fmt.Sprint(pinned["domain_snapshot"]), item.id)
		require.Contains(t, fmt.Sprint(pinned["domain_resources"]), item.skill)
		require.Len(t, sources, 2)
		require.ElementsMatch(t, []string{episodes[0].String(), episodes[1].String()}, []any{sources[0]["id"], sources[1]["id"]})
	}
	// Publish media methods while the same Node process and HTTP project session are live.
	for i, kind := range []string{"image", "video"} {
		id := "short-drama-" + kind + "-prompts"
		require.NotContains(t, catalog(), id)
		staged := filepath.Join(isolated, ".agents", "skills", ".incoming")
		require.NoError(t, os.CopyFS(staged, os.DirFS(filepath.Join(source, "..", ".agents", "skills", id))))
		require.NoError(t, os.Rename(staged, filepath.Join(isolated, ".agents", "skills", id)))
		var rows []domain.SkillVersion
		decode(t, requestJSON(t, public.Client(), http.MethodGet, base+"/skills", nil, nil, 200), &rows)
		var selected domain.SkillVersion
		for _, row := range rows {
			if row.BuiltinName == id {
				selected = row
			}
		}
		require.Equal(t, kind, selected.GenerationKind)
		require.True(t, strings.HasPrefix(selected.PreviewImage, "data:image/webp;base64,"))
		var accepted runtimeclient.AcceptedRun
		input := map[string]any{"request_id": uuid.NewString(), "input": boundaryDraft("请编写当前节点的提示词 " + kind), "expected_execution_revision": i + len(cases), "manifest": map[string]any{"model_key": "boundary-fixture", "skills": []any{}, "builtin_skills": []any{map[string]string{"name": id, "digest": selected.ResourceHash}}}, "budget_micros": 1000000}
		decode(t, requestJSON(t, public.Client(), http.MethodPost, runURL, input, nil, 202), &accepted)
		result := waitState(t, public.Client(), runURL+"/"+accepted.RootRunId, "completed")
		require.Contains(t, fmt.Sprint(result.MessagesPage), "完成节点提示词 "+kind)
	}
	modelMu.Lock()
	defer modelMu.Unlock()
	require.Equal(t, 18, step)
}
