package agentboundary_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

const platformChapter = "阿禾穿着一件风衣。小米拿走皮箱，站台下起了雨。"

func platformCards(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
	return platformResult(raw, nil)
}

func platformResult(raw json.RawMessage, bodies []string) (domain.CallResult, error) {
	if !strings.Contains(string(raw), platformChapter) {
		return domain.CallResult{}, domain.ErrConflict
	}
	cards := []map[string]string{
		{"kind": "character", "title": "阿禾", "text": "穿着一件风衣。原文：阿禾穿着一件风衣。"},
		{"kind": "character", "title": "小米", "text": "拿走皮箱。原文：小米拿走皮箱。"},
		{"kind": "scene", "title": "站台", "text": "雨中。原文：站台下起了雨。"},
		{"kind": "prop", "title": "皮箱", "text": "由小米带走。原文：小米拿走皮箱。"},
	}
	for i, body := range bodies {
		cards[i]["text"] += "【生图建议】" + body
	}
	return platformCardResponse(cards)
}

func platformCardResponse(cards []map[string]string) (domain.CallResult, error) {
	body, _ := json.Marshal(map[string]any{"cards": cards, "reply": "请核对本章设定"})
	out, err := json.Marshal(map[string]any{"output": string(body), "usage": map[string]int{"input_tokens": 3, "output_tokens": 4}, "stop_reason": "stop", "model_key": "boundary-fixture"})
	return completed(string(out), 0), err
}

func (s *chapterStudio) extractPlatform(t *testing.T, source string) (string, map[string]uuid.UUID, script.SourceReceipt) {
	t.Helper()
	var src script.SourceReceipt
	s.request(t, "/script-sources", map[string]any{"expected_revision": 0, "rights_confirmed": true, "source_kind": "chapter", "title": "回程", "status": "draft", "document": episodeDocument(source), "provenance": map[string]any{}}, &src, 200)
	require.Len(t, src.Mappings, 1)
	// Each document paragraph is separated by a blank line in source text.
	canonical := strings.ReplaceAll(source, "\n", "\n\n")
	span := map[string]any{"version_id": src.VersionID, "lineage_id": src.Mappings[0].LineageID, "source_id": src.Mappings[0].NewSourceID, "start": 0, "end": len([]rune(canonical))}
	url, res := s.runSkill(t, "drama-scene-assets", "整理本章的角色、场景和道具，分别建卡，不生成媒体。", map[string]any{"script_excerpt": span, "turn_mode": "canvas-draft"})
	require.Equal(t, "canvas-draft", res.Manifest["turn_mode"])
	ids := map[string]uuid.UUID{}
	for _, e := range res.Events {
		if d, ok := e.Payload["canvas_draft"].(map[string]any); ok {
			for _, n := range d["nodes"].([]any) {
				card := n.(map[string]any)
				ids[card["title"].(string)] = uuid.MustParse(card["node_id"].(string))
			}
		}
	}
	require.Len(t, ids, 4)
	return url, ids, src
}

