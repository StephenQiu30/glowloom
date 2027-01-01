package agentboundary_test

import (
	"context"
	"encoding/json"
	"strconv"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
)

func (s *chapterStudio) stageFirstEpisode(t *testing.T, book string) (script.SplitReceipt, func(uuid.UUID) map[string]any) {
	t.Helper()
	var src script.SourceReceipt
	s.request(t, "/script-sources", map[string]any{
		"expected_revision": 0, "rights_confirmed": true, "source_kind": "chapter",
		"title": "回程", "status": "ready", "provenance": map[string]any{},
		"document": episodeDocument(book),
	}, &src, 200)
	require.Len(t, src.Mappings, 1)
	var view script.EpisodeView
	s.request(t, "/episodes?version_id="+src.VersionID.String(), nil, &view, 200)
	var split script.SplitReceipt
	s.request(t, "/episodes/split/confirm", map[string]any{
		"version_id": src.VersionID, "expected_revision": src.ScriptRevision,
		"expected_split_revision": view.Head.SplitRevision, "candidate_set_id": view.Candidate.ID,
		"boundaries": view.Candidate.Boundaries,
	}, &split, 200)
	require.Len(t, split.Episodes, 2)
	s.request(t, "/script-versions/"+src.VersionID.String()+"/adopt", map[string]any{
		"expected_revision": split.ScriptRevision, "expected_split_revision": split.SplitRevision,
	}, nil, 200)
	first := split.Episodes[0]
	manifest := func(id uuid.UUID) map[string]any {
		return map[string]any{
			"turn_mode": "canvas-draft", "asset_delivery": "library",
			"studio_context": map[string]any{"episode_id": id},
			"script_excerpt": map[string]any{
				"version_id": src.VersionID, "lineage_id": src.Mappings[0].LineageID,
				"source_id": src.Mappings[0].NewSourceID, "start": first.Start, "end": first.End,
			},
		}
	}
	return split, manifest
}

// Exercise the public skill, the host-only tool, and the adoption endpoint
// together. A library candidate has an identity but never has a canvas node.
func TestScriptStageOnlyHoldsImmutableAssetCandidates(t *testing.T) {
	s := chapterStudio{episodeStudio: openCreativeStudio(t, true, platformCards)}
	split, manifest := s.stageFirstEpisode(t, "第一集\n"+platformChapter+"\n第二集\n列车开走了。")
	before := s.state(t).CommitSeq
	first := split.Episodes[0]
	const skill, goal = "drama-scene-assets", "提取本集角色、场景和道具，不生成媒体。"
	url, result := s.runSkill(t, skill, goal, manifest(first.ID))
	operation := uuid.NewSHA1(uuid.MustParse(result.RootRunId), []byte("script_stage_assets"))
	var cards []any
	for _, e := range result.Events {
		require.NotContains(t, e.Payload, "canvas_draft")
		if d, ok := e.Payload["script_assets"].(map[string]any); ok {
			require.Equal(t, "staged", d["status"])
			require.Equal(t, first.ID.String(), d["episode_id"])
			require.Equal(t, operation.String(), d["command_id"])
			require.NotContains(t, d, "nodes")
			cards = d["candidates"].([]any)
		}
	}
	require.Len(t, cards, 4)
	endpoint := func(run string, id uuid.UUID) string { return run + "/asset-drafts/" + id.String() }
	ids := make([]uuid.UUID, len(cards))
	for i, card := range cards {
		c := card.(map[string]any)
		require.NotContains(t, c, "node_id")
		require.NotContains(t, c, "text")
		ids[i] = uuid.NewSHA1(operation, []byte("candidate:"+strconv.Itoa(i)))
		require.Equal(t, ids[i].String(), c["candidate_id"])
		require.EqualValues(t, i, c["position"])
	}
	var rows []app.AssetDraft
	client := s.public.Client()
	path := endpoint(url, ids[3])
	decode(t, requestJSON(t, client, "GET", path+"/batch", nil, nil, 200), &rows)
	require.Len(t, rows, 4)
	for i, title := range []string{"阿禾", "小米", "站台", "皮箱"} {
		require.Equal(t, ids[i], rows[i].NodeID)
		require.Equal(t, title, rows[i].Name)
		require.Equal(t, s.canvas, rows[i].CanvasID)
		require.Nil(t, rows[i].EntryID)
	}
	requestJSON(t, client, "GET", endpoint(url, uuid.New()), nil, nil, 404)
	require.NotEmpty(t, rows[3].ScriptEvidenceDigest)
	decision := app.AssetDraftDecision{Digest: rows[0].Digest, ScriptEvidenceDigest: rows[3].ScriptEvidenceDigest}
	requestJSON(t, client, "POST", path, decision, nil, 409)
	decision.Digest = rows[3].Digest
	var adopted, replay app.AssetDraft
	decode(t, requestJSON(t, client, "POST", path, decision, nil, 200), &adopted)
	decode(t, requestJSON(t, client, "POST", path, decision, nil, 200), &replay)
	require.NotNil(t, adopted.EntryID)
	require.Equal(t, adopted, replay)
	require.Equal(t, platformChapter, adopted.Description)
	// The same source pin with a different, valid episode must not redirect
	// the delivery or fall back to writing the four cards to the canvas.
	badURL, bad := s.runSkillUntil(t, skill, goal, manifest(split.Episodes[1].ID), "failed")
	for _, e := range bad.Events {
		require.NotContains(t, e.Payload, "script_assets")
		require.NotContains(t, e.Payload, "canvas_draft")
	}
	requestJSON(t, client, "GET", endpoint(badURL, ids[3]), nil, nil, 404)
	require.Equal(t, before, s.state(t).CommitSeq)
}

