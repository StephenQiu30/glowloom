package agentboundary_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image/jpeg"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
)

// The second model turn checks the decoded pixels on the actual chat wire, independent
// of any caption from the first turn. A JSON string containing base64 must not pass.
func TestSelectedVideoReviewReachesPiWithTimedFrames(t *testing.T) {
	env, actor, scope := publicApprovalEnvironment(t)
	registry, profile := episodeObjects(t, env)
	path := filepath.Join(t.TempDir(), "video.mp4")
	out, err := exec.CommandContext(t.Context(), "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=blue:size=128x128:r=10,drawbox=x=32:y=32:w=64:h=64:color=red:t=fill:enable='between(n,10,19)'", "-f", "lavfi", "-i", "anoisesrc=seed=7:amplitude=0.1:sample_rate=48000,volume=0:enable='between(t,1,2)'", "-t", "3", "-c:a", "aac", "-y", path).CombinedOutput()
	require.NoError(t, err, string(out))
	body, err := os.ReadFile(path)
	require.NoError(t, err)
	asset, loc := uuid.New(), uuid.New()
	key := "projects/" + scope.ProjectID.String() + "/video/2026/12/" + asset.String() + ".mp4"
	sum, size := fmt.Sprintf("%x", sha256.Sum256(body)), int64(len(body))
	require.NoError(t, registry.PutIfAbsent(t.Context(), objectstorage.Ref{ProfileID: profile, Bucket: sceneStorageBucket, Key: key}, bytes.NewReader(body), size, "video/mp4", sum))
	require.NoError(t, env.db.Exec("INSERT INTO media.object_location(id,profile_id,bucket,object_key,state,byte_size,sha256,mime_type) VALUES(?,?,?,?,'accepted',?,?,'video/mp4')", loc, profile, sceneStorageBucket, key, size, sum).Error)
	require.NoError(t, env.db.Exec(`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,sha256,moderation_status,duration_ms,width,height,fps) VALUES(?,?,'video','upload','ready',?,?,?,'video/mp4',?,?,'passed',3000,128,128,10)`, asset, scope.ProjectID, key, loc, "隐名素材.mp4", size, sum).Error)
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	var calls atomic.Int32
	var frames atomic.Int32
	var measured atomic.Bool
	b := agentwire.NewBoundary(db, func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
		var in modelInput
		if err := json.Unmarshal(raw, &in); err != nil {
			return domain.CallResult{}, err
		}
		n := calls.Add(1)
		if strings.Contains(string(raw), key) || strings.Contains(string(raw), "隐名素材") {
			return domain.CallResult{}, fmt.Errorf("physical locator leaked")
		}
		if n == 3 {
			if !strings.Contains(string(raw), "原片第2集") || !strings.Contains(string(raw), "1100、1500、1900") || strings.Contains(string(raw), "measured_ms") {
				return domain.CallResult{}, fmt.Errorf("missing segment context or excessive audio")
			}
			if err := verifyRedFrames(in); err != nil {
				return domain.CallResult{}, err
			}
			return completed(`{"output":"三次取样中央都是红色，待回放原片核对动作。","usage":{"input_tokens":4,"output_tokens":3},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
		}
		if n == 1 {
			if !strings.Contains(string(raw), asset.String()) {
				return domain.CallResult{}, fmt.Errorf("missing source pin")
			}
			return in.call(n, "media_reference_inspect", map[string]any{"asset_id": asset, "revision": 1, "media_kind": "video", "inspect_audio": true, "frame_times_ms": []int{600, 1350, 2450}})
		}
		for _, m := range in.Messages {
			if m.Role == "tool" {
				if strings.Contains(string(m.Content), "/9j/") {
					return domain.CallResult{}, fmt.Errorf("jpeg in text result")
				}
				measured.Store(strings.Contains(string(m.Content), "measured_ms") && strings.Contains(string(m.Content), "quiet") && strings.Contains(string(m.Content), "1350 ms"))
			}
			if m.Role != "user" {
				continue
			}
			var parts []struct {
				Type  string
				Image struct{ URL string } `json:"image_url"`
			}
			if json.Unmarshal(m.Content, &parts) != nil {
				continue
			}
			for _, p := range parts {
				if p.Type != "image_url" {
					continue
				}
				data, ok := strings.CutPrefix(p.Image.URL, "data:image/jpeg;base64,")
				if !ok {
					return domain.CallResult{}, fmt.Errorf("external frame")
				}
				raw, err := base64.StdEncoding.DecodeString(data)
				if err != nil {
					return domain.CallResult{}, err
				}
				im, err := jpeg.Decode(bytes.NewReader(raw))
				if err != nil {
					return domain.CallResult{}, err
				}
				r, _, blue, _ := im.At(im.Bounds().Dx()/2, im.Bounds().Dy()/2).RGBA()
				index := frames.Add(1)
				if (index == 2 && r <= blue) || (index != 2 && blue <= r) {
					return domain.CallResult{}, fmt.Errorf("wrong frame %d", index)
				}
			}
		}
		return completed(`{"output":"第二个取样点颜色发生变化，对应低电平时段，请回放原片确认。","usage":{"input_tokens":4,"output_tokens":3},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
	}).WithMediaObjects(mediaobjects.NewRoutedReadObjects(registry))
	client, runs, session := openPublicApproval(t, env, actor, scope, b)
	draft := boundaryDraft("只审阅视频 1 的画面和异常静音，核对中间一秒左右的前后取样，不重做。")
	draft["references"] = []any{map[string]any{"id": "video-1", "source": map[string]any{"kind": "media", "sourceId": asset.String(), "sourceVersion": "1"}, "bindingGeneration": 1, "mediaKind": "video", "role": "reference_video", "order": 0}}
	draft["labelState"] = map[string]any{"highWater": map[string]any{"video": 1, "audio": 0, "image": 0, "subject": 0}, "allocations": map[string]any{"video-1": map[string]any{"labelKind": "video", "ordinal": 1}}}
	request := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "input": draft, "manifest": map[string]any{"model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10}, "budget_micros": 10000000}
	var accepted runtimeclient.AcceptedRun
	decode(t, requestJSON(t, client, http.MethodPost, runs, request, nil, http.StatusAccepted), &accepted)
	snapshot := waitState(t, client, runs+"/"+accepted.RootRunId, "completed")
	require.EqualValues(t, 2, calls.Load())
	require.EqualValues(t, 3, frames.Load())
	require.True(t, measured.Load())
	raw, err := json.Marshal(snapshot)
	require.NoError(t, err)
	require.NotContains(t, string(raw), "/9j/")
	require.NotContains(t, string(raw), key)
	var tools []string
	require.NoError(t, env.db.Raw("SELECT name FROM agent_business.call_receipt WHERE root_run_id=? AND kind='tool'", accepted.RootRunId).Scan(&tools).Error)
	require.Equal(t, []string{"media_reference_inspect"}, tools)
	follow := boundaryDraft("仅核对所选原片段，给出本土化建议。")
	follow["references"] = draft["references"]
	follow["labelState"] = draft["labelState"]
	scopeRun := verifySelectedSegment(t, client, runs, session, follow, asset, snapshot.State.ExecutionRevision)
	require.EqualValues(t, 3, calls.Load())
	var orderCount int
	require.NoError(t, env.db.Raw("SELECT count(*) FROM ai.request WHERE run_id=?", scopeRun).Row().Scan(&orderCount))
	require.Zero(t, orderCount)
	require.NoError(t, env.db.Raw("SELECT name FROM agent_business.call_receipt WHERE root_run_id=? AND kind='tool'", scopeRun).Scan(&tools).Error)
	require.Equal(t, []string{"media_reference_inspect"}, tools)
}

func verifySelectedSegment(t *testing.T, client *http.Client, runs string, session runtimeclient.SessionView, draft map[string]any, asset uuid.UUID, revision int64) string {
	t.Helper()
	var skills []domain.SkillVersion
	base := strings.TrimSuffix(runs, "/sessions/"+session.Id+"/runs")
	decode(t, requestJSON(t, client, http.MethodGet, base+"/skills", nil, nil, http.StatusOK), &skills)
	var digest string
	for _, s := range skills {
		if s.BuiltinName == "video-segment-review" {
			digest = s.ResourceHash
		}
	}
	require.NotEmpty(t, digest)
	segment := map[string]any{"episode": 2, "asset_id": asset, "revision": 1, "start_ms": 1000, "end_ms": 2000}
	manifest := map[string]any{
		"model_key": "boundary-fixture", "max_tokens": 256, "max_micros": 10,
		"builtin_skills": []map[string]string{{"name": "video-segment-review", "digest": digest}},
		"studio_context": map[string]any{"source_segment": segment},
	}
	submit := func(status int) []byte {
		input := map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": revision, "input": draft, "manifest": manifest, "budget_micros": 10000000}
		return requestJSON(t, client, http.MethodPost, runs, input, nil, status)
	}
	segment["start_ms"] = 2000
	submit(http.StatusUnprocessableEntity)
	segment["start_ms"] = 1000
	segment["revision"] = 2
	submit(http.StatusConflict)
	segment["revision"] = 1
	manifest["canvas_selection"] = map[string]any{}
	submit(http.StatusUnprocessableEntity)
	delete(manifest, "canvas_selection")
	var accepted runtimeclient.AcceptedRun
	decode(t, submit(http.StatusAccepted), &accepted)
	snap := waitState(t, client, runs+"/"+accepted.RootRunId, "completed")
	raw, err := json.Marshal(snap)
	require.NoError(t, err)
	require.NotContains(t, string(raw), "/9j/")
	require.Contains(t, string(raw), "三次取样")
	return accepted.RootRunId
}

func verifyRedFrames(in modelInput) error {
	var n int
	for _, o := range in.Tools {
		if strings.Contains(o.Name, "operation_") || strings.Contains(o.Name, "media_reference_inspect") || strings.Contains(o.Name, "canvas_") {
			return fmt.Errorf("unexpected tool %s", o.Name)
		}
	}
	for _, m := range in.Messages {
		if m.Role != "user" {
			continue
		}
		var parts []struct {
			Type  string
			Image struct{ URL string } `json:"image_url"`
		}
		if json.Unmarshal(m.Content, &parts) != nil {
			continue
		}
		for _, p := range parts {
			if p.Type != "image_url" {
				continue
			}
			data, ok := strings.CutPrefix(p.Image.URL, "data:image/jpeg;base64,")
			if !ok {
				return fmt.Errorf("nonlocal frame")
			}
			body, err := base64.StdEncoding.DecodeString(data)
			if err != nil {
				return err
			}
			picture, err := jpeg.Decode(bytes.NewReader(body))
			if err != nil {
				return err
			}
			r, _, b, _ := picture.At(picture.Bounds().Dx()/2, picture.Bounds().Dy()/2).RGBA()
			if r <= b {
				return fmt.Errorf("frame outside selection")
			}
			n++
		}
	}
	if n != 3 {
		return fmt.Errorf("got %d frames", n)
	}
	return nil
}
