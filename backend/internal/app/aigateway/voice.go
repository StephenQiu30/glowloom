package aigateway

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	subject "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/application"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	platform "github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
)

// VoiceJobs uses the original space for both billing and published audio.
// Optional authority factories are intended for explicit isolated integration fixtures.
type VoiceJobs struct {
	Runtime   *Runtime
	Authorize pg.Authority
	Access    func(*gorm.DB) subject.VoiceAccess
}

// NewVoiceJobs composes the Subject speech consumer.
func NewVoiceJobs(r *Runtime) *VoiceJobs { return &VoiceJobs{Runtime: r} }
func (v *VoiceJobs) auth() pg.Authority {
	if v.Authorize != nil {
		return v.Authorize
	}
	return Authority
}
func (v *VoiceJobs) access(tx *gorm.DB) subject.VoiceAccess {
	if v.Access != nil {
		return v.Access(tx)
	}
	return subjectwire.NewVoiceAccess(tx)
}
func (v *VoiceJobs) request(ctx context.Context, tx *gorm.DB, a identity.Principal, write bool) (subject.VoiceOwner, error) {
	if err := v.auth()(ctx, tx, a, a.ScopeID, uuid.Nil, false); err != nil {
		return subject.VoiceOwner{}, err
	}
	owner, err := v.access(tx).Request(ctx, a, write)
	if err != nil {
		return owner, err
	}
	if owner.ScopeID != a.ScopeID || owner.PhysicalScopeID != a.OrgID || owner.PersonalOrgID == uuid.Nil || owner.PersonalScopeID == uuid.Nil {
		return owner, subject.ErrVoiceJobNotFound
	}
	return owner, nil
}

type voiceIntentRow = pg.VoiceIntent

func voiceModelOption(m domain.Model) (subject.VoiceModelOption, bool) {
	out := subject.VoiceModelOption{ReleaseID: m.ID, ModelVersionID: m.ID, ModelKey: m.Name, DisplayName: m.Name, Voices: []subject.VoiceOption{}}
	if m.Validate() != nil || m.Protocol != "media" || m.Capability != "audio.generate" || !slices.Contains(m.Modes, "text2audio") || m.OutputPolicy != "provider_success_v1" {
		return out, false
	}
	p, ok := m.Parameters["speaker"]
	if !ok || p.Type != "string" {
		return out, false
	}
	choices := p.Enum
	if len(choices) == 0 {
		choices = []json.RawMessage{p.Default}
	}
	for _, raw := range choices {
		var key string
		if json.Unmarshal(raw, &key) != nil || !subject.ValidVoiceKey(key) {
			return out, false
		}
		out.Voices = append(out.Voices, subject.VoiceOption{Key: key, Name: key})
	}
	if len(p.Default) > 0 {
		if json.Unmarshal(p.Default, &out.DefaultVoiceKey) != nil || !slices.ContainsFunc(out.Voices, func(v subject.VoiceOption) bool { return v.Key == out.DefaultVoiceKey }) {
			return out, false
		}
	}
	return out, true
}

// Options exposes the configured voices, or the single published default speaker.
func (v *VoiceJobs) Options(ctx context.Context, a identity.Principal) (subject.VoiceOptions, error) {
	var out subject.VoiceOptions
	err := v.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		out, err = v.optionsInTransaction(ctx, tx, a)
		return err
	})
	return out, err
}

// CapabilityInTransaction exposes speech availability in the subject list snapshot.
func (v *VoiceJobs) CapabilityInTransaction(ctx context.Context, tx *gorm.DB, a identity.Principal) (subject.Capability, error) {
	options, err := v.optionsInTransaction(ctx, tx, a)
	return subject.Capability{Available: options.Available, Reason: options.Reason}, err
}

