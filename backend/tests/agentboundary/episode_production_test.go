package agentboundary_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"hash/crc64"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/runtimeclient"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	biblehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/adapter/http"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	scripthttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/http"
	scriptobjects "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/objects"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	projecthttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediahttp "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/http"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	projectexport "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/editproject"
	toolff "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/ffmpeg"
	toolhttp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/http"
	tooltask "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/adapter/task"
	toolapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/mediatool/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
	"github.com/StephenQiu30/glowloom-server/backend/tests/agentfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/canvasfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/storagefixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/taskfixture"
)

// The real storage client addresses an isolated HTTP object fixture. Every uploaded
// and downloaded body goes through the same checksum and private read path as a normal export.
func episodeObjects(t *testing.T, env nodeEnvironment) (*objectstorage.Registry, string) {
	t.Helper()
	type entry struct {
		body      []byte
		mime, sha string
	}
	files := map[string]entry{}
	var mu sync.Mutex
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		key := r.URL.Path
		if r.Method == "PUT" {
			if _, dup := files[key]; dup {
				w.WriteHeader(409)
				_, _ = io.WriteString(w, "<Error><Code>FileAlreadyExists</Code></Error>")
				return
			}
			body, err := io.ReadAll(r.Body)
			if err != nil {
				http.Error(w, "read body", 400)
				return
			}
			sum := fmt.Sprintf("%x", sha256.Sum256(body))
			if sum != r.Header.Get("X-Cos-Meta-Sha256") {
				http.Error(w, "checksum mismatch", 400)
				return
			}
			files[key] = entry{body, r.Header.Get("Content-Type"), sum}
			w.Header().Set("ETag", `"test"`)
			w.Header().Set("X-Cos-Hash-Crc64ecma", strconv.FormatUint(crc64.Checksum(body, crc64.MakeTable(crc64.ECMA)), 10))
			return
		}
		obj, ok := files[key]
		if !ok {
			w.WriteHeader(404)
			if r.Method != "HEAD" {
				_, _ = io.WriteString(w, "<Error><Code>NoSuchKey</Code></Error>")
			}
			return
		}
		w.Header().Set("ETag", `"test"`)
		w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
		w.Header().Set("X-Cos-Meta-Sha256", obj.sha)
		w.Header().Set("Content-Type", obj.mime)
		w.Header().Set("Content-Length", strconv.Itoa(len(obj.body)))
		if r.Method == "GET" {
			_, _ = w.Write(obj.body)
		}
	}))
	t.Cleanup(server.Close)
	profile := "episode-" + uuid.NewString()
	cfg := storagefixture.Configuration(t, server.URL, sceneStorageBucket)
	cfg.Profiles[profile] = cfg.Profiles[cfg.DefaultWriteProfile]
	delete(cfg.Profiles, cfg.DefaultWriteProfile)
	cfg.DefaultWriteProfile = profile
	registry, err := objectstorage.OpenProfiles(cfg)
	require.NoError(t, err)
	t.Cleanup(registry.Close)
	require.NoError(t, pgmedia.NewStorageRoutes(env.db).RegisterProfiles(t.Context(), []media.StorageProfile{{ID: profile, Provider: "cos", Region: "us-east-1", Bucket: sceneStorageBucket, Endpoint: server.URL, SigningEndpoint: server.URL}}))
	var prior []string
	require.NoError(t, env.db.Raw("SELECT profile_id FROM media.storage_route WHERE singleton=1").Scan(&prior).Error)
	t.Cleanup(func() {
		if len(prior) == 0 {
			require.NoError(t, env.db.Exec("DELETE FROM media.storage_route WHERE singleton=1 AND profile_id=?", profile).Error)
			return
		}
		require.NoError(t, env.db.Exec("UPDATE media.storage_route SET profile_id=? WHERE singleton=1 AND profile_id=?", prior[0], profile).Error)
	})
	require.NoError(t, env.db.Exec("INSERT INTO media.storage_route(singleton,revision,profile_id) VALUES(1,1,?) ON CONFLICT(singleton) DO UPDATE SET profile_id=EXCLUDED.profile_id", profile).Error)
	return registry, profile
}

