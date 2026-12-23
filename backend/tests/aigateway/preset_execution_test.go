package aigateway_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha1"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/netip"
	"os/exec"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/adapter/credentialseal"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// The gateway, production drivers, project authorization, catalogue, quotes, job
// handlers, media archiver and ledger run together. Only external I/O is replaced.
type presetExecution struct {
	current                *testing.T
	db                     *gorm.DB
	project                uuid.UUID
	actor                  identity.Principal
	client                 *provider.Client
	sealer                 *credentialseal.Sealer
	creation               aigateway.Creation
	handlers               map[string]taskruntime.Handler
	upstream, image, audio string
	mode                   string
	references             map[string]uuid.UUID
	sent                   int
}

func presetReference(t *testing.T, db *gorm.DB, project uuid.UUID, kind, name, mime string, body []byte, width, height int) uuid.UUID {
	t.Helper()
	id, location := uuid.New(), uuid.New()
	key := "projects/" + project.String() + "/" + kind + "/" + id.String() + "/" + name
	digest := domain.Digest(body)
	require.NoError(t, db.Exec(`INSERT INTO media.object_location(id,profile_id,bucket,object_key,state,byte_size,sha256,mime_type) VALUES(?,'ai-delivery-fixture','ai-delivery-fixture-1250000000',?,'accepted',?,?,?)`, location, key, len(body), digest, mime).Error)
	require.NoError(t, db.Exec(`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,sha256,moderation_status,duration_ms,width,height) VALUES(?,?,?,'upload','ready',?,?,?,?,?,?,'passed',4000,?,?)`, id, project, kind, key, location, name, mime, len(body), digest, width, height).Error)
	return id
}

func newPresetExecution(t *testing.T, db *gorm.DB, actor identity.Principal, project uuid.UUID) *presetExecution {
	t.Helper()
	f := &presetExecution{current: t, db: db, actor: actor, project: project, handlers: map[string]taskruntime.Handler{}, references: map[string]uuid.UUID{}}
	photo, speech := pngBytes(t), actualMP3(t)
	f.image, f.audio = base64.StdEncoding.EncodeToString(photo), base64.StdEncoding.EncodeToString(speech)
	video, err := exec.CommandContext(t.Context(), "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=1280x720:r=24", "-t", "4", "-c:v", "libx264", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
	require.NoError(t, err)
	objects := &durableBytes{t: t, db: db, routes: pgmedia.NewStorageRoutes(db), files: map[string][]byte{}}
	registry := fixtureMediaStorage(t, db)
	for _, source := range []struct {
		kind, name, mime string
		body             []byte
	}{{"image", "frame.png", "image/png", photo}, {"audio", "voice.mp3", "audio/mpeg", speech}, {"video", "clip.mp4", "video/mp4", video}} {
		f.references[source.kind] = presetReference(t, db, project, source.kind, source.name, source.mime, source.body, 1280, 720)
	}
	private, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	publicDER, err := x509.MarshalPKIXPublicKey(&private.PublicKey)
	require.NoError(t, err)
	privateDER, err := x509.MarshalPKCS8PrivateKey(private)
	require.NoError(t, err)
	f.sealer, err = credentialseal.NewSealer("catalogue-test", pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: publicDER}))
	require.NoError(t, err)
	unsealer, err := credentialseal.NewUnsealer("catalogue-test", pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: privateDER}))
	require.NoError(t, err)
	f.client = provider.New(unsealer, &http.Client{Transport: transportFunc(f.respond)}).WithLookup(func(context.Context, string, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("8.8.8.8")}, nil
	}).WithMediaReferences(func(_ context.Context, _ application.Dispatch, refs []domain.Reference) ([]operation.ProviderReference, error) {
		resolved := make([]operation.ProviderReference, 0, len(refs))
		for _, ref := range refs {
			var kind string
			for k, id := range f.references {
				if id == ref.ID {
					kind = k
					break
				}
			}
			require.NotEmpty(f.current, kind)
			require.NotEmpty(f.current, ref.Version)
			resolved = append(resolved, operation.ProviderReference{MediaKind: kind, Role: ref.Role, URL: "https://fixture.example/" + kind})
		}
		return resolved, nil
	})
	runtime := &aigateway.Runtime{DB: db, Objects: registry, Provider: f.client, ResultDownloads: presetMediaDownload{image: photo, audio: speech, video: video}, MediaArchive: mediaapp.NewGeneratedOutputArchiver(objects.routes, objects, mediaflow.FFProber{}, mediaflow.FFRenderer{})}
	f.creation = aigateway.Creation{Runtime: runtime}
	runtime.RegisterWorker(f.handlers)
	return f
}