func (v *VoiceJobs) optionsInTransaction(ctx context.Context, tx *gorm.DB, a identity.Principal) (subject.VoiceOptions, error) {
	out := subject.VoiceOptions{CurrentActorID: a.ID, CurrentScopeID: a.ScopeID, Models: []subject.VoiceModelOption{}, Reason: "speech_release_unavailable"}
	tx = tx.WithContext(ctx)
	if _, err := v.request(ctx, tx, a, false); err != nil {
		return out, err
	}
	ready, err := pgmedia.NewStorageRoutes(tx).ReadyForWork(ctx)
	if err != nil {
		return out, err
	}
	if !ready || v.Runtime.Objects == nil || v.Runtime.Provider == nil {
		out.Reason = "voice_storage_unavailable"
		return out, nil
	}
	var rows []struct{ Document []byte }
	if err := tx.Table("ai.available_model").
		Select("document").
		Where("capability = ?", "audio.generate").
		Order("name, id").
		Scan(&rows).Error; err != nil {
		return out, err
	}
	for _, row := range rows {
		var m domain.Model
		if json.Unmarshal(row.Document, &m) != nil {
			return out, domain.ErrInvalid
		}
		if option, ok := voiceModelOption(m); ok {
			out.Models = append(out.Models, option)
		}
	}
	out.Available = len(out.Models) > 0
	if out.Available {
		out.Reason = ""
	}
	return out, nil
}