func TestAuthorAdoptsOnlyChosenSettings(t *testing.T) {
	s := chapterStudio{episodeStudio: openCreativeStudio(t, true, platformCards)}
	url, nodes, _ := s.extractPlatform(t, platformChapter)
	endpoint := func(label string) string { return url + "/asset-drafts/" + nodes[label].String() }
	get := func(label string) app.AssetDraft {
		t.Helper()
		var p app.AssetDraft
		decode(t, requestJSON(t, s.public.Client(), "GET", endpoint(label), nil, nil, 200), &p)
		require.Equal(t, nodes[label], p.NodeID)
		require.Equal(t, s.canvas, p.CanvasID)
		require.Equal(t, label, p.Name)
		require.Len(t, p.Digest, 64)
		return p
	}
	adopt := func(label string, d app.AssetDraftDecision, status int) app.AssetDraft {
		t.Helper()
		var p app.AssetDraft
		data := requestJSON(t, s.public.Client(), "POST", endpoint(label), d, nil, status)
		if status == 200 {
			decode(t, data, &p)
		}
		return p
	}
	batch := func(label string) []app.AssetDraft {
		t.Helper()
		var rows []app.AssetDraft
		decode(t, requestJSON(t, s.public.Client(), "GET", endpoint(label)+"/batch", nil, nil, 200), &rows)
		require.Len(t, rows, 4)
		for i, name := range []string{"阿禾", "小米", "站台", "皮箱"} {
			require.Equal(t, nodes[name], rows[i].NodeID)
			require.Equal(t, name, rows[i].Name)
			require.Equal(t, s.canvas, rows[i].CanvasID)
		}
		return rows
	}
	original := get("阿禾")
	initial := batch("皮箱")
	require.Equal(t, original, initial[0])
	for _, candidate := range initial {
		require.Nil(t, candidate.EntryID)
	}
	require.Nil(t, original.EntryID)
	require.Equal(t, "location", get("站台").Kind)
	requestJSON(t, s.public.Client(), "GET", url+"/asset-drafts/"+uuid.NewString(), nil, nil, 404)
	i := strings.Index(url, "/sessions/") + len("/sessions/")
	requestJSON(t, s.public.Client(), "GET", url[:i]+uuid.NewString()+endpoint("阿禾")[i+36:], nil, nil, 404)
	requestJSON(t, s.public.Client(), "GET", url+"/asset-drafts/"+uuid.NewString()+"/batch", nil, nil, 404)
	requestJSON(t, s.public.Client(), "GET", url[:i]+uuid.NewString()+endpoint("阿禾")[i+36:]+"/batch", nil, nil, 404)
	card := episodeNode(t, s.state(t), nodes["阿禾"])
	edit := func(n graph.Node, line string) {
		t.Helper()
		require.Equal(t, graph.NodeTypeImage, n.NodeType)
		draft := prompt.NewTextDraft(line)
		op := canvasfixture.Field(n.ID, []string{"config", "draft"}, map[string]any{"draft": graph.Draft{Composer: &draft}})
		present := true
		op.ExpectedExists = &present
		expected, err := json.Marshal(map[string]any{"draft": n.Config.Draft})
		require.NoError(t, err)
		op.Expected = expected
		_, err = canvasfixture.NewEditService(s.cutStore()).Edit(t.Context(), s.collaborator, s.canvas, uuid.NewString(), canvasfixture.EditInput{Operations: []graph.Operation{op}})
		require.NoError(t, err)
	}
	edit(card, "作者补充的靛蓝风衣")
	adopt("阿禾", app.AssetDraftDecision{Digest: original.Digest}, 409)
	corrected := get("阿禾")
	require.Equal(t, original.Description, corrected.Description)
	require.NotEqual(t, original.Digest, corrected.Digest)
	require.Equal(t, corrected, batch("站台")[0])
	d := app.AssetDraftDecision{Digest: corrected.Digest}
	var results [2]app.AssetDraft
	t.Run("simultaneous retries", func(t *testing.T) {
		for i := range results {
			t.Run(string(rune('a'+i)), func(t *testing.T) {
				t.Parallel()
				decode(t, requestJSON(t, s.public.Client(), "POST", endpoint("阿禾"), d, nil, 200), &results[i])
			})
		}
	})
	require.Equal(t, results[0], results[1])
	role := results[0]
	require.NotNil(t, role.EntryID)
	require.NotNil(t, role.VersionID)
	require.Equal(t, role, adopt("阿禾", d, 200))
	require.Equal(t, role, get("阿禾"))
	after := batch("小米")
	require.Equal(t, role, after[0])
	require.Nil(t, after[1].EntryID)
	require.Nil(t, get("小米").EntryID)
	var characters bible.Page
	s.request(t, "/bible/character", nil, &characters, 200)
	require.Len(t, characters.Entries, 1)
	require.Equal(t, role.VersionID, characters.Entries[0].Head.ConfirmedVersionID)
	edit(episodeNode(t, s.state(t), nodes["阿禾"]), "采用后又修改了草稿")
	later := get("阿禾")
	require.Equal(t, later, batch("阿禾")[0])
	require.NotEqual(t, later.Digest, later.AdoptedDigest)
	require.Equal(t, role.VersionID, later.VersionID)
	adopt("阿禾", app.AssetDraftDecision{Digest: later.Digest}, 409)

	var box bible.Receipt
	s.request(t, "/bible/prop", map[string]any{"expected_revision": 0, "prop": map[string]any{"name": "行李箱", "description": "作者保留的铜扣", "aliases": []string{"箱子"}}}, &box, 200)
	why := get("皮箱")
	merge := app.AssetDraftDecision{Digest: why.Digest, TargetID: &box.EntryID, ExpectedRevision: box.Revision}
	adopt("皮箱", merge, 409)
	path := "/bible/prop/" + box.EntryID.String()
	s.request(t, path+"/confirm", map[string]any{"expected_revision": box.Revision}, &box, 200)
	adopt("皮箱", merge, 409)
	merge.ExpectedRevision = box.Revision
	merged := adopt("皮箱", merge, 200)
	require.Equal(t, merged, adopt("皮箱", merge, 200))
	adopt("皮箱", app.AssetDraftDecision{Digest: why.Digest}, 409)
	require.Equal(t, box.EntryID, *merged.EntryID)
	var detail bible.Detail
	s.request(t, path, nil, &detail, 200)
	require.Equal(t, merged.VersionID, detail.Head.ConfirmedVersionID)
	require.Equal(t, "行李箱", detail.Current.Prop.Name)
	require.Equal(t, []string{"箱子", "皮箱"}, detail.Current.Prop.Aliases)
	require.Equal(t, "作者保留的铜扣\n"+why.Description, detail.Current.Prop.Description)
	require.Equal(t, box.VersionID, *detail.Current.PreviousID)
	require.Nil(t, get("站台").EntryID)
}