func (f *presetExecution) run(t *testing.T, model domain.Model, capability, mode string) {
	t.Helper()
	f.mode = mode
	defer func() { f.mode = "" }()
	input := operationhttp.QuoteItemRequest{ModelKey: model.Name, Capability: capability, Mode: mode, Prompt: "目录验收", OutputCount: 1}
	if capability == "text.generate" {
		input = entrypointTextInput(model)
	}
	ref := func(kind, role string) {
		input.MediaInputs = append(input.MediaInputs, operationhttp.QuoteMediaInput{MediaAssetID: f.references[kind], Role: role})
	}
	if mode == catalog.ArkAudioTranslate {
		input.Params = json.RawMessage(`{"include_subtitles":true}`)
	}
	switch mode {
	case "image_layers":
		ref("image", "reference_image")
		input.Prompt = ""
	case "omni_reference", "video_edit", "video_extend":
		switch {
		case f.upstream == "doubao-seedance-2-5-flash-261115" && mode == "omni_reference":
			ref("audio", "reference_audio")
		case model.VideoMetering != nil:
			ref("video", "reference_video")
		default:
			ref("image", "reference_image")
		}
	case catalog.ArkAudioReference:
		if model.Price.MediaTariff != nil && model.Price.MediaTariff.ArkAudio != nil {
			ref("image", "reference_image")
		}
	case catalog.ArkAudioVideo, catalog.ArkAudioTranslate:
		role := "reference_video"
		if mode == catalog.ArkAudioTranslate {
			role, input.Prompt = "dubbing_video", ""
		}
		ref("video", role)
	case catalog.ArkAudioSeparate:
		ref("audio", "separate_audio")
	case "image2image":
		ref("image", "reference_image")
	case "image2video":
		ref("image", "first_frame")
		if model.AdaptiveVideoMode(mode) {
			ref("image", "last_frame")
		}
	case "motion":
		ref("image", "character_image")
		ref("video", "driving_video")
		input.Prompt = ""
	case "avatar":
		ref("image", "character_image")
		ref("audio", "driving_audio")
		input.Prompt = ""
	}
	if model.AdaptiveVideoMode(mode) {
		version := model.ID.String()
		before := f.sent
		estimate, err := f.creation.Estimate(t.Context(), f.actor, f.project, prompt.Draft{
			SchemaVersion: 1, ModelVersion: &version, Mode: &mode,
			Params:     map[string]any{},
			Document:   prompt.Document{Type: "doc", Content: []prompt.Paragraph{{Type: "paragraph"}}},
			References: []prompt.Reference{},
			LabelState: prompt.LabelState{
				HighWater:   map[string]int64{"image": 0, "video": 0, "audio": 0, "subject": 0},
				Allocations: map[string]prompt.LabelAllocation{},
			},
		})
		require.NoError(t, err)
		require.NotEmpty(t, estimate.Credits)
		require.NotEqual(t, "0", estimate.Credits)
		expectedTokens := map[string]string{"image2video": "108000", "video_edit": "216000", "video_extend": "194400"}
		require.Equal(t, expectedTokens[mode], estimate.Quantity)
		require.Equal(t, before, f.sent, "empty-state estimates must not reach Ark")
	}
	quote, err := f.creation.Quote(t.Context(), f.actor, f.project, uuid.NewString(), input)
	require.NoError(t, err)
	_, err = f.creation.Confirm(t.Context(), f.actor, f.project, quote.OperationID, "confirm")
	require.NoError(t, err)
	before := f.sent
	run := func(kind string) {
		t.Helper()
		_, err := f.handlers[kind](t.Context(), taskruntime.Job{Kind: kind, BusinessID: quote.OperationID.String()})
		require.NoError(t, err, kind)
	}
	run(pg.ExecutionKind)
	if capability == "video.generate" {
		run("ai.poll")
	}
	if model.Protocol == "media" {
		run("ai.deliver")
		run("ai.settle")
	}
	task, err := f.creation.Task(t.Context(), f.actor, f.project, quote.OperationID)
	require.NoError(t, err)
	require.Equal(t, "completed", string(task.Status), "%+v", task)
	require.Equal(t, before+1, f.sent, "one original supplier generation")
	if model.Protocol == "media" {
		count := 1
		if mode == "image_layers" || mode == catalog.ArkAudioSeparate {
			count = 2
		}
		if mode == catalog.ArkAudioTranslate {
			count = 3
		}
		require.Len(t, task.Outputs, count)
		for _, result := range task.Outputs {
			require.NotNil(t, result.MediaAssetID)
		}
	}
	if tariff := model.Price.MediaTariff; tariff != nil && tariff.ArkAudio != nil {
		var charged int64
		require.NoError(t, f.db.Raw("SELECT spent_delta FROM ai.money_event WHERE request_id=? AND kind='settle'", quote.OperationID).Row().Scan(&charged))
		want := map[string]int64{catalog.ArkAudioText: 1, catalog.ArkAudioReference: 1, catalog.ArkAudioVideo: 5, catalog.ArkAudioTranslate: 4, catalog.ArkAudioSeparate: 1}
		require.Equal(t, want[mode], charged, "charge must use original duration_ms")
	}
	if model.VideoMetering != nil {
		rate := model.Price.Output
		if slices.ContainsFunc(input.MediaInputs, func(ref operationhttp.QuoteMediaInput) bool {
			return ref.Role == "reference_video"
		}) {
			rate = model.Price.VideoReferenceOutput
		}
		var amount int64
		require.NoError(t, f.db.Raw("SELECT (receipt->>'purchase_micros')::bigint FROM ai.attempt WHERE request_id=?", quote.OperationID).Row().Scan(&amount))
		require.EqualValues(t, rate*30000/1000000, amount, "settle supplier-reported video tokens at the input-specific rate")
	}
	var charges int
	require.NoError(t, f.db.Raw("SELECT count(*) FROM ai.money_event WHERE request_id=? AND kind='settle'", quote.OperationID).Row().Scan(&charges))
	require.Equal(t, 1, charges)
}