// Create binds the exact permanent key and draft to one queue/hold/route transaction.
func (v *VoiceJobs) Create(ctx context.Context, a identity.Principal, key uuid.UUID, in subject.CreateVoiceJobInput) (subject.VoiceJob, error) {
	var out subject.VoiceJob
	if key == uuid.Nil {
		return out, subject.ErrInvalidVoiceJob
	}
	if err := in.Validate(); err != nil {
		return out, err
	}
	hash := domain.Digest(canonical(in))
	err := v.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		owner, err := v.request(ctx, tx, a, true)
		if err != nil {
			return err
		}
		if err := acquireVoiceIntentAdvisoryLock(tx, a.ScopeID, a.ID, key); err != nil {
			return err
		}
		var prior voiceIntentRow
		q := tx.Table("ai.voice_intent").
			Where("scope_id = ? AND actor_id = ? AND command_key = ?", a.ScopeID, a.ID, key).
			Scan(&prior)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 1 {
			if prior.InputHash != hash {
				return subject.ErrVoiceJobKeyConflict
			}
			out, err = v.readJob(ctx, tx, prior)
			return err
		}
		if v.Runtime.Provider == nil || v.Runtime.Objects == nil {
			return subject.ErrVoiceUnavailable
		}
		var model domain.Model
		var row struct{ Document []byte }
		q = tx.Table("ai.model_current").
			Select("document").
			Where("id = ? AND enabled", in.ReleaseID).
			Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || json.Unmarshal(row.Document, &model) != nil {
			return subject.ErrVoiceUnavailable
		}
		option, ok := voiceModelOption(model)
		if !ok {
			return subject.ErrVoiceUnavailable
		}
		voiceOK := false
		for _, voice := range option.Voices {
			voiceOK = voiceOK || voice.Key == in.VoiceKey
		}
		if !voiceOK {
			return subject.ErrInvalidVoiceJob
		}
		params := map[string]any{"speaker": in.VoiceKey}
		if in.SpeechRate != nil {
			params["speech_rate"] = *in.SpeechRate
		}
		raw := canonical(domain.MediaInput{Model: model.Name, Capability: "audio.generate", Mode: "text2audio", Prompt: in.Text, Params: params, OutputCount: 1})
		project := uuid.Nil
		if owner.ScopeID != owner.PersonalScopeID {
			project, err = subjectwire.TeamMediaProject(ctx, tx, media.Actor{ID: a.ID, OrgID: a.OrgID, ScopeID: a.ScopeID, SessionID: a.SessionID, CredentialEpoch: a.CredentialEpoch, PlatformEpoch: a.PlatformEpoch})
			if err != nil {
				return err
			}
		}
		call, err := application.Prepare(model, a.ID, a.ScopeID, project, uuid.Nil, "subject-voice/"+a.ID.String()+"/"+key.String(), "subject.voice", raw)
		if err != nil {
			return err
		}
		store := pg.New(tx, a, v.auth()).WithPlanner(v.Runtime.Provider)
		quote, err := store.Quote(ctx, call)
		if err != nil {
			return err
		}
		call = quote.Call
		if project != uuid.Nil {
			if err := v.Runtime.PinMediaOutput(ctx, tx, call); err != nil {
				return err
			}
		} else {
			intent, err := pgmedia.NewStorageRoutes(tx).PinStorageWork(ctx, media.StorageWorkOwner{Kind: media.StorageWorkKindSubjectVoice, OwnerID: a.ScopeID, WorkID: call.ID})
			if err != nil {
				return err
			}
			checkKey := "personal/" + owner.PersonalOrgID.String() + "/" + a.ID.String() + "/audio/" + time.Now().UTC().Format("2006/01") + "/" + outputAssetID(call.ID, 1).String() + ".mp3"
			if intent.State != media.StorageWorkOpen {
				return subject.ErrVoiceUnavailable
			}
			if err := v.Runtime.Objects.CheckWrite(ctx, platform.Ref{ProfileID: intent.ProfileID, Bucket: intent.Bucket, Key: checkKey}); err != nil {
				return err
			}
		}
		if err := tx.Table("ai.voice_intent").Create(&voiceIntentInsertRow{
			RequestID:     call.ID,
			ScopeID:       a.ScopeID,
			ActorID:       a.ID,
			CommandKey:    key,
			DraftIntentID: in.DraftIntentID,
			InputHash:     hash,
			Input:         platformdb.JSONB(canonical(in)),
			Owner:         platformdb.JSONB(canonical(owner)),
		}).Error; err != nil {
			return err
		}
		call.Deadline = time.Now().Add(15 * time.Minute)
		if _, err := store.Queue(ctx, call); err != nil {
			return err
		}
		prior = voiceIntentRow{RequestID: call.ID, ScopeID: a.ScopeID, ActorID: a.ID, CommandKey: key, DraftIntentID: in.DraftIntentID, InputHash: hash, Input: canonical(in), Owner: canonical(owner)}
		var created struct{ CreatedAt time.Time }
		if err := tx.Table("ai.voice_intent").Select("created_at").Where("request_id = ?", call.ID).Take(&created).Error; err != nil {
			return err
		}
		prior.CreatedAt = created.CreatedAt
		out, err = v.readJob(ctx, tx, prior)
		return err
	})
	return out, err
}
func (v *VoiceJobs) readJob(_ context.Context, tx *gorm.DB, row voiceIntentRow) (subject.VoiceJob, error) {
	var in subject.CreateVoiceJobInput
	if json.Unmarshal(row.Input, &in) != nil || row.InputHash != domain.Digest(canonical(in)) {
		return subject.VoiceJob{}, domain.ErrConflict
	}
	out := subject.VoiceJob{ID: row.RequestID, CurrentActorID: row.ActorID, CurrentScopeID: row.ScopeID, DraftIntentID: row.DraftIntentID, Revision: 1, Status: "queued", Name: in.Name, Text: in.Text, ReleaseID: in.ReleaseID, ModelVersionID: in.ReleaseID, VoiceKey: in.VoiceKey, CreatedAt: row.CreatedAt, UpdatedAt: row.CreatedAt}
	var record struct {
		State, AttemptState string
		UpdatedAt           time.Time
	}
	q := tx.Table("ai.request AS r").
		Select("r.state, r.updated_at, (SELECT state FROM ai.attempt a WHERE a.request_id = r.id ORDER BY number DESC LIMIT 1) AS attempt_state").
		Where("r.id = ?", row.RequestID).
		Scan(&record)
	if q.Error != nil {
		return out, q.Error
	}
	if q.RowsAffected != 1 {
		return out, domain.ErrInvalid
	}
	out.UpdatedAt = record.UpdatedAt
	switch record.State {
	case "sending":
		if record.AttemptState != "ready" {
			out.Status = "dispatching"
		}
	case "received", "settled":
		out.Status = "ingesting"
	case "pending":
		out.Status = "dispatching"
	case "unknown":
		out.Status = "unknown"
	case "released":
		out.Status = "failed"
		out.ErrorCode = "not_sent"
	}
	var output struct {
		Summary []byte
		State   string
	}
	q = tx.Table("ai.output").
		Select("summary, state").
		Where("request_id = ?", row.RequestID).
		Scan(&output)
	if q.Error != nil {
		return out, q.Error
	}
	if output.State == "ready" {
		var summary OutputSummary
		if json.Unmarshal(output.Summary, &summary) != nil || summary.RequestID != row.RequestID || summary.Voice == nil || summary.Voice.AssetID != summary.AssetID {
			return out, domain.ErrConflict
		}
		out.Status = "succeeded"
		out.Result = summary.Voice
		out.Revision = 2
	}
	return out, nil
}