// The same card still supports explicit author review. Automatic adoption
// pins the exact excerpt plus card, and cannot overwrite another definition.
func TestAdoptEvidenceOnlyFromTheSelectedCard(t *testing.T) {
	s := chapterStudio{episodeStudio: openCreativeStudio(t, true, platformCards)}
	url, nodes, src := s.extractPlatform(t, "第一集\n"+platformChapter)
	get := func(title string) (string, app.AssetDraft) {
		t.Helper()
		endpoint := url + "/asset-drafts/" + nodes[title].String()
		var p app.AssetDraft
		decode(t, requestJSON(t, s.public.Client(), "GET", endpoint, nil, nil, 200), &p)
		return endpoint, p
	}
	endpoint, p := get("皮箱")
	require.Len(t, p.ScriptEvidenceDigest, 64)
	require.Equal(t, platformChapter, p.ScriptEvidence)
	require.NotEqual(t, p.Description, p.ScriptEvidence)
	roleURL, other := get("阿禾")
	require.NotEmpty(t, other.ScriptEvidenceDigest)
	d := app.AssetDraftDecision{Digest: p.Digest, ScriptEvidenceDigest: other.ScriptEvidenceDigest}
	requestJSON(t, s.public.Client(), "POST", endpoint, d, nil, 409)
	path, unsupported := get("站台")
	require.Empty(t, unsupported.ScriptEvidenceDigest)
	requestJSON(t, s.public.Client(), "POST", path, app.AssetDraftDecision{Digest: unsupported.Digest, ScriptEvidenceDigest: p.ScriptEvidenceDigest}, nil, 409)
	d.ScriptEvidenceDigest = p.ScriptEvidenceDigest
	var saved, replay app.AssetDraft
	decode(t, requestJSON(t, s.public.Client(), "POST", endpoint, d, nil, 200), &saved)
	decode(t, requestJSON(t, s.public.Client(), "POST", endpoint, d, nil, 200), &replay)
	require.Equal(t, saved, replay)
	require.Equal(t, p.Digest, saved.AdoptedDigest)
	require.Equal(t, p.ScriptEvidence, saved.Description)
	require.NotNil(t, saved.EntryID)
	var detail bible.Detail
	s.request(t, "/bible/prop/"+saved.EntryID.String(), nil, &detail, 200)
	require.Equal(t, p.ScriptEvidence, detail.Current.Prop.Description)
	requestJSON(t, s.public.Client(), "POST", endpoint, app.AssetDraftDecision{Digest: p.Digest}, nil, 409)
	d.TargetID = saved.EntryID
	d.ExpectedRevision = saved.Revision
	requestJSON(t, s.public.Client(), "POST", endpoint, d, nil, 422)

	// A full-book character adoption must store a stable wardrobe quote
	// even before a reference image exists.
	var view script.EpisodeView
	s.request(t, "/episodes?version_id="+src.VersionID.String(), nil, &view, 200)
	var split script.SplitReceipt
	s.request(t, "/episodes/split/confirm", map[string]any{"version_id": src.VersionID, "expected_revision": src.ScriptRevision, "expected_split_revision": view.Head.SplitRevision, "candidate_set_id": view.Candidate.ID, "boundaries": view.Candidate.Boundaries}, &split, 200)
	require.Len(t, split.Episodes, 1)
	var adopted script.AdoptReceipt
	s.request(t, "/script-versions/"+src.VersionID.String()+"/adopt", map[string]any{"expected_revision": split.ScriptRevision, "expected_split_revision": split.SplitRevision}, &adopted, 200)
	choice := app.AssetDraftDecision{Digest: other.Digest, ScriptEvidenceDigest: other.ScriptEvidenceDigest, LookSplitSetID: &split.SplitSetID}
	var role app.AssetDraft
	decode(t, requestJSON(t, s.public.Client(), "POST", roleURL, choice, nil, 200), &role)
	require.NotNil(t, role.EntryID)
	var hero bible.Detail
	s.request(t, "/bible/character/"+role.EntryID.String(), nil, &hero, 200)
	looks := hero.Current.Character.Looks
	require.Len(t, looks, 2)
	for _, look := range looks {
		if len(look.AppliesTo) == 0 {
			continue
		}
		require.Len(t, look.AppliesTo, 1)
		require.Equal(t, split.Episodes[0].ID, look.AppliesTo[0].EpisodeID)
		require.Equal(t, "原文造型线索 “阿禾穿着一件风衣”。", look.Description)
		return
	}
	t.Fatal("missing scoped wardrobe quote")
}

