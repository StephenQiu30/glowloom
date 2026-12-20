package agentboundary_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

func TestPublicMethodFromAuthorToAnotherProject(t *testing.T) {
	env := boundaryEnvironment(t)
	author, source := agentfixture.CreationProject(t, env.db)
	consumer, target := agentfixture.CreationProject(t, env.db)
	require.NotEqual(t, author.OrgID, consumer.OrgID)
	scope := domain.Scope{ActorID: consumer.ID, OrgID: consumer.OrgID, ScopeID: consumer.ScopeID, ProjectID: target}
	const marker = "附件里写的是七枚蓝扣。"
	const method = "button-count"
	var calls atomic.Int32
	boundary := agentwire.NewBoundary(agentfixture.BusinessDatabase(t, env.adminURL), func(_ context.Context, s domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		turn := calls.Add(1)
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		if s.ActorID != consumer.ID || s.ProjectID != target || !strings.Contains(string(raw), "先读纽扣清单") {
			return domain.CallResult{}, fmt.Errorf("method handoff mismatch")
		}
		seen := false
		for _, tool := range in.Tools {
			if tool.Name == "skill_read" {
				seen = true
			}
			if strings.Contains(tool.Name, "operation_confirm") || strings.Contains(tool.Name, "skill_load_bundle") {
				return domain.CallResult{}, fmt.Errorf("unauthorized tool exposed")
			}
		}
		if (turn == 1 || turn == 3) && seen {
			return completed(`{"output":"","usage":{"input_tokens":3,"output_tokens":1},"stop_reason":"tool_use","tool_calls":[{"id":"guide","name":"skill_read","arguments":{"skillName":"button-count","path":"references/buttons.md"}}],"model_key":"boundary-fixture"}`, 0), nil
		}
		for _, m := range in.Messages {
			if (turn == 2 || turn == 4) && m.Role == "tool" && strings.Contains(string(m.Content), marker) {
				return completed(`{"output":"七枚蓝扣","usage":{"input_tokens":4,"output_tokens":3},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
			}
		}
		return domain.CallResult{}, fmt.Errorf("did not receive the pinned static reference")
	})
	businessToken, runtimeToken := uuid.NewString(), uuid.NewString()
	internal := gin.New()
	boundary.BusinessHandler(businessToken).Register(internal)
	registerChatFixture(internal, businessToken, boundary.Store, boundary.Capabilities.Model)
	business := httptest.NewServer(internal)
	t.Cleanup(business.Close)
	runtime, err := runtimeclient.New(env.start(t, business.URL, runtimeToken, businessToken), runtimeToken)
	require.NoError(t, err)
	router := gin.New()
	api := router.Group("/api")
	agenthttp.RegisterSkillCatalog(api, boundary.Store, runtime.ListBuiltinSkills)
	owner := api.Group("/author", func(c *gin.Context) { c.Set("principal", author) })
	buyer := api.Group("/consumer", func(c *gin.Context) { c.Set("principal", consumer) })
	agenthttp.RegisterSkillManagement(owner, boundary.Store, runtime.ListBuiltinSkills)
	agenthttp.RegisterSkillManagement(buyer, boundary.Store, runtime.ListBuiltinSkills)
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).WithConversationInputs(fixtureInputs{scope: scope}).Register(buyer)
	public := httptest.NewServer(router)
	t.Cleanup(public.Close)
	client := public.Client()
	authorURL := public.URL + "/api/author/projects/" + source.String() + "/agent/skills"
	base := public.URL + "/api/consumer/projects/" + target.String() + "/agent"
	catalog := public.URL + "/api/skills/catalog"
	install := func(name, tools string) domain.SkillVersion {
		input := domain.SkillInput{RequestID: uuid.New(), Name: name, Version: "1.0.0", Body: "---\nname: " + name + "\ndescription: 纽扣清点\nallowed-tools: " + tools + "\n---\n先读纽扣清单 references/buttons.md 并回答数目。", Resources: map[string][]byte{"references/buttons.md": []byte(marker)}}
		var out domain.SkillVersion
		decode(t, requestJSON(t, client, http.MethodPost, authorURL, input, nil, 200), &out)
		t.Cleanup(func() {
			require.NoError(t, env.db.Exec("DELETE FROM agent_business.skill_version WHERE skill_id=?", out.SkillID).Error)
		})
		return out
	}
	visible := func(url string, version domain.SkillVersion) bool {
		raw := requestJSON(t, client, http.MethodGet, url, nil, nil, 200)
		require.NotContains(t, string(raw), marker)
		require.NotContains(t, string(raw), "先读纽扣清单")
		require.NotContains(t, string(raw), author.ID.String())
		var rows []domain.SkillVersion
		decode(t, raw, &rows)
		for _, row := range rows {
			if row.SkillID == version.SkillID {
				require.False(t, row.Owned)
				require.Equal(t, "marketplace", row.SourceKind)
				require.Empty(t, row.BuiltinName)
				require.Equal(t, version.ResourceHash, row.ResourceHash)
				return true
			}
		}
		return false
	}
	publish := func(v domain.SkillVersion, audience string) {
		data := domain.SkillPublication{Audience: audience, ResourceHash: v.ResourceHash}
		requestJSON(t, client, http.MethodPost, authorURL+"/"+v.SkillID.String()+"/versions/"+v.Version+"/publication", data, nil, 200)
	}
	newSession := func() string {
		var session runtimeclient.SessionView
		decode(t, requestJSON(t, client, http.MethodPost, base+"/sessions", map[string]any{"request_id": uuid.NewString(), "title": "纽扣清点"}, nil, 201), &session)
		return base + "/sessions/" + session.Id + "/runs"
	}
	methodTurn := func(v domain.SkillVersion, version int64, goal string) map[string]any {
		pin := domain.SkillPin{SkillID: v.SkillID, Version: v.Version, ResourceHash: v.ResourceHash}
		return map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": version, "input": boundaryDraft(goal), "budget_micros": 1000000, "manifest": map[string]any{"model_key": "boundary-fixture", "skills": []domain.SkillPin{pin}}}
	}
	submit := func(endpoint string, body map[string]any, want string) runtimeclient.RunSnapshot {
		var accepted runtimeclient.AcceptedRun
		decode(t, requestJSON(t, client, http.MethodPost, endpoint, body, nil, 202), &accepted)
		return waitState(t, client, endpoint+"/"+accepted.RootRunId, want)
	}
	v := install(method, "[]")
	require.False(t, visible(catalog, v))
	require.False(t, visible(base+"/skills", v))
	publish(v, "marketplace")
	require.True(t, visible(catalog, v))
	require.True(t, visible(base+"/skills", v))
	endpoint := newSession()
	result := submit(endpoint, methodTurn(v, 0, "请核对清单上的纽扣数目。"), "completed")
	require.Contains(t, fmt.Sprint(result.MessagesPage), "七枚蓝扣")
	require.Contains(t, fmt.Sprint(result.Manifest), v.ResourceHash)
	require.EqualValues(t, 2, calls.Load())
	again := submit(endpoint, methodTurn(v, result.State.ExecutionRevision, "再补充纽扣颜色，按原清单核对。"), "completed")
	require.Contains(t, fmt.Sprint(again.MessagesPage), "七枚蓝扣")
	require.Contains(t, fmt.Sprint(again.Manifest), v.ResourceHash)
	require.EqualValues(t, 4, calls.Load())
	publish(v, "withdrawn")
	require.False(t, visible(catalog, v))
	require.False(t, visible(base+"/skills", v))
	denied := install("blocked-confirmation", "[operation_confirm]")
	publish(denied, "marketplace")
	blocked := requestJSON(t, client, http.MethodPost, endpoint, methodTurn(v, again.State.ExecutionRevision, "再按原方法看一下。"), nil, http.StatusNotFound)
	require.NotContains(t, string(blocked), marker)
	require.NotContains(t, string(blocked), v.ResourceHash)
	require.EqualValues(t, 4, calls.Load(), "withdrawal must stop the next turn before the model")
	failed := submit(newSession(), methodTurn(denied, 0, "请核对清单上的纽扣数目。"), "failed")
	require.Contains(t, fmt.Sprint(failed.Events), "domain_dependency_unavailable")
	require.EqualValues(t, 4, calls.Load(), "denied tools must fail before any model request")
}