// Get reads one private actor-and-scope voice intent and its actual Media result.
func (v *VoiceJobs) Get(ctx context.Context, a identity.Principal, id uuid.UUID) (subject.VoiceJob, error) {
	var out subject.VoiceJob
	err := v.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := v.request(ctx, tx, a, false); err != nil {
			return err
		}
		var row voiceIntentRow
		q := tx.Table("ai.voice_intent").
			Where("request_id = ? AND scope_id = ? AND actor_id = ?", id, a.ScopeID, a.ID).
			Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 {
			return subject.ErrVoiceJobNotFound
		}
		var err error
		out, err = v.readJob(ctx, tx, row)
		return err
	})
	return out, err
}

// Recover resolves the exact permanent command key without admitting a new job.
func (v *VoiceJobs) Recover(ctx context.Context, a identity.Principal, key uuid.UUID) (subject.VoiceRecovery, error) {
	out := subject.VoiceRecovery{State: "unrecorded"}
	if key == uuid.Nil {
		return out, subject.ErrInvalidVoiceJob
	}
	err := v.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := v.request(ctx, tx, a, false); err != nil {
			return err
		}
		var row voiceIntentRow
		q := tx.Table("ai.voice_intent").
			Where("scope_id = ? AND actor_id = ? AND command_key = ?", a.ScopeID, a.ID, key).
			Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return nil
		}
		job, err := v.readJob(ctx, tx, row)
		if err != nil {
			return err
		}
		out.State = "recorded"
		out.Job = &job
		return nil
	})
	return out, err
}

var _ subject.VoiceJobs = (*VoiceJobs)(nil)

type voiceIntentInsertRow struct {
	RequestID     uuid.UUID        `gorm:"column:request_id"`
	ScopeID       uuid.UUID        `gorm:"column:scope_id"`
	ActorID       uuid.UUID        `gorm:"column:actor_id"`
	CommandKey    uuid.UUID        `gorm:"column:command_key"`
	DraftIntentID uuid.UUID        `gorm:"column:draft_intent_id"`
	InputHash     string           `gorm:"column:input_hash"`
	Input         platformdb.JSONB `gorm:"column:input"`
	Owner         platformdb.JSONB `gorm:"column:owner"`
}

// acquireVoiceIntentAdvisoryLock serializes concurrent voice job submissions
// for the same actor/command key using PostgreSQL's transaction-scoped advisory
// lock, which GORM query builders cannot express natively.
func acquireVoiceIntentAdvisoryLock(tx *gorm.DB, scopeID, actorID, key uuid.UUID) error {
	return tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", scopeID.String()+"/"+actorID.String()+"/voice/"+key.String()).Error
}