func TestEpisodeAssetsOpenAsImageDrafts(t *testing.T) {
	bodies := []string{"阿禾，浅色风衣，白底头肩特写和正侧背三视图。", "小米，白底自然站立，正侧背等高。", "雨中站台无人空镜，檐口雨滴，远处铁轨汇聚。", "皮箱单件，斜俯拍完整箱体、提手和接缝。"}
	model := func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		return platformResult(raw, bodies)
	}
	s := chapterStudio{episodeStudio: openCreativeStudio(t, true, model)}
	split, manifest := s.stageFirstEpisode(t, "第一集\n"+platformChapter+"\n第二集\n列车开走了。")
	input := manifest(split.Episodes[0].ID)
	delete(input, "asset_delivery")
	url, result := s.runSkill(t, "drama-scene-assets", "提取本集角色、场景和道具，不生成媒体。", input)
	var cards []any
	for _, e := range result.Events {
		require.NotContains(t, e.Payload, "script_assets")
		if d, ok := e.Payload["canvas_draft"].(map[string]any); ok {
			cards = d["nodes"].([]any)
		}
	}
	require.Len(t, cards, len(bodies))
	state := s.state(t)
	for i, c := range cards {
		id := uuid.MustParse(c.(map[string]any)["node_id"].(string))
		n := episodeNode(t, state, id)
		require.Equal(t, graph.NodeTypeImage, n.NodeType)
		require.Nil(t, n.RefID)
		require.NotNil(t, n.Config.Draft)
		require.NotNil(t, n.Config.Draft.Composer)
		compiled, err := n.Config.Draft.Composer.Compile()
		require.NoError(t, err)
		require.Equal(t, bodies[i], compiled.Prompt)
		values := n.Config.Editor.Parameters.Values
		if i < 3 {
			require.JSONEq(t, `"16:9"`, string(values["assetRatio"]))
			var data struct {
				Episodes []struct {
					ID     uuid.UUID
					Number int
				}
			}
			require.NoError(t, json.Unmarshal(values["drama"], &data))
			require.Len(t, data.Episodes, 1)
			require.Equal(t, split.Episodes[0].ID, data.Episodes[0].ID)
			require.Equal(t, 1, data.Episodes[0].Number)
		} else {
			require.NotEmpty(t, values["assetRatio"])
			require.Greater(t, *n.Width, *n.Height)
		}
		var preview app.AssetDraft
		decode(t, requestJSON(t, s.public.Client(), "GET", url+"/asset-drafts/"+id.String(), nil, nil, 200), &preview)
		require.NotContains(t, preview.Description, "【生图建议】")
		require.NotEmpty(t, preview.Description)
		if n.Title == "站台" {
			// This fixture mentions a platform in prose but has no location heading.
			require.Empty(t, preview.ScriptEvidenceDigest)
		} else {
			require.NotEmpty(t, preview.ScriptEvidenceDigest)
		}
	}
}

