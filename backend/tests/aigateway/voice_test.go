package aigateway_test

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	subject "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/application"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

type fixtureVoiceAccess struct{ owner subject.VoiceOwner }

func (f fixtureVoiceAccess) Request(context.Context, identity.Principal, bool) (subject.VoiceOwner, error) {
	return f.owner, nil
}
func (f fixtureVoiceAccess) Worker(context.Context, subject.VoiceWork) (subject.VoiceOwner, error) {
	return f.owner, nil
}
func actualMP3(t *testing.T) []byte {
	t.Helper()
	p := filepath.Join(t.TempDir(), "sample.mp3")
	out, err := exec.CommandContext(t.Context(), "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.2", "-c:a", "libmp3lame", p).CombinedOutput()
	require.NoError(t, err, string(out))
	b, err := os.ReadFile(p)
	require.NoError(t, err)
	return b
}
func TestGatewayVoiceQueuePrivateRecoveryActualPersonalMedia(t *testing.T) {
	db, store, _, a := fixture(t)
	require.NoError(t, db.Exec(`UPDATE identity."user" SET email_key=?,email_verified_at=clock_timestamp() WHERE id=?`, a.ID.String()+"@example.invalid", a.ID).Error)
	m := mediaModel(t, store, "audio.generate", "provider_success_v1")
	registry := fixtureMediaStorage(t, db)
	body := actualMP3(t)
	var sends atomic.Int64
	r := &aigateway.Runtime{DB: db, Objects: registry, Provider: providerFunc(func(_ context.Context, d application.Dispatch, _ func(json.RawMessage) error) (domain.Receipt, error) {
		sends.Add(1)
		require.Equal(t, "subject.voice", d.Call.Origin)
		require.Equal(t, uuid.Nil, d.Call.Project)
		var in domain.MediaInput
		require.NoError(t, json.Unmarshal(d.Call.Raw, &in))
		require.Equal(t, "fixture-speaker", in.Params["speaker"])
		require.Equal(t, "hello audio", in.Prompt)
		result := operation.GenerationResult{Outcome: operation.ProviderOutcomeCompleted, State: operation.ProviderTaskSucceeded, ProviderLogID: "original-voice-log", Audio: []operation.GeneratedAudio{{Bytes: body, MediaType: "audio/mpeg"}}, Usage: json.RawMessage(`{"native_character_count":11}`)}
		raw, err := json.Marshal(result)
		require.NoError(t, err)
		cost, err := d.Route.Purchase.Cost(domain.Usage{})
		require.NoError(t, err)
		return domain.Receipt{Body: raw, UpstreamID: "original-voice-log", PurchaseMicros: cost}, nil
	})}
	voice := aigateway.NewVoiceJobs(r)
	voice.Authorize = fixtureAuthority
	voice.Access = func(*gorm.DB) subject.VoiceAccess {
		return fixtureVoiceAccess{owner: subject.VoiceOwner{ScopeID: a.ScopeID, PhysicalScopeID: a.OrgID, PersonalScopeID: a.ScopeID, PersonalOrgID: a.OrgID}}
	}
	actor := identityfixture.Session(t, db, a)
	productionVoice := aigateway.NewVoiceJobs(r)
	options, err := productionVoice.Options(t.Context(), actor)
	require.NoError(t, err)
	require.True(t, options.Available)
	found := false
	for _, option := range options.Models {
		if option.ReleaseID == m.ID {
			found = true
			require.Equal(t, "fixture-speaker", option.DefaultVoiceKey)
			require.Equal(t, []subject.VoiceOption{{Key: "fixture-speaker", Name: "fixture-speaker"}}, option.Voices)
		}
	}
	require.True(t, found)
	subjects := subjectwire.NewStore(db, subjectwire.Objects{}, productionVoice.CapabilityInTransaction)
	listInput := subject.ListInput{TimeField: "updated", Order: "updated_desc", Page: 1, PageSize: 20}
	page, err := subjects.List(t.Context(), actor, listInput)
	require.NoError(t, err)
	require.Equal(t, subject.Capability{Available: options.Available, Reason: options.Reason}, page.Capabilities.IntelligentVoice)
	t.Run("unconfigured voice is unavailable in both reads", func(t *testing.T) {
		disabledRuntime := *r
		disabledRuntime.Provider = nil
		disabledVoice := aigateway.NewVoiceJobs(&disabledRuntime)
		options, err := disabledVoice.Options(t.Context(), actor)
		require.NoError(t, err)
		require.False(t, options.Available)
		require.NotEmpty(t, options.Reason)
		page, err := subjectwire.NewStore(db, subjectwire.Objects{}, disabledVoice.CapabilityInTransaction).List(t.Context(), actor, listInput)
		require.NoError(t, err)
		require.Equal(t, subject.Capability{Available: options.Available, Reason: options.Reason}, page.Capabilities.IntelligentVoice)
	})
	t.Run("voice query failure leaves the subject list readable", func(t *testing.T) {
		query := subjectwire.NewStore(db, subjectwire.Objects{}, func(ctx context.Context, tx *gorm.DB, _ identity.Principal) (subject.Capability, error) {
			return subject.Capability{}, tx.WithContext(ctx).Exec("SELECT 1 / 0").Error
		})
		page, err := query.List(t.Context(), actor, listInput)
		require.NoError(t, err)
		require.Equal(t, subject.Capability{Reason: "intelligent_voice_unavailable"}, page.Capabilities.IntelligentVoice)
	})
	key := uuid.New()
	in := subject.CreateVoiceJobInput{DraftIntentID: uuid.New(), ReleaseID: m.ID, VoiceKey: "fixture-speaker", Name: "示例配音", Text: "hello audio"}
	other := in
	other.VoiceKey = "not-in-model-contract"
	_, err = voice.Create(t.Context(), a, key, other)
	require.ErrorIs(t, err, subject.ErrInvalidVoiceJob)
	job, err := voice.Create(t.Context(), a, key, in)
	require.NoError(t, err)
	require.Equal(t, "queued", job.Status)
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			again, err := voice.Create(t.Context(), a, key, in)
			require.NoError(t, err)
			require.Equal(t, job.ID, again.ID)
		})
	}
	wg.Wait()
	var count int64
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.hold WHERE request_id=?", job.ID).Scan(&count).Error)
	require.EqualValues(t, 1, count)
	require.Zero(t, sends.Load())
	bad := in
	bad.Name = "不同配音"
	_, err = voice.Create(t.Context(), a, key, bad)
	require.ErrorIs(t, err, subject.ErrVoiceJobKeyConflict)
	recovered, err := voice.Recover(t.Context(), a, key)
	require.NoError(t, err)
	require.Equal(t, "recorded", recovered.State)
	require.Equal(t, job.ID, recovered.Job.ID)
	_, err = voice.Get(t.Context(), identity.Principal{ID: uuid.New(), ScopeID: a.ScopeID, OrgID: a.OrgID}, job.ID)
	require.Error(t, err)
	missing, err := voice.Recover(t.Context(), a, uuid.New())
	require.NoError(t, err)
	require.Equal(t, "unrecorded", missing.State)
	creation := aigateway.Creation{Runtime: r, Authorize: fixtureAuthority}
	for range 2 {
		next, err := creation.Execute(t.Context(), taskruntime.Job{BusinessID: job.ID.String()})
		require.NoError(t, err)
		require.True(t, next.IsZero())
	}
	require.EqualValues(t, 1, sends.Load())
	objects := &durableBytes{t: t, db: db, routes: pgmedia.NewStorageRoutes(db), files: map[string][]byte{}, failOnce: true}
	r.VoiceMedia = media.NewPersonalGeneratedAudioService(mediaflow.FFProber{}, mediaflow.FFUploadRenderer{}, objects, time.Now)
	require.ErrorIs(t, r.Deliver(t.Context(), job.ID), media.ErrUnavailable)
	require.NoError(t, r.Deliver(t.Context(), job.ID))
	require.NoError(t, r.Deliver(t.Context(), job.ID))
	require.Equal(t, 3, objects.writes)
	require.EqualValues(t, 1, sends.Load())
	finished, err := voice.Get(t.Context(), a, job.ID)
	require.NoError(t, err)
	require.Equal(t, "succeeded", finished.Status)
	require.NotNil(t, finished.Result)
	require.Equal(t, "subject", finished.Result.LibrarySource)
	require.Equal(t, finished.Result.AssetID, finished.Result.LibraryItemID)
	var asset struct {
		PersonalOrgID, PersonalActorID    uuid.UUID
		SourceOperationID                 *uuid.UUID
		Status, Kind, MimeType, ObjectKey string
		ModerationDetail                  []byte
	}
	require.NoError(t, db.Raw("SELECT * FROM media.media_asset WHERE id=?", finished.Result.AssetID).Scan(&asset).Error)
	require.Equal(t, a.ID, asset.PersonalActorID)
	require.Equal(t, a.OrgID, asset.PersonalOrgID)
	require.Equal(t, "ready", asset.Status)
	require.Equal(t, "audio/mpeg", asset.MimeType)
	require.Nil(t, asset.SourceOperationID)
	require.Equal(t, body, objects.files[asset.ObjectKey])
	require.Contains(t, string(asset.ModerationDetail), "ai_gateway_provider_receipt")
	require.NotContains(t, string(asset.ModerationDetail), "20000000")
	require.NotContains(t, string(asset.ModerationDetail), "local_workspace_owner_review")
	bills, err := store.Bills(t.Context(), a.ScopeID)
	require.NoError(t, err)
	require.Len(t, bills, 1)
	require.EqualValues(t, 1, bills[0].Charged)
	require.NoError(t, db.Raw("SELECT count(*) FROM subject.voice_job WHERE id=?", job.ID).Scan(&count).Error)
	require.Zero(t, count)
}