type episodeStudio struct {
	env                 nodeEnvironment
	registry            *objectstorage.Registry
	profile             string
	public              *httptest.Server
	project, canvas     uuid.UUID
	actor, collaborator identity.Principal
	business            *gorm.DB
	admin               *gorm.DB
	videos              []uuid.UUID
	images              []uuid.UUID
	calls               *[2]atomic.Int32
	interrupt           *atomic.Bool
	attempts            *exportAttempts
	newExports          func(*testing.T) *httptest.Server
	render              func(*testing.T, uuid.UUID)
}

func openEpisodeStudio(t *testing.T, team bool) episodeStudio {
	t.Helper()
	return openCreativeStudio(t, team, nil)
}

func openCreativeStudio(t *testing.T, team bool, model app.ModelCapability) episodeStudio {
	t.Helper()
	env := boundaryEnvironment(t)
	actor, project := agentfixture.CreationProject(t, env.db)
	var collaborator identity.Principal
	if team {
		actor, collaborator = episodeEditors(t, env.db, project, actor)
	}
	db := agentfixture.BusinessDatabase(t, env.adminURL)
	doc, err := canvas.NewService(pgcanvas.NewScopedStore(db, nil, mediawire.NewWorkerCanvasProjectAccess)).Create(t.Context(), actor, project, uuid.NewString(), canvas.CreateInput{Name: "回程", Kind: "short_drama"})
	require.NoError(t, err)
	require.NoError(t, env.db.Exec("UPDATE workspace.project SET initial_canvas_id=? WHERE id=?", doc.ID, project).Error)
	registry, profile := episodeObjects(t, env)
	scope := domain.Scope{ActorID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, ProjectID: project}
	storage := scriptobjects.NewRoutedStorage(registry, pgmedia.NewStorageRoutes(db))
	interrupt := new(atomic.Bool)
	calls := new([2]atomic.Int32)
	if model == nil {
		model = func(_ context.Context, _ domain.Scope, _ uuid.UUID, raw json.RawMessage, _ int64) (domain.CallResult, error) {
			if strings.Contains(string(raw), "只返回新景别") {
				return completed(`{"output":"近景","usage":{"input_tokens":4,"output_tokens":1},"stop_reason":"stop","model_key":"boundary-fixture"}`, 0), nil
			}
			if !strings.Contains(string(raw), "靛蓝风衣") || !strings.Contains(string(raw), "铜扣红箱") {
				return domain.CallResult{}, fmt.Errorf("model did not receive both confirmed definitions")
			}
			scene := "站台"
			if strings.Contains(string(raw), "车厢内") {
				scene = "车厢"
				calls[1].Add(1)
				if !strings.Contains(string(raw), "站台 · 特写") {
					return domain.CallResult{}, fmt.Errorf("second scene is missing its preceding storyboard")
				}
			} else {
				calls[0].Add(1)
			}
			var cards []map[string]string
			for _, shot := range []string{"全景", "中景", "特写"} {
				text := "阿禾带着行李箱。\n景别：" + shot
				if scene == "站台" && shot == "中景" {
					text += "\n对白：阿禾：还来得及。"
				}
				cards = append(cards, map[string]string{"kind": "shot", "title": scene + " · " + shot, "text": text})
			}
			if scene == "车厢" && interrupt.Swap(false) {
				cards = nil
			}
			body, _ := json.Marshal(map[string]any{"cards": cards, "reply": "分镜已完成"})
			out, _ := json.Marshal(map[string]any{"output": string(body), "usage": map[string]int{"input_tokens": 3, "output_tokens": 4}, "stop_reason": "stop", "model_key": "boundary-fixture"})
			return completed(string(out), 0), nil
		}
	}
	canvasRuntime := canvasfixture.RuntimeClient(t)
	library := biblewire.ProvideBibleStoreWithObjects(db, registry, nil).WithLibraryRoleCanvas(func(tx *gorm.DB) bible.LibraryRoleCanvas {
		return biblewire.NewLibraryRoleCanvas(tx, func(reader *gorm.DB) canvas.MediaReader {
			return mediawire.LegacyAssetReader(media.NewAssetQuery(pgmedia.NewScopedStore(reader, mediawire.NewMediaWorkerScopeAccess)))
		}, canvasRuntime)
	})
	definitions := bible.NewService(library, time.Now)
	boundary := agentwire.NewBoundary(db, model).WithProjectDefinitions(definitions).WithSourceObjects(storage).WithCanvasRuntime(canvasRuntime)
	businessKey, runtimeKey := uuid.NewString(), uuid.NewString()
	bridge := gin.New()
	boundary.BusinessHandler(businessKey).Register(bridge)
	registerChatFixture(bridge, businessKey, boundary.Store, boundary.Capabilities.Model)
	business := httptest.NewServer(bridge)
	t.Cleanup(business.Close)
	runtime, err := runtimeclient.New(env.start(t, business.URL, runtimeKey, businessKey), runtimeKey)
	require.NoError(t, err)
	router := gin.New()
	api := router.Group("/api", func(c *gin.Context) { c.Set("principal", actor); c.Set("request_id", uuid.NewString()) })
	agenthttp.NewPublicHandler(boundary.Store, boundary.Store, runtime).WithTurnarounds(boundary).WithProducts(boundary).WithEpisodeProduction(boundary).WithShotFields(boundary.ShotFieldDecision).WithAssetDrafts(boundary).WithShotDrafts(boundary).WithSceneTimeline(boundary.SceneTimeline).WithCanvasAccess(boundary.CheckCanvas).WithRunEvidence(boundary.RunEvidenceCurrent).WithConversationInputs(fixtureInputs{scope: scope}).Register(api)
	projecthttp.RegisterProducts(api, agentwire.Products(db))
	agenthttp.RegisterSkillManagement(api, boundary.Store, runtime.ListBuiltinSkills)
	scriptwire.BindCharacterReferences(biblewire.ProvideScriptCharacterReferences)
	mediahttp.NewHandler(media.NewAssetQuery(pgmedia.NewScopedStore(db, mediawire.NewMediaScopeAccess)), func(*gin.Context) (media.Actor, error) { return mediawire.Actor(actor), nil }).Register(api)
	services := scriptwire.ProvideReviewedServices(db, registry, agentwire.EpisodeImpact)
	who := func(*gin.Context) (script.Actor, error) { return scriptwire.Actor(actor), nil }
	scripthttp.NewSourceHandler(services.Sources, who).Register(api)
	scripthttp.NewVersionHandler(services.History, services.Adopt, who).Register(api)
	scripthttp.RegisterOccurrences(api, services.Occurrences, who)
	scripthttp.RegisterSceneInventory(api, services.Inventory, who)
	scripthttp.NewReviewHandler(services.Episodes, services.History, who).Register(api)
	biblehttp.NewHandler(definitions, func(*gin.Context) (bible.Actor, error) { return biblewire.Actor(actor), nil }).Register(api)
	store := mediawire.ProvideRoutedMediaExportStore(db, mediawire.NewMediaWorkerScopeAccess)
	reader := mediaobjects.NewRoutedReadObjects(registry)
	toolhttp.NewHandler(store, toolapp.NewRoutedExportQuery(store, reader, reader, time.Minute)).Register(api)
	engine, err := toolff.NewRenderer(mediaflow.FFProber{})
	require.NoError(t, err)
	attempts := &exportAttempts{}
	s := episodeStudio{env: env, registry: registry, profile: profile, business: db, collaborator: collaborator, calls: calls, interrupt: interrupt, project: project, canvas: doc.ID, actor: actor, admin: env.db, attempts: attempts, newExports: func(t *testing.T) *httptest.Server {
		router := gin.New()
		api := router.Group("/api", func(c *gin.Context) { c.Set("principal", actor) })
		scope := agentfixture.BusinessDatabase(t, env.adminURL)
		store := mediawire.ProvideRoutedMediaExportStore(scope, mediawire.NewMediaWorkerScopeAccess)
		reader := mediaobjects.NewRoutedReadObjects(registry)
		toolhttp.NewHandler(store, toolapp.NewRoutedExportQuery(store, reader, reader, time.Minute)).Register(api)
		server := httptest.NewServer(router)
		t.Cleanup(server.Close)
		return server
	}, render: func(t *testing.T, id uuid.UUID) {
		worker := toolapp.NewRoutedWorker(store, mediawire.ToolObjects(db, registry), episodeRenderer{projectexport.NewRenderer(engine), attempts}, mediaflow.FFProber{}, mediaflow.FFUploadRenderer{})
		taskfixture.RunWork(t, env.db, tooltask.Export, map[string]any{"job_id": id}, tooltask.ExportHandler(worker, store))
	}}
	for i, color := range []string{"red", "green", "blue", "yellow", "purple", "cyan"} {
		asset, loc := uuid.New(), uuid.New()
		s.videos = append(s.videos, asset)
		path, sum, size := sceneColorClip(t, color, 600)
		body, e := os.ReadFile(path)
		require.NoError(t, e)
		key := "projects/" + project.String() + "/video/2026/12/" + asset.String() + ".mp4"
		require.NoError(t, registry.PutIfAbsent(t.Context(), objectstorage.Ref{ProfileID: profile, Bucket: sceneStorageBucket, Key: key}, bytes.NewReader(body), size, "video/mp4", sum))
		require.NoError(t, env.db.Exec("INSERT INTO media.object_location(id,profile_id,bucket,object_key,state,byte_size,sha256,mime_type) VALUES(?,?,?,?,'accepted',?,?,'video/mp4')", loc, profile, sceneStorageBucket, key, size, sum).Error)
		require.NoError(t, env.db.Exec(`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,sha256,moderation_status,duration_ms,width,height,fps) VALUES(?,?,'video','upload','ready',?,?,?,'video/mp4',?,?,'passed',600,64,64,50)`, asset, project, key, loc, fmt.Sprintf("镜头%d.mp4", i+1), size, sum).Error)
	}
	for i, name := range []string{"阿禾造型.png", "铜扣红箱.png"} {
		s.images = append(s.images, studioImage(t, env.db, registry, profile, project, i, name))
	}
	s.public = httptest.NewServer(router)
	t.Cleanup(s.public.Close)
	return s
}