func TestScriptStageRejectsPromptOnlyEvidence(t *testing.T) {
	model := func(_ context.Context, _ domain.Scope, _ uuid.UUID, _ json.RawMessage, _ int64) (domain.CallResult, error) {
		return platformCardResponse([]map[string]string{
			{"kind": "character", "title": "阿禾", "text": "阿禾穿着一件风衣。"},
			{"kind": "prop", "title": "皮箱", "text": "【生图建议】小米拿走皮箱。"},
		})
	}
	s := chapterStudio{episodeStudio: openCreativeStudio(t, true, model)}
	split, manifest := s.stageFirstEpisode(t, "第一集\n"+platformChapter+"\n第二集\n列车开走了。")
	before := s.state(t).CommitSeq
	url, run := s.runSkillUntil(t, "drama-scene-assets", "提取本集的角色和道具，不生成媒体。", manifest(split.Episodes[0].ID), "failed")
	for _, e := range run.Events {
		require.NotContains(t, e.Payload, "script_assets")
		require.NotContains(t, e.Payload, "canvas_draft")
	}
	operation := uuid.NewSHA1(uuid.MustParse(run.RootRunId), []byte("script_stage_assets"))
	first := uuid.NewSHA1(operation, []byte("candidate:0"))
	requestJSON(t, s.public.Client(), "GET", url+"/asset-drafts/"+first.String(), nil, nil, 404)
	require.Equal(t, before, s.state(t).CommitSeq)
}

func TestScriptStageSeparatesEvidenceFromImageDraft(t *testing.T) {
	bodies := []string{"阿禾风衣三视图", "小米全身正侧背", "雨中站台无人空镜", "单件皮箱斜俯视，保留金属扣"}
	model := func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		return platformResult(raw, bodies)
	}
	s := chapterStudio{episodeStudio: openCreativeStudio(t, true, model)}
	split, manifest := s.stageFirstEpisode(t, "第一集\n"+platformChapter+"\n第二集\n列车开走了。")
	before := s.state(t).CommitSeq
	url, run := s.runSkill(t, "drama-scene-assets", "提取本集的角色、场景和道具，不生成媒体。", manifest(split.Episodes[0].ID))
	operation := uuid.NewSHA1(uuid.MustParse(run.RootRunId), []byte("script_stage_assets"))
	id := uuid.NewSHA1(operation, []byte("candidate:0"))
	endpoint := url + "/asset-drafts/"
	var rows []app.AssetDraft
	decode(t, requestJSON(t, s.public.Client(), "GET", endpoint+id.String()+"/batch", nil, nil, 200), &rows)
	require.Len(t, rows, 4)
	for i, r := range rows {
		require.NotContains(t, r.Description, "【生图建议】")
		require.NotContains(t, r.Description, bodies[i])
		if i == 2 {
			require.Empty(t, r.ScriptEvidenceDigest)
			continue
		}
		require.NotEmpty(t, r.ScriptEvidenceDigest)
		decision := app.AssetDraftDecision{Digest: r.Digest, ScriptEvidenceDigest: r.ScriptEvidenceDigest}
		var saved, replayed app.AssetDraft
		path := endpoint + r.NodeID.String()
		decode(t, requestJSON(t, s.public.Client(), "POST", path, decision, nil, 200), &saved)
		decode(t, requestJSON(t, s.public.Client(), "POST", path, decision, nil, 200), &replayed)
		require.Equal(t, saved, replayed)
		require.Equal(t, r.ScriptEvidence, saved.Description)
		var detail bible.Detail
		s.request(t, "/bible/"+r.Kind+"/"+saved.EntryID.String(), nil, &detail, 200)
		if i == 3 {
			require.Equal(t, r.ScriptEvidence, detail.Current.Prop.Description)
			require.Equal(t, bodies[i], detail.Current.Prop.Prompt)
		} else {
			require.Equal(t, r.ScriptEvidence, detail.Current.Character.Description)
			require.Equal(t, bodies[i], detail.Current.Character.Definition.MultiViewPrompt)
		}
	}
	require.Equal(t, before, s.state(t).CommitSeq)
}