func (f *presetExecution) respond(req *http.Request) (*http.Response, error) {
	t := f.current
	path := req.URL.Path
	key := strings.TrimPrefix(req.Header.Get("Authorization"), "Bearer ")
	if key == "" {
		key = req.Header.Get("X-Api-Key")
	}
	require.Equal(t, "directory-fixture", key, "reopen the credential sealed for this channel")
	switch {
	case strings.HasSuffix(path, "/models"):
		return mediaResponse(200, `{"object":"list","data":[]}`), nil
	case path == "/api/v1/key":
		return mediaResponse(200, `{"data":{"label":"catalogue-fixture"}}`), nil
	case path == "/v1/credits":
		return mediaResponse(200, `{"balance":"1","total_used":"0"}`), nil
	case strings.HasSuffix(path, "/tts/bidirection"):
		out := mediaResponse(101, "")
		out.Header.Set("Upgrade", "websocket")
		out.Header.Set("Connection", "Upgrade")
		hash := sha1.Sum([]byte(req.Header.Get("Sec-WebSocket-Key") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
		out.Header.Set("Sec-WebSocket-Accept", base64.StdEncoding.EncodeToString(hash[:]))
		return out, nil
	case strings.Contains(path, "/get_result"):
		var body map[string]string
		require.NoError(t, json.NewDecoder(req.Body).Decode(&body))
		if body["task_id"] == "0" {
			return mediaResponse(200, `{"code":10000,"data":{"status":"not_found"},"request_id":"test"}`), nil
		}
		require.Equal(t, "preset-video", body["task_id"])
		return mediaResponse(200, `{"code":10000,"data":{"task_id":"preset-video","status":"done","video_url":"https://fixture.tos-cn-beijing.volces.com/out.mp4"}}`), nil
	case strings.HasSuffix(path, "/tasks/preset-video"):
		return mediaResponse(200, `{"id":"preset-video","status":"succeeded","content":{"video_url":"https://fixture.tos-cn-beijing.volces.com/out.mp4"},"usage":{"completion_tokens":30000,"total_tokens":30000}}`), nil
	}
	require.Equal(t, http.MethodPost, req.Method)
	f.sent++
	var body map[string]any
	require.NoError(t, json.NewDecoder(req.Body).Decode(&body))
	switch {
	case strings.HasSuffix(path, "/chat/completions"):
		require.Equal(t, f.upstream, body["model"])
		return mediaResponse(200, fmt.Sprintf(`{"model":%q,"choices":[{"message":{"role":"assistant","content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3,"prompt_tokens_details":{"cached_tokens":2},"completion_tokens_details":{"reasoning_tokens":1}}}`, f.upstream)), nil
	case strings.HasSuffix(path, "/responses"):
		require.Equal(t, f.upstream, body["model"])
		return mediaResponse(200, fmt.Sprintf(`{"id":"resp_test","model":%q,"status":"completed","object":"response","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"OK"}]}],"usage":{"input_tokens":12,"output_tokens":3,"input_tokens_details":{"cached_tokens":2},"output_tokens_details":{"reasoning_tokens":1}}}`, f.upstream)), nil
	case strings.HasSuffix(path, "/images/generations"), strings.HasSuffix(path, "/images"):
		require.Equal(t, f.upstream, body["model"])
		if body["layer_decomposition"] == true {
			return mediaResponse(200, fmt.Sprintf(`{"model":%q,"data":[{"url":"https://fixture.tos-cn-beijing.volces.com/layer-0.png","size":"32x32","z_index":0},{"url":"https://fixture.tos-cn-beijing.volces.com/layer-1.png","size":"32x32","z_index":1}],"usage":{"generated_images":2,"input_images":1}}`, f.upstream)), nil
		}
		out := mediaResponse(200, fmt.Sprintf(`{"data":[{"b64_json":%q}],"usage":{"cost":0.06,"input_tokens":19,"input_tokens_details":{"text_tokens":19,"image_tokens":0},"output_tokens":1173,"output_tokens_details":{"text_tokens":0,"image_tokens":1173},"total_tokens":1192}}`, f.image))
		out.Header.Set("X-Request-Id", "test-original-image")
		return out, nil
	case path == "/v4/ai/image-model":
		require.Equal(t, f.upstream, req.Header.Get("ai-model-id"))
		return mediaResponse(200, fmt.Sprintf(`{"images":[%q],"providerMetadata":{"gateway":{"generationId":"gen_01ARZ3NDEKTSV4RRFFQ69G5FAV","cost":"0.0605"}}}`, f.image)), nil
	case strings.HasSuffix(path, "/contents/generations"):
		require.Equal(t, f.upstream, body["model"])
		tracks := `[{"url":"https://fixture.tos-cn-beijing.volces.com/track.mp3"}]`
		for _, item := range body["content"].([]any) {
			if item.(map[string]any)["role"] == "separate_audio" {
				tracks = `[{"url":"https://fixture.tos-cn-beijing.volces.com/speaker.mp3","type":"speaker"},{"url":"https://fixture.tos-cn-beijing.volces.com/bgm.mp3","type":"bgm"}]`
			}
		}
		subtitles := ""
		if _, translated := body["dubbing_config"]; translated {
			subtitles = `,"subtitles":[{"format":"srt","url":"https://fixture.tos-cn-beijing.volces.com/generated.srt"}],"subtitles_source":[{"format":"srt","url":"https://fixture.tos-cn-beijing.volces.com/source.srt"}]`
		}
		return mediaResponse(200, fmt.Sprintf(`{"model":%q,"id":"ark-audio-fixture","content":{"audios":%s%s},"usage":{"duration_ms":5000,"final_duration_ms":6000}}`, f.upstream, tracks, subtitles)), nil
	case strings.HasSuffix(path, "/contents/generations/tasks"):
		require.Equal(t, f.upstream, body["model"])
		if catalog.IsSeedanceTokenModel(f.upstream) {
			require.Equal(t, true, body["generate_audio"])
			require.Equal(t, false, body["watermark"])
		}
		if catalog.UsesAdaptiveSeedanceGeometry(f.upstream) {
			switch f.mode {
			case "image2video":
				require.Equal(t, "adaptive", body["ratio"])
				items := body["content"].([]any)
				require.Len(t, items, 3)
				require.Equal(t, "first_frame", items[1].(map[string]any)["role"])
				require.Equal(t, "last_frame", items[2].(map[string]any)["role"])
			case "omni_reference":
				require.Equal(t, "reference", body["omni_reference_task_type"])
			case "video_edit", "video_extend":
				require.Equal(t, "adaptive", body["ratio"])
				require.Equal(t, strings.TrimPrefix(f.mode, "video_"), body["omni_reference_task_type"])
				if f.mode == "video_edit" {
					require.EqualValues(t, -1, body["duration"])
				}
			}
		}
		return mediaResponse(200, `{"id":"preset-video"}`), nil
	case strings.Contains(path, "/submit_task"):
		require.Equal(t, f.upstream, body["req_key"])
		return mediaResponse(200, `{"code":10000,"data":{"task_id":"preset-video"}}`), nil
	case strings.HasSuffix(path, "/tts/create"):
		require.Equal(t, f.upstream, body["model"])
		return mediaResponse(200, fmt.Sprintf(`{"audio":%q,"duration":0.2,"original_duration":0.2}`, f.audio)), nil
	case strings.HasSuffix(path, "/tts/unidirectional/sse"):
		require.Equal(t, f.upstream, req.Header.Get("X-Api-Resource-Id"))
		out := mediaResponse(200, fmt.Sprintf("data: {\"code\":0,\"data\":%q}\n\ndata: {\"code\":20000000,\"usage\":{\"text_words\":4}}\n\n", f.audio))
		out.Header.Set("Content-Type", "text/event-stream")
		return out, nil
	default:
		t.Fatalf("unexpected supplier path %s%s", req.Host, path)
		return nil, nil
	}
}

type presetMediaDownload struct{ image, audio, video []byte }

func (s presetMediaDownload) Download(ctx context.Context, url string) (*mediaapp.Downloaded, error) {
	switch {
	case strings.HasSuffix(url, ".mp3"):
		return mediaapp.ReadUpload(ctx, bytes.NewReader(s.audio), "fixture.mp3")
	case strings.HasSuffix(url, ".png"):
		return mediaapp.ReadUpload(ctx, bytes.NewReader(s.image), "fixture.png")
	case strings.HasSuffix(url, ".srt"):
		return mediaapp.ReadUpload(ctx, strings.NewReader("1\n00:00:00,000 --> 00:00:02,000\n测试对白\n"), "fixture.txt")
	default:
		return mediaapp.ReadUpload(ctx, bytes.NewReader(s.video), "fixture.mp4")
	}
}

func (s presetMediaDownload) DownloadAuthenticated(context.Context, string, string) (*mediaapp.Downloaded, error) {
	return nil, domain.ErrInvalid
}
