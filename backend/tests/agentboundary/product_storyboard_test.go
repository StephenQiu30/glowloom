package agentboundary_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
)

type productStudio struct {
	episodeStudio
	source, original, placement, replacement uuid.UUID
	privateTitle                             string
	calls                                    atomic.Int32
}

func (s *productStudio) model(_ context.Context, scope domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
	s.calls.Add(1)
	if scope.ProjectID != s.project || bytes.Contains(raw, []byte("IX-8876")) || bytes.Contains(raw, []byte(s.source.String())) || bytes.Contains(raw, []byte(s.privateTitle)) {
		return domain.CallResult{}, fmt.Errorf("data outside the granted brief")
	}
	var input modelInput
	if err := json.Unmarshal(raw, &input); err != nil {
		return domain.CallResult{}, err
	}
	const reader = "glowloom_product_brief_read"
	if bytes.Contains(raw, []byte("两种车站开头")) {
		for _, o := range input.Tools {
			switch o.Name {
			case reader, "glowloom_media_reference_inspect", "skill_read", "skill_activate":
			default:
				return domain.CallResult{}, fmt.Errorf("unexpected production tool %s", o.Name)
			}
		}
		for _, e := range []string{"HO-28", "容量 420 毫升", "随附便携提绳", "靛蓝纸盒"} {
			if !bytes.Contains(raw, []byte(e)) {
				return domain.CallResult{}, fmt.Errorf("verified facts missing before writing")
			}
		}
		return completed(`{"output":"开头一：赶车时拎起水杯。开头二：站台上往杯里接水。\n故事设定\n一位通勤者。\n分集大纲\n车站相遇。\n剧本正文\n第1集\n车站，清晨。她挽起杯子的便携提绳。","usage":{"input_tokens":6,"output_tokens":5},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
	}
	seen := false
	for _, tool := range input.Tools {
		switch tool.Name {
		case reader:
			seen = true
		case "skill_read", "skill_activate":
		default:
			return domain.CallResult{}, fmt.Errorf("unexpected product tool %s", tool.Name)
		}
	}
	if !seen {
		return domain.CallResult{}, fmt.Errorf("missing product reader")
	}
	var evidence workspace.ProductBrief
	for _, m := range input.Messages {
		if m.Role == "tool" {
			var text string
			var envelope struct {
				Content []struct {
					Text string `json:"text"`
				} `json:"content"`
			}
			var receipt struct {
				Status string
				Result workspace.ProductBrief
			}
			if json.Unmarshal(m.Content, &text) != nil || json.Unmarshal([]byte(text), &envelope) != nil || len(envelope.Content) != 1 || json.Unmarshal([]byte(envelope.Content[0].Text), &receipt) != nil || receipt.Status != "completed" {
				return domain.CallResult{}, fmt.Errorf("missing completed product receipt")
			}
			evidence = receipt.Result
			if evidence.ID != s.placement || evidence.SKU != "HO-28" || evidence.ImageID != s.images[0] || evidence.BrandColor != "#2C335E" || len(evidence.ApprovedClaims) != 2 {
				return domain.CallResult{}, fmt.Errorf("product expert did not receive the selected project asset")
			}
		}
	}
	reply := map[string]any{"output": "", "model_key": "boundary-fixture", "stop_reason": "stop", "usage": map[string]int{"input_tokens": 10, "output_tokens": 7}}
	switch {
	case evidence.ID == uuid.Nil:
		reply["stop_reason"] = "tool_use"
		reply["tool_calls"] = []any{map[string]any{"name": reader, "id": "read-product", "arguments": map[string]string{}}}
	case bytes.Contains(raw, []byte("核对杯盖")):
		reply["output"] = "已核准" + evidence.ApprovedClaims[0] + "，杯盖防漏缺少证据。"
	default:
		cards := []map[string]string{
			{"kind": "shot", "title": "01 出门", "text": "景别：全景\n行人走出车站。"},
			{"kind": "shot", "title": "02 包装", "text": "景别：特写\n打开" + evidence.Packaging + "，露出 " + evidence.SKU + "，品牌色 " + evidence.BrandColor + "。"},
			{"kind": "shot", "title": "03 提绳", "text": "景别：近景\n拎起" + evidence.Name + "。" + evidence.ApprovedClaims[1] + "。"}}
		result, _ := json.Marshal(map[string]any{"reply": "商品分镜已准备好", "cards": cards})
		reply["output"] = string(result)
	}
	out, err := json.Marshal(reply)
	return domain.CallResult{Result: out, Status: domain.CallStatusCompleted}, err
}
func (s *productStudio) call(t *testing.T, method, path string, body any, code int) []byte {
	t.Helper()
	return requestJSON(t, s.public.Client(), method, s.public.URL+path, body, nil, code)
}
func openProductStudio(t *testing.T) *productStudio {
	t.Helper()
	s := &productStudio{privateTitle: "私密售价-" + uuid.NewString()}
	s.episodeStudio = openCreativeStudio(t, false, s.model)
	s.source = productSource(t, s.admin, s.actor)
	sourceImage := studioImage(t, s.admin, s.registry, s.profile, s.source, 0, "包装原件.png")
	input := productInput(sourceImage)
	var first, second workspace.ProductBrief
	decode(t, s.call(t, "POST", productPath(s.source), input, 200), &first)
	s.original = first.ID
	input.Name = s.privateTitle
	input.RequestID = uuid.New()
	s.call(t, "POST", productPath(s.source), input, 200)
	share := workspace.ProductShare{RequestID: uuid.New(), TargetProjectID: s.project, ImageID: s.images[0], ImageRevision: 1}
	var grant workspace.ProductPlacement
	decode(t, s.call(t, "POST", productPath(s.source)+"/"+first.ID.String()+"/placements", share, 200), &grant)
	s.placement = grant.ID
	updated := productInput(s.images[1])
	updated.Packaging = "朱红礼盒"
	updated.BrandColor = "#A63229"
	decode(t, s.call(t, "POST", productPath(s.project), updated, 200), &second)
	s.replacement = second.ID
	return s
}
func (s *productStudio) run(t *testing.T, skill, goal string, brief uuid.UUID, status int) (string, runtimeclient.RunSnapshot) {
	t.Helper()
	base := "/api/projects/" + s.project.String() + "/agent"
	var skills []domain.SkillVersion
	decode(t, s.call(t, "GET", base+"/skills", nil, 200), &skills)
	var digest string
	for _, item := range skills {
		if item.BuiltinName == skill {
			digest = item.ResourceHash
		}
	}
	require.NotEmpty(t, digest)
	var session runtimeclient.SessionView
	decode(t, s.call(t, "POST", base+"/sessions", map[string]any{"request_id": uuid.NewString(), "title": "新品短片", "canvas_id": s.canvas}, 201), &session)
	url := base + "/sessions/" + session.Id + "/runs"
	input := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": s.canvas, "input": boundaryDraft(goal), "budget_micros": 1000000, "manifest": map[string]any{"model_key": "boundary-fixture", "builtin_skills": []map[string]string{{"name": skill, "digest": digest}}, "creative_brief_id": brief}}
	if skill == "product-script" {
		input["manifest"].(map[string]any)["studio_context"] = map[string]any{}
	}
	response := s.call(t, "POST", url, input, status)
	if status != 202 {
		return "", runtimeclient.RunSnapshot{}
	}
	var accepted runtimeclient.AcceptedRun
	decode(t, response, &accepted)
	endpoint := url + "/" + accepted.RootRunId
	snapshot := waitState(t, s.public.Client(), s.public.URL+endpoint, "completed")
	raw, err := json.Marshal(snapshot)
	require.NoError(t, err)
	require.NotContains(t, string(raw), "IX-8876")
	require.NotContains(t, string(raw), s.privateTitle)
	return endpoint, snapshot
}

func TestProductDramaRequiresSelectedBriefBeforeWriting(t *testing.T) {
	s := openProductStudio(t)
	s.run(t, "product-script", "两种车站开头", s.original, 404)
	require.Zero(t, s.calls.Load())
	_, written := s.run(t, "product-script", "两种车站开头，按核准卖点写电商短剧", s.placement, 202)
	raw, err := json.Marshal(written.Events)
	require.NoError(t, err)
	require.Contains(t, string(raw), "便携提绳")
	require.NotContains(t, string(raw), "canvas_draft")
	require.EqualValues(t, 1, s.calls.Load())
	var tools []string
	require.NoError(t, s.admin.Raw("SELECT name FROM agent_business.call_receipt WHERE root_run_id=? AND kind='tool' AND status='completed'", written.RootRunId).Scan(&tools).Error)
	require.Equal(t, []string{"product_brief_read"}, tools)
	var orders int
	require.NoError(t, s.admin.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", written.RootRunId).Row().Scan(&orders))
	require.Zero(t, orders)
	s.call(t, "POST", productPath(s.source)+"/"+s.original.String()+"/placements/"+s.placement.String()+"/withdraw", nil, 204)
	s.run(t, "product-script", "两种车站开头", s.placement, 404)
	require.EqualValues(t, 1, s.calls.Load())
}

func TestProductStoryboardAndReadOnlyReviewThroughPi(t *testing.T) {
	s := openProductStudio(t)
	s.run(t, "product-storyboard", "制作三镜商品分镜", s.original, 404)
	require.Zero(t, s.calls.Load())
	_, review := s.run(t, "product-claims", "核对杯盖防漏的说法", s.placement, 202)
	raw, _ := json.Marshal(review.Events)
	require.Contains(t, string(raw), "杯盖防漏缺少证据")
	require.NotContains(t, string(raw), "canvas_draft")
	_, shots := s.run(t, "product-storyboard", "制作三镜商品分镜", s.placement, 202)
	raw, _ = json.Marshal(shots.Events)
	require.Contains(t, string(raw), "canvas_draft")
	require.Contains(t, string(raw), `"brief_id":"`+s.placement.String()+`"`)
	require.EqualValues(t, 4, s.calls.Load())
	var count int64
	require.NoError(t, s.admin.Raw("SELECT count(*) FROM agent_business.call_receipt WHERE root_run_id IN ? AND name='product_brief_read' AND status='completed'", []string{review.RootRunId, shots.RootRunId}).Row().Scan(&count))
	require.EqualValues(t, 2, count)
	s.call(t, "POST", productPath(s.source)+"/"+s.original.String()+"/placements/"+s.placement.String()+"/withdraw", nil, 204)
	s.run(t, "product-claims", "核对杯盖防漏的说法", s.placement, 404)
	require.EqualValues(t, 4, s.calls.Load())
}