func TestVisualAssetUsesConfirmedEpisodeLinks(t *testing.T) {
	s := chapterStudio{episodeStudio: openEpisodeStudio(t, false)}
	s.setupChapters(t)
	presetID := uuid.New()
	require.NoError(t, s.business.Exec(`INSERT INTO workspace.style_preset
		(id, org_id, owner_scope_id, name, style_type, prompt_fragment, negative_prompt)
		VALUES (?, ?, ?, '月光', 'realistic', '月夜光影', '过曝')`, presetID, s.actor.OrgID, s.actor.ScopeID).Error)
	require.NoError(t, s.business.Exec(`UPDATE workspace.project SET style_preset_id=? WHERE id=?`, presetID, s.project).Error)
	var saved bible.Receipt
	s.request(t, "/bible/location", map[string]any{"expected_revision": 0, "location": map[string]string{"name": "旧站台", "description": "原文中夜间停靠", "prompt": "夜色中空旷的月台"}}, &saved, 200)
	path := "/bible/location/" + saved.EntryID.String()
	s.request(t, path+"/confirm", map[string]any{"expected_revision": saved.Revision}, &saved, 200)
	ep := s.episodes[1]
	url := s.public.URL + "/api/projects/" + s.project.String() + "/agent/episodes/" + ep.ID.String() + "/production"
	ref := app.EpisodeReference{Kind: "location", EntryID: saved.EntryID, VersionID: saved.VersionID}
	requestJSON(t, s.public.Client(), "PUT", url, app.EpisodeSettings{References: []app.EpisodeReference{ref}}, map[string]string{"Idempotency-Key": uuid.NewString()}, 200)
	before := s.state(t)
	for _, n := range before.CommandDocument.Nodes {
		require.NotEqual(t, saved.EntryID, n.ID)
	}
	var opened bible.Receipt
	s.request(t, path+"/open", map[string]any{"expected_revision": saved.Revision, "canvas_id": s.canvas}, &opened, 200)
	require.Equal(t, []uuid.UUID{s.canvas}, opened.CanvasIDs)
	node := episodeNode(t, s.state(t), saved.EntryID)
	require.Equal(t, graph.NodeTypeImage, node.NodeType)
	values := node.Config.Editor.Parameters.Values
	require.JSONEq(t, `{"id":"`+presetID.String()+`","name":"月光","prompt_fragment":"月夜光影","negative_prompt":"过曝"}`, string(values["assetStyle"]))
	require.JSONEq(t, `"16:9"`, string(values["assetRatio"]))
	var data struct {
		Episodes []struct {
			ID     uuid.UUID
			Number int
		}
	}
	require.NoError(t, json.Unmarshal(values["drama"], &data))
	require.Len(t, data.Episodes, 1)
	require.Equal(t, ep.ID, data.Episodes[0].ID)
	require.Equal(t, 2, data.Episodes[0].Number)
}