func studioImage(t *testing.T, db *gorm.DB, registry *objectstorage.Registry, profile string, project uuid.UUID, i int, name string) uuid.UUID {
	t.Helper()
	c := []color.RGBA{{44, 51, 94, 255}, {166, 50, 41, 255}}[i]
	im := image.NewRGBA(image.Rect(0, 0, 16, 16))
	draw.Draw(im, im.Bounds(), image.NewUniform(c), image.Point{}, draw.Src)
	var buf bytes.Buffer
	require.NoError(t, png.Encode(&buf, im))
	asset, loc := uuid.New(), uuid.New()

	key := "projects/" + project.String() + "/image/2026/12/" + asset.String() + ".png"
	sum := fmt.Sprintf("%x", sha256.Sum256(buf.Bytes()))
	size := int64(buf.Len())
	require.NoError(t, registry.PutIfAbsent(t.Context(), objectstorage.Ref{ProfileID: profile, Bucket: sceneStorageBucket, Key: key}, bytes.NewReader(buf.Bytes()), size, "image/png", sum))
	require.NoError(t, db.Exec("INSERT INTO media.object_location(id,profile_id,bucket,object_key,state,byte_size,sha256,mime_type) VALUES(?,?,?,?,'accepted',?,?,'image/png')", loc, profile, sceneStorageBucket, key, size, sum).Error)
	require.NoError(t, db.Exec("INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,sha256,moderation_status,width,height) VALUES(?,?,'image','upload','ready',?,?,?,'image/png',?,?,'passed',16,16)", asset, project, key, loc, name, size, sum).Error)
	return asset
}