func TestGatewayPersonalAudioProvenanceRejectsForgedLegacyTerminal(t *testing.T) {
	// The new provenance needs its own frozen provider policy. It cannot claim an
	// old 20000000 speech terminal or a fabricated model version for acceptance.
	b := actualMP3(t)
	file, err := media.ReadUpload(t.Context(), bytes.NewReader(b), "sample.mp3")
	require.NoError(t, err)
	defer func() { _ = file.Close() }()
	id, scope, model := uuid.New(), uuid.New(), uuid.New()
	req := media.PersonalGeneratedAudioRequest{AssetID: uuid.New(), OwnerScopeID: scope, SourceJobID: id, Personal: mediadomain.PersonalOwnership{OrgID: uuid.New(), ActorID: uuid.New()}, FileName: "智能配音.mp3", CreatedAt: time.Now(), SHA256: file.SHA256, ByteSize: file.Size, MIMEType: file.MIMEType, Intent: media.StorageWorkIntent{ID: uuid.New(), Owner: media.StorageWorkOwner{Kind: media.StorageWorkKindSubjectVoice, OwnerID: scope, WorkID: id}, ProfileID: "fixture", Bucket: "fixture-123", ConfigRevision: "1", State: media.StorageWorkOpen}, Provenance: media.PersonalGeneratedAudioProvenance{SchemaVersion: 2, ReceiptSHA256: domain.Digest([]byte("saved-receipt")), GatewayRequestID: id, OutputPolicy: "provider_success_v1", ReleaseID: model, ModelVersionID: model, ProviderRequestID: id}}
	require.NoError(t, req.Validate())
	req.Provenance.TerminalCode = 20000000
	require.ErrorIs(t, req.Validate(), media.ErrInvalidGeneratedAudio)
	req.Provenance.TerminalCode = 0
	req.Provenance.OutputPolicy = ""
	require.ErrorIs(t, req.Validate(), media.ErrInvalidGeneratedAudio)
}

