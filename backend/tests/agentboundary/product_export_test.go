package agentboundary_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os/exec"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
)

// Deterministic ambient noise gives the editor a real non-musical audio clip.
func (s *productStudio) addAmbience(t *testing.T, cut *graph.TimelineConfig) {
	t.Helper()
	audio, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anoisesrc=color=pink:duration=1.8:amplitude=0.08:seed=474", "-ar", "48000", "-ac", "1", "-f", "wav", "pipe:1").Output()
	require.NoError(t, err)
	asset, loc := uuid.New(), uuid.New()
	key := "projects/" + s.project.String() + "/audio/2026/12/" + asset.String() + ".wav"
	sum := fmt.Sprintf("%x", sha256.Sum256(audio))
	size := int64(len(audio))
	require.NoError(t, s.registry.PutIfAbsent(t.Context(), objectstorage.Ref{ProfileID: s.profile, Bucket: sceneStorageBucket, Key: key}, bytes.NewReader(audio), size, "audio/wave", sum))
	require.NoError(t, s.admin.Exec("INSERT INTO media.object_location(id,profile_id,bucket,object_key,state,byte_size,sha256,mime_type) VALUES(?,?,?,?,'accepted',?,?,'audio/wave')", loc, s.profile, sceneStorageBucket, key, size, sum).Error)
	require.NoError(t, s.admin.Exec(`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,sha256,moderation_status,duration_ms,audio_channels) VALUES(?,?,'audio','upload','ready',?,?,'氛围.wav','audio/wave',?,?,'passed',1800,1)`, asset, s.project, key, loc, size, sum).Error)
	track := uuid.New()
	duration := int64(1800)
	cut.Tracks = append(cut.Tracks, graph.TimelineTrack{ID: track, Kind: "audio", Label: "保留的环境声", Visible: true, Locked: true})
	cut.Clips = append(cut.Clips, graph.TimelineClip{ID: uuid.New(), TrackID: track, Kind: "audio", Title: "环境声", AssetID: &asset, AssetSHA256: sum, SourceDurationMS: &duration, DurationMS: duration, Volume: 1})
}

func TestProductPackagingChangePreservesEditAndExports(t *testing.T) {
	s := openProductStudio(t)
	endpoint, _ := s.run(t, "product-storyboard", "制作三镜商品分镜", s.placement, 202)
	base := endpoint + "/scene-timeline"
	preview := func() app.SceneTimeline {
		t.Helper()
		var view app.SceneTimeline
		decode(t, s.call(t, "GET", base, nil, 200), &view)
		require.Len(t, view.Shots, 3)
		return view
	}
	first := preview()
	require.Equal(t, &s.placement, first.ProductBriefID)
	for i, shot := range first.Shots {
		require.Len(t, shot.ShotDigest, 64)
		take := app.ProductTakeChoice{NodeID: shot.NodeID, ShotDigest: shot.ShotDigest, AssetID: s.videos[i], Revision: 1}
		s.call(t, "POST", base+"/takes", take, 200)
	}
	ready := preview()
	require.NotEmpty(t, ready.Digest)
	s.call(t, "POST", base, map[string]string{"digest": ready.Digest}, 200)
	assembled := preview()
	require.NotNil(t, assembled.TimelineNodeID)
	id := *assembled.TimelineNodeID
	node := episodeNode(t, s.state(t), id)
	cut := *node.Config.Timeline
	cut.Clips = slices.Clone(cut.Clips)
	cut.Clips[1].SourceStartMS = 100
	cut.Clips[1].DurationMS = 500
	cut.Clips[0].Title = "手工标题"
	s.addAmbience(t, &cut)
	edit := editorField(t, node, "timeline", map[string]any{"timeline": cut})
	_, err := canvasfixture.NewEditService(s.cutStore()).Edit(t.Context(), s.actor, s.canvas, uuid.NewString(), canvasfixture.EditInput{Operations: []graph.Operation{edit}})
	require.NoError(t, err)
	before := s.state(t)
	middle := assembled.Shots[1]
	change := app.PackagingChoice{NodeID: middle.NodeID, ShotDigest: middle.ShotDigest, PreviousBriefID: s.placement, BriefID: s.replacement}
	bad := change
	bad.NodeID = assembled.Shots[0].NodeID
	s.call(t, "POST", base+"/packaging", bad, 422)
	bad = change
	bad.BriefID = s.original
	s.call(t, "POST", base+"/packaging", bad, 404)
	bad = change
	bad.ShotDigest = assembled.Shots[0].ShotDigest
	s.call(t, "POST", base+"/packaging", bad, 409)
	require.Equal(t, before.CommandDocument.Revision, s.state(t).CommandDocument.Revision)
	for range 2 {
		s.call(t, "POST", base+"/packaging", change, 200)
	}
	after := s.state(t)
	require.Equal(t, before.CommandDocument.Revision+1, after.CommandDocument.Revision)
	require.Equal(t, before.CommandDocument.Edges, after.CommandDocument.Edges)
	var changed []uuid.UUID
	for _, old := range before.CommandDocument.Nodes {
		n := episodeNode(t, after, old.ID)
		if old.ID == middle.NodeID {
			require.Equal(t, s.images[1].String(), n.Config.Composer.References[0].Source.SourceID)
			continue
		}
		if old.NodeType == graph.NodeTypeVideo && old.RefID != nil && *old.RefID == s.videos[1] {
			require.Equal(t, s.images[1].String(), n.Config.Draft.Composer.References[0].Source.SourceID)
			changed = append(changed, old.ID)
			continue
		}
		require.Equal(t, old, n)
	}
	require.Len(t, changed, 1)
	all, _ := json.Marshal(after.CommandDocument)
	for _, secret := range []string{s.privateTitle, "IX-8876", s.source.String(), "靛蓝纸盒", s.images[0].String()} {
		require.NotContains(t, string(all), secret)
	}
	updated := preview()
	require.Equal(t, &s.replacement, updated.ProductBriefID)
	require.Equal(t, "needs_review", updated.Shots[1].Status)
	require.Empty(t, updated.Digest)
	require.Equal(t, assembled.Shots[0], updated.Shots[0])
	require.Equal(t, assembled.Shots[2], updated.Shots[2])
	require.Contains(t, updated.Shots[1].Prompt, "朱红礼盒")
	next := app.ProductTakeChoice{NodeID: middle.NodeID, ShotDigest: middle.ShotDigest, AssetID: s.videos[3], Revision: 1, PreviousAssetID: middle.AssetID, PreviousRevision: middle.Revision}
	s.call(t, "POST", base+"/takes", next, 409)
	next.ShotDigest = updated.Shots[1].ShotDigest
	next.AssetID, next.Revision = s.produceTake(t, changed[0])
	after = s.state(t)
	for range 2 {
		s.call(t, "POST", base+"/takes", next, 200)
	}
	final := preview()
	require.Equal(t, &id, final.TimelineNodeID)
	require.NotEmpty(t, final.Digest)
	require.Positive(t, final.ExportRevision)
	require.Equal(t, after.CommandDocument.Revision+1, final.ExportRevision)
	expected := cut
	expected.Clips[1].AssetID = &next.AssetID
	expected.Clips[1].SourceDurationMS = &final.Shots[1].DurationMS
	expected.Clips[1].AssetSHA256 = final.Shots[1].SHA256
	require.Equal(t, expected, *episodeNode(t, s.state(t), id).Config.Timeline)
	s.call(t, "POST", base, map[string]string{"digest": ready.Digest}, 409)
	require.EqualValues(t, 2, s.calls.Load())
	s.verifyFiles(t, final, expected)
}