func TestStudioEpisodeExport(t *testing.T) { testEpisodeExport(t, false) }
func TestBasicEpisodeExport(t *testing.T)  { testEpisodeExport(t, true) }
func testEpisodeExport(t *testing.T, basic bool) {
	s := openEpisodeStudio(t, !basic)
	project := s.public.URL + "/api/projects/" + s.project.String()
	client := s.public.Client()
	post := func(path string, body any) []byte {
		return requestJSON(t, client, "POST", project+path, body, map[string]string{"Idempotency-Key": uuid.NewString()}, 200)
	}
	get := func(path string) []byte { return requestJSON(t, client, "GET", project+path, nil, nil, 200) }
	story := "第一场 站台\n阿禾提起行李箱。\n第二场 车厢内\n阿禾把行李箱交给乘务员。"
	var source script.SourceReceipt
	decode(t, post("/script-sources", map[string]any{"expected_revision": 0, "rights_confirmed": true, "source_kind": "chapter", "title": "回程", "status": "draft", "document": episodeDocument(story), "provenance": map[string]any{}}), &source)
	var view script.EpisodeView
	decode(t, get("/episodes?version_id="+source.VersionID.String()), &view)
	var split script.SplitReceipt
	decode(t, post("/episodes/split/confirm", map[string]any{"version_id": source.VersionID, "expected_revision": source.ScriptRevision, "expected_split_revision": view.Head.SplitRevision, "candidate_set_id": view.Candidate.ID, "boundaries": view.Candidate.Boundaries}), &split)
	require.Len(t, split.Episodes, 1)
	ep := "/agent/episodes/" + split.Episodes[0].ID.String()
	var refs []app.EpisodeReference
	for i, spec := range [][]string{{"character", "阿禾", "靛蓝风衣"}, {"prop", "行李箱", "铜扣红箱"}} {
		var made bible.Receipt
		decode(t, post("/bible/"+spec[0], map[string]any{"expected_revision": 0, spec[0]: map[string]string{"name": spec[1], "description": spec[2]}}), &made)
		decode(t, post("/bible/"+spec[0]+"/"+made.EntryID.String()+"/confirm", map[string]any{"expected_revision": made.Revision}), &made)
		refs = append(refs, app.EpisodeReference{Kind: spec[0], EntryID: made.EntryID, VersionID: made.VersionID, ImageID: &s.images[i], ImageRevision: 1})
	}
	var plan app.EpisodeProduction
	decode(t, get(ep+"/production"), &plan)
	require.Len(t, plan.Scenes, 2)
	require.Empty(t, plan.Continuity)
	var place bible.Receipt
	decode(t, post("/bible/location", map[string]any{"expected_revision": 0, "location": map[string]string{"name": "站台", "description": "雨中车站"}}), &place)
	decode(t, post("/bible/location/"+place.EntryID.String()+"/confirm", map[string]any{"expected_revision": place.Revision}), &place)
	refs = append(refs, app.EpisodeReference{Kind: "location", EntryID: place.EntryID, VersionID: place.VersionID})
	settings := app.EpisodeSettings{References: refs}
	decode(t, requestJSON(t, client, "PUT", project+ep+"/production", settings, nil, 200), &plan)
	require.NotEmpty(t, plan.Continuity)
	require.Len(t, plan.Definitions, 3)
	if basic {
		requestJSON(t, client, "POST", project+ep+"/storyboard", map[string]any{"scene": 0, "continuity": "stale"}, nil, 409)
		for i := range plan.Scenes {
			for range 2 {
				decode(t, post(ep+"/storyboard", map[string]any{"scene": i, "continuity": plan.Continuity}), &plan)
				require.Len(t, plan.Scenes[i].Deliveries, 1)
			}
		}
	} else {
		var skills []domain.SkillVersion
		decode(t, get("/agent/skills"), &skills)
		var hash string
		for _, sk := range skills {
			if sk.BuiltinName == "drama-scene-shots" {
				hash = sk.ResourceHash
			}
		}
		require.NotEmpty(t, hash)
		s.interrupt.Store(true)
		runEpisode := func(want string) runtimeclient.AcceptedRun {
			var session runtimeclient.SessionView
			decode(t, requestJSON(t, client, "POST", project+"/agent/sessions", map[string]any{"request_id": uuid.NewString(), "title": "整集分镜", "canvas_id": s.canvas}, nil, 201), &session)
			url := project + "/agent/sessions/" + session.Id + "/runs"
			var run runtimeclient.AcceptedRun
			decode(t, requestJSON(t, client, "POST", url, map[string]any{"request_id": uuid.NewString(), "expected_execution_revision": 0, "canvas_id": s.canvas, "input": boundaryDraft("制作整集分镜"), "budget_micros": 1000000, "manifest": map[string]any{"model_key": "boundary-fixture", "builtin_skills": []map[string]string{{"name": "drama-scene-shots", "digest": hash}}, "script_episode": map[string]any{"episode_id": plan.EpisodeID, "continuity": plan.Continuity}}}, nil, 202), &run)
			waitState(t, client, url+"/"+run.RootRunId, want)
			return run
		}
		first := runEpisode("failed")
		decode(t, get(ep+"/production"), &plan)
		require.Len(t, plan.Scenes[0].Deliveries, 1, "first scene survives a failed second scene")
		require.Equal(t, first.RootRunId, plan.Scenes[0].Deliveries[0].RunID.String())
		require.Empty(t, plan.Scenes[1].Deliveries)
		second := runEpisode("completed")
		runEpisode("completed")
		require.EqualValues(t, 1, s.calls[0].Load())
		require.EqualValues(t, 2, s.calls[1].Load())

		decode(t, get(ep+"/production"), &plan)
		for _, sc := range plan.Scenes {
			require.Len(t, sc.Deliveries, 1)
		}
		require.Equal(t, second.RootRunId, plan.Scenes[1].Deliveries[0].RunID.String())
		require.Equal(t, first.RootRunId, plan.Scenes[0].Deliveries[0].RunID.String())
	}
	choice := app.EpisodeAssembly{Continuity: plan.Continuity, Commands: []uuid.UUID{plan.Scenes[0].Deliveries[0].CommandID, plan.Scenes[1].Deliveries[0].CommandID}}
	var preview app.SceneTimeline
	decode(t, post(ep+"/timeline", choice), &preview)
	require.Len(t, preview.Shots, 6)
	require.Empty(t, preview.Digest)
	reversed := choice
	reversed.Commands = []uuid.UUID{choice.Commands[1], choice.Commands[0]}
	requestJSON(t, client, "POST", project+ep+"/timeline", reversed, nil, 409)
	for i, shot := range preview.Shots {
		take := app.EpisodeTakeChoice{Continuity: plan.Continuity, NodeID: shot.NodeID, CommandID: choice.Commands[i/3], AssetID: s.videos[i], Revision: 1}
		require.NotEmpty(t, shot.ShotDigest)
		take.ShotDigest = shot.ShotDigest
		if i == 2 {
			head := s.state(t)
			stale := take
			stale.ShotDigest = strings.Repeat("0", 64)
			requestJSON(t, client, "POST", project+ep+"/takes", stale, nil, 409)
			require.Equal(t, head.CommitSeq, s.state(t).CommitSeq, "a stale selection must not even create a video input")
			stale.ShotDigest = ""
			requestJSON(t, client, "POST", project+ep+"/takes", stale, nil, 422)
			stale = take
			stale.AssetID = uuid.New()
			requestJSON(t, client, "POST", project+ep+"/takes", stale, nil, 409)
			require.Equal(t, head.CommitSeq, s.state(t).CommitSeq, "invalid assets must not leave an empty video input")
		}
		post(ep+"/takes", take)
		var before, after int64
		countTakes := func(n *int64) {
			require.NoError(t, s.admin.Raw("SELECT revision FROM canvas.document WHERE id=?", s.canvas).Scan(n).Error)
		}
		countTakes(&before)
		post(ep+"/takes", take)
		countTakes(&after)
		require.Equal(t, before, after, "reopening the same reviewed video must not alter the canvas")
		var draft string
		require.NoError(t, s.admin.Raw("SELECT config::text FROM canvas.node WHERE document_id=? AND node_type='video' AND title LIKE ? LIMIT 1", s.canvas, "%"+shot.Title+"%").Row().Scan(&draft))
		require.Contains(t, draft, "雨中车站")
		require.Contains(t, draft, "靛蓝风衣")
		require.Contains(t, draft, "铜扣红箱")
		for _, id := range s.images {
			require.Contains(t, draft, id.String())
		}
	}
	decode(t, post(ep+"/timeline", choice), &preview)
	require.NotEmpty(t, preview.Digest)
	choice.Digest = preview.Digest
	decode(t, post(ep+"/timeline", choice), &preview)
	require.NotNil(t, preview.TimelineNodeID)
	require.Positive(t, preview.ExportRevision)
	for i, shot := range preview.Shots {
		require.Equal(t, s.videos[i], *shot.AssetID)
	}
	original := *preview.TimelineNodeID
	if !basic {
		var captions []struct {
			Text       string
			StartMS    int64
			DurationMS int64
		}
		require.NoError(t, s.admin.Raw(`SELECT clip->>'text' AS text,
            (clip->>'start_ms')::bigint AS start_ms, (clip->>'duration_ms')::bigint AS duration_ms
            FROM canvas.node, jsonb_array_elements(config->'timeline'->'clips') AS clip
            WHERE id=? AND clip->>'kind'='subtitle'`, original).Scan(&captions).Error)
		require.Len(t, captions, 1)
		require.Equal(t, "阿禾：还来得及。", captions[0].Text)
		require.Equal(t, preview.Shots[0].DurationMS, captions[0].StartMS)
		require.Equal(t, preview.Shots[1].DurationMS, captions[0].DurationMS)
	}
	decode(t, post(ep+"/timeline", choice), &preview)
	require.Equal(t, original, *preview.TimelineNodeID)
	if !basic {
		preview = checkEpisodeShotEdit(t, s, ep, choice, preview)
	}
	episodeDownloads(t, s, preview, basic)
	require.NoError(t, s.admin.Exec("UPDATE media.media_asset SET revision=revision+1 WHERE id=?", s.images[0]).Error)
	decode(t, get(ep+"/production"), &plan)
	require.True(t, plan.NeedsReview)
	requestJSON(t, client, "POST", project+ep+"/timeline", choice, nil, 409)
}
func episodeDocument(text string) map[string]any {
	var paragraphs []map[string]any
	for _, line := range strings.Split(text, "\n") {
		paragraphs = append(paragraphs, map[string]any{"type": "paragraph", "content": []map[string]string{{"type": "text", "text": line}}})
	}
	return map[string]any{"type": "doc", "content": paragraphs}
}