func TestTeamVoiceKeepsAudioInSharedProjectAndTextPrivate(t *testing.T) {
	f := sharedFixture(t, 100)
	ctx := t.Context()
	store := pg.New(f.db, f.owner, aigateway.Authority)
	model := mediaModel(t, store, "audio.generate", "provider_success_v1")
	body := actualMP3(t)
	objects := &durableBytes{t: t, db: f.db, routes: pgmedia.NewStorageRoutes(f.db), files: map[string][]byte{}}
	var calls atomic.Int64
	r := &aigateway.Runtime{DB: f.db, Objects: fixtureMediaStorage(t, f.db), MediaArchive: media.NewGeneratedOutputArchiver(objects.routes, objects, mediaflow.FFProber{}, mediaflow.FFRenderer{}),
		Provider: providerFunc(func(_ context.Context, d application.Dispatch, _ func(json.RawMessage) error) (domain.Receipt, error) {
			calls.Add(1)
			require.Equal(t, "subject.voice", d.Call.Origin)
			require.Equal(t, f.member.ScopeID, d.Call.Scope)
			require.Equal(t, f.member.ID, d.Call.Actor)
			require.NotEqual(t, uuid.Nil, d.Call.Project)
			result := operation.GenerationResult{Outcome: operation.ProviderOutcomeCompleted, State: operation.ProviderTaskSucceeded, ProviderLogID: "team-voice-log", Audio: []operation.GeneratedAudio{{Bytes: body, MediaType: "audio/mpeg"}}, Usage: json.RawMessage(`{"native_character_count":11}`)}
			raw, err := json.Marshal(result)
			require.NoError(t, err)
			cost, err := d.Route.Purchase.Cost(domain.Usage{})
			require.NoError(t, err)
			return domain.Receipt{Body: raw, UpstreamID: "team-voice-log", PurchaseMicros: cost}, nil
		})}
	voice := aigateway.NewVoiceJobs(r)
	in := subject.CreateVoiceJobInput{DraftIntentID: uuid.New(), ReleaseID: model.ID, VoiceKey: "fixture-speaker", Name: "个人草稿", Text: "hello audio"}
	_, err := voice.Create(ctx, f.viewer, uuid.New(), in)
	require.Error(t, err)
	require.NoError(t, f.teams.ChangeCredit(ctx, f.owner, f.team, creditChange(f.member, 0, "pause")))
	_, err = voice.Create(ctx, f.member, uuid.New(), in)
	require.ErrorIs(t, err, domain.ErrMemberPaused)
	require.NoError(t, f.teams.ChangeCredit(ctx, f.owner, f.team, creditChange(f.member, 1, "resume")))
	key := uuid.New()
	job, err := voice.Create(ctx, f.member, key, in)
	require.NoError(t, err)
	creation := aigateway.Creation{Runtime: r}
	_, err = creation.Execute(ctx, taskruntime.Job{BusinessID: job.ID.String()})
	require.NoError(t, err)
	require.NoError(t, r.Deliver(ctx, job.ID))
	require.NoError(t, r.Deliver(ctx, job.ID))
	done, err := voice.Get(ctx, f.member, job.ID)
	require.NoError(t, err)
	require.Equal(t, "succeeded", done.Status)
	require.NotNil(t, done.Result)
	require.NotNil(t, done.Result.ProjectID)
	require.EqualValues(t, 1, calls.Load())
	_, err = voice.Get(ctx, f.owner, job.ID)
	require.ErrorIs(t, err, subject.ErrVoiceJobNotFound)
	var count int64
	require.NoError(t, f.db.Raw(`SELECT count(*) FROM media.media_asset a JOIN workspace.project p ON a.project_id=p.id WHERE a.id=? AND a.project_id=? AND a.personal_actor_id IS NULL AND a.personal_org_id IS NULL AND a.source_ai_request_id=? AND p.owner_scope_id=? AND p.independent_media`, done.Result.AssetID, done.Result.ProjectID, job.ID, f.member.ScopeID).Row().Scan(&count))
	require.EqualValues(t, 1, count)
	reader := media.Actor{ID: f.owner.ID, ScopeID: f.owner.ScopeID, OrgID: f.owner.OrgID, SessionID: f.owner.SessionID, CredentialEpoch: f.owner.CredentialEpoch, PlatformEpoch: f.owner.PlatformEpoch}
	lib := subjectwire.NewSourceLibrary(f.db, subjectwire.Objects{}, time.Minute)
	item, err := lib.Detail(ctx, reader, done.Result.AssetID)
	require.NoError(t, err)
	require.Equal(t, done.Result.ProjectID, item.ProjectID)
	require.Equal(t, "智能配音.mp3", item.Title)
	page, err := lib.List(ctx, reader, media.SubjectCatalogueQuery{Kind: "audio", Search: in.Text, Page: 1, PageSize: 10})
	require.NoError(t, err)
	require.Zero(t, page.Total)
	require.NoError(t, f.db.Raw("SELECT sum(spent_delta) FROM ai.money_event WHERE scope_id=? AND actor_id=? AND request_id=?", f.member.ScopeID, f.member.ID, job.ID).Row().Scan(&count))
	require.EqualValues(t, 1, count)
}