func TestStagedVehicleWithMultipleOwnersRequiresReview(t *testing.T) {
	model := func(context.Context, domain.Scope, uuid.UUID, json.RawMessage, int64) (domain.CallResult, error) {
		return piReply(`{"reply":"核对车辆。","cards":[{"kind":"prop","title":"electric car","text":"The electric car stops."}]}`), nil
	}
	s := chapterStudio{episodeStudio: openCreativeStudio(t, true, model)}
	split, manifest := s.stageFirstEpisode(t, "第一集\nThe electric car stops.\n第二集\nINT. JO'S ELECTRIC CAR – DAY\nINT. LEE'S ELECTRIC CAR – NIGHT")
	before := s.state(t).CommitSeq
	url, res := s.runSkill(t, "drama-scene-assets", "提取本集道具，不生成媒体。", manifest(split.Episodes[0].ID))
	operation := uuid.NewSHA1(uuid.MustParse(res.RootRunId), []byte("script_stage_assets"))
	path := url + "/asset-drafts/" + uuid.NewSHA1(operation, []byte("candidate:0")).String()
	client := s.public.Client()
	var rows []app.AssetDraft
	decode(t, requestJSON(t, client, "GET", path+"/batch", nil, nil, 200), &rows)
	require.NotEmpty(t, rows)
	row := rows[0]
	require.Equal(t, "electric car", row.Name)
	require.True(t, row.ScriptOwnerConflict)
	require.Empty(t, row.ScriptEvidenceDigest)
	require.Empty(t, row.ScriptEvidence)
	decision := app.AssetDraftDecision{Digest: row.Digest, ScriptEvidenceDigest: row.Digest}
	requestJSON(t, client, "POST", path, decision, nil, 409)
	decision.ScriptEvidenceDigest = ""
	var confirmed app.AssetDraft
	decode(t, requestJSON(t, client, "POST", path, decision, nil, 200), &confirmed)
	require.NotNil(t, confirmed.EntryID)
	require.Equal(t, before, s.state(t).CommitSeq)
}
