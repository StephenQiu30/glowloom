package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

var (
	// ErrInvalidVoiceJob rejects malformed sample-generation intent.
	ErrInvalidVoiceJob = errors.New("invalid subject voice job")
	// ErrVoiceUnavailable rejects unconfigured or disabled speech execution.
	ErrVoiceUnavailable = errors.New("subject voice generation unavailable")
	// ErrVoiceCapacity defers an admitted job until its original provider has room.
	ErrVoiceCapacity = fmt.Errorf("%w: provider capacity reached", ErrVoiceUnavailable)
	// ErrVoiceJobNotFound hides jobs outside their exact actor and target scope.
	ErrVoiceJobNotFound = errors.New("subject voice job not found")
	// ErrVoiceJobKeyConflict preserves one exact permanent generation intent.
	ErrVoiceJobKeyConflict = errors.New("subject voice job key conflict")
)

// VoiceOption is an explicit configured speaker, never a generated preview.
type VoiceOption struct {
	Key  string `json:"key"`
	Name string `json:"name"`
}

// VoiceModelOption describes a real enabled immutable speech release.
type VoiceModelOption struct {
	ReleaseID       uuid.UUID     `json:"release_id"`
	ModelVersionID  uuid.UUID     `json:"model_version_id"`
	ModelKey        string        `json:"model_key"`
	DisplayName     string        `json:"display_name"`
	Voices          []VoiceOption `json:"voices"`
	DefaultVoiceKey string        `json:"default_voice_key,omitempty"`
}

// VoiceOptions binds configuration availability to the current actor and scope.
type VoiceOptions struct {
	CurrentActorID uuid.UUID          `json:"current_actor_id"`
	CurrentScopeID uuid.UUID          `json:"current_scope_id"`
	Available      bool               `json:"available"`
	Reason         string             `json:"reason,omitempty"`
	Models         []VoiceModelOption `json:"models"`
}

// CreateVoiceJobInput is explicit TTS intent; it cannot carry keys or asset facts.
type CreateVoiceJobInput struct {
	DraftIntentID uuid.UUID `json:"draft_intent_id"`
	ReleaseID     uuid.UUID `json:"release_id"`
	VoiceKey      string    `json:"voice_key"`
	Name          string    `json:"name"`
	Text          string    `json:"text"`
	SpeechRate    *int      `json:"speech_rate,omitempty"`
}

// Validate checks the sample-generation intent before admission.
func (in CreateVoiceJobInput) Validate() error {
	const maxNameUnits, maxTextScalars = 20, 500
	const minSpeechRate, maxSpeechRate = -50, 100
	validName := in.Name != "" && strings.TrimSpace(in.Name) == in.Name && utf8.ValidString(in.Name) &&
		domain.UTF16Length(in.Name) <= maxNameUnits && !strings.ContainsRune(in.Name, 0)
	validText := strings.TrimSpace(in.Text) != "" && utf8.ValidString(in.Text) &&
		utf8.RuneCountInString(in.Text) <= maxTextScalars && !strings.ContainsRune(in.Text, 0)
	validRate := in.SpeechRate == nil || *in.SpeechRate >= minSpeechRate && *in.SpeechRate <= maxSpeechRate
	if in.DraftIntentID == uuid.Nil || in.ReleaseID == uuid.Nil || !validName || !validText || !ValidVoiceKey(in.VoiceKey) || !validRate {
		return ErrInvalidVoiceJob
	}
	return nil
}

// ValidVoiceKey checks the speaker identifier shared by job admission and advertised options.
func ValidVoiceKey(key string) bool {
	const maxBytes = 128
	return key != "" && len(key) <= maxBytes && !strings.ContainsAny(key, "\x00\r\n")
}

// VoiceJobResult is a formal ready personal asset for the existing Subject save.
// No binding is invented: adopting it creates the formal immutable binding.
type VoiceJobResult struct {
	ProjectID     *uuid.UUID `json:"project_id,omitempty"`
	AssetID       uuid.UUID  `json:"asset_id"`
	AssetRevision int64      `json:"asset_revision"`
	Kind          string     `json:"kind"`
	MIMEType      string     `json:"mime_type"`
	FileName      string     `json:"file_name"`
	LibraryItemID uuid.UUID  `json:"library_item_id"`
	LibrarySource string     `json:"library_source"`
}

// VoiceJob retains exact draft identity across polling and permanent-key replay.
// Unknown is an uncertain paid execution; it never requests an automatic retry.
type VoiceJob struct {
	ID             uuid.UUID       `json:"id"`
	CurrentActorID uuid.UUID       `json:"current_actor_id"`
	CurrentScopeID uuid.UUID       `json:"current_scope_id"`
	DraftIntentID  uuid.UUID       `json:"draft_intent_id"`
	Revision       int64           `json:"revision"`
	Status         string          `json:"status"` // queued/dispatching/ingesting/succeeded/failed/unknown
	Name           string          `json:"name"`
	Text           string          `json:"text"`
	ReleaseID      uuid.UUID       `json:"release_id"`
	ModelVersionID uuid.UUID       `json:"model_version_id"`
	VoiceKey       string          `json:"voice_key"`
	CreatedAt      time.Time       `json:"created_at"`
	UpdatedAt      time.Time       `json:"updated_at"`
	ErrorCode      string          `json:"error_code,omitempty"`
	Result         *VoiceJobResult `json:"result,omitempty"`
}

// VoiceRecovery looks up only the caller's explicit permanent command key.
// Unrecorded does not prove that an in-flight HTTP request has ceased.
type VoiceRecovery struct {
	State string    `json:"state"`
	Job   *VoiceJob `json:"job,omitempty"`
}

// VoiceJobs owns current authority, immutable admission and exact recovery.
type VoiceJobs interface {
	Options(context.Context, identity.Principal) (VoiceOptions, error)
	Create(context.Context, identity.Principal, uuid.UUID, CreateVoiceJobInput) (VoiceJob, error)
	Get(context.Context, identity.Principal, uuid.UUID) (VoiceJob, error)
	Recover(context.Context, identity.Principal, uuid.UUID) (VoiceRecovery, error)
}