// A new character look must not silently change or block an existing episode
// when the editor supplies a reference image for a different asset.
func TestEpisodeRetainsUnchangedReferences(t *testing.T) {
	s := chapterStudio{episodeStudio: openEpisodeStudio(t, false)}
	s.setupChapters(t)
	project := s.public.URL + "/api/projects/" + s.project.String()
	put := func(path string, in any, status int) []byte {
		t.Helper()
		return requestJSON(t, s.public.Client(), "PUT", project+path, in, map[string]string{"Idempotency-Key": uuid.NewString()}, status)
	}
	confirm := func(kind, name, description string) bible.Receipt {
		t.Helper()
		var made bible.Receipt
		s.request(t, "/bible/"+kind, map[string]any{"expected_revision": 0, kind: map[string]string{"name": name, "description": description}}, &made, 200)
		s.request(t, "/bible/"+kind+"/"+made.EntryID.String()+"/confirm", map[string]any{"expected_revision": made.Revision}, &made, 200)
		return made
	}
	character := confirm("character", "阿禾", "靛蓝风衣")
	location := confirm("location", "站台", "雨中车站")
	role := app.EpisodeReference{Kind: "character", EntryID: character.EntryID, VersionID: character.VersionID, ImageID: &s.images[0], ImageRevision: 1}
	place := app.EpisodeReference{Kind: "location", EntryID: location.EntryID, VersionID: location.VersionID}
	path := "/agent/episodes/" + s.episodes[0].ID.String() + "/production"
	var original app.EpisodeProduction
	decode(t, put(path, app.EpisodeSettings{References: []app.EpisodeReference{role, place}}, 200), &original)
	require.Len(t, original.Definitions, 2)
	var frozen app.EpisodeDefinition
	for _, d := range original.Definitions {
		if d.EntryID == character.EntryID {
			frozen = d
		}
	}
	require.NotEmpty(t, frozen.ImageSHA256)

	var changed bible.Receipt
	asset := "/bible/character/" + character.EntryID.String()
	decode(t, put(asset, map[string]any{"expected_revision": character.Revision, "character": map[string]string{"name": "阿禾", "description": "银色长裙"}}, 200), &changed)
	s.request(t, asset+"/confirm", map[string]any{"expected_revision": changed.Revision}, &changed, 200)
	require.NotEqual(t, role.VersionID, changed.VersionID)
	put("/agent/episodes/"+s.episodes[1].ID.String()+"/production", app.EpisodeSettings{References: []app.EpisodeReference{role}}, 409)
	replaced := role
	replaced.ImageID = &s.images[1]
	put(path, app.EpisodeSettings{ExpectedRevision: original.Revision, References: []app.EpisodeReference{replaced, place}}, 409)

	place.ImageID, place.ImageRevision = &s.images[1], 1
	settings := app.EpisodeSettings{ExpectedRevision: original.Revision, References: []app.EpisodeReference{place, role}}
	var updated, repeated app.EpisodeProduction
	decode(t, put(path, settings, 200), &updated)
	require.Equal(t, original.Revision+1, updated.Revision)
	require.NotEqual(t, original.Continuity, updated.Continuity)
	require.Contains(t, updated.Definitions, frozen)
	decode(t, put(path, settings, 200), &repeated)
	require.Equal(t, updated, repeated)

	var removed app.EpisodeProduction
	decode(t, put(path, app.EpisodeSettings{ExpectedRevision: updated.Revision, References: []app.EpisodeReference{place}}, 200), &removed)
	settings.ExpectedRevision = removed.Revision
	put(path, settings, 409)
	settings.References[1].VersionID = changed.VersionID
	put(path, settings, 200)
}
