package application

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

var (
	// ErrInvalidUpload rejects a malformed upload or missing review declaration.
	ErrInvalidUpload = errors.New("invalid media upload")
	// ErrUnsupportedUpload rejects unsupported or incorrectly labelled bytes.
	ErrUnsupportedUpload = errors.New("unsupported media upload")
	// ErrUploadTooLarge rejects a file or multipart envelope exceeding its cap.
	ErrUploadTooLarge = errors.New("media upload too large")
	// ErrUploadConflict rejects a changed body under an existing idempotency key.
	ErrUploadConflict = errors.New("media upload idempotency conflict")
)

// UploadResult contains only referenceable metadata and an optional reuse notice.
type UploadResult struct {
	Asset       AssetSummary `json:"asset"`
	DuplicateOf *uuid.UUID   `json:"duplicate_of"`
}

// UploadRequest is the immutable, server-hashed local upload command.
type UploadRequest struct {
	Target    *UploadTarget `json:"-"`
	VideoLink bool          `json:"-"`
	ProjectID uuid.UUID
	Key       uuid.UUID
	SHA256    string
	FileName  string
	ByteSize  int64
	RequestID uuid.UUID
	Personal  *domain.PersonalOwnership `json:"personal,omitempty"`
}

// SourceKind is assigned by the owning use case, never by an HTTP upload field.
func (r UploadRequest) SourceKind() string {
	if r.VideoLink {
		return "video_link"
	}
	return "local"
}

// UploadRepository authorizes before reading and atomically commits reviewed media.
type UploadRepository interface {
	AuthorizeUpload(context.Context, Actor, uuid.UUID) (string, error)
	FindUpload(context.Context, Actor, UploadRequest) (UploadResult, bool, error)
	CommitUpload(context.Context, Actor, UploadRequest, domain.MediaAsset, []domain.Rendition) (UploadResult, error)
	// UploadAssetExists waits for any commit holding this project's upload lock
	// to finish before establishing whether the owned asset was persisted.
	UploadAssetExists(context.Context, uuid.UUID, uuid.UUID) (bool, error)
}

// UploadObjects removes only unique object keys owned by this upload attempt.
type UploadObjects interface {
	PutIfAbsent(context.Context, string, io.Reader, int64, string, string) error
	Stat(context.Context, string) (ObjectInfo, error)
	Remove(context.Context, string) error
}

// UploadInput carries already bounded bytes and the explicit local review declaration.
type UploadInput struct {
	Target               *UploadTarget `json:"-"`
	Actor                Actor
	Request              UploadRequest
	File                 *Downloaded
	LocalReviewConfirmed bool
}

// UploadService validates local input and publishes it only after durable object checks.
type UploadService struct {
	repo          UploadRepository
	personal      PersonalUploadRepository
	prober        Prober
	normalizer    UploadNormalizer
	renderer      Renderer
	admission     UploadAdmission
	routedObjects RoutedUploadObjects
	now           func() time.Time
}

// Authorize rejects inaccessible or archived projects without reading the body.
func (s *UploadService) Authorize(ctx context.Context, actor Actor, project uuid.UUID) error {
	if s == nil || s.repo == nil {
		return ErrUnavailable
	}
	_, err := s.repo.AuthorizeUpload(ctx, actor, project)
	return err
}

// Upload performs the synchronous local-owner-reviewed ingest. Generated media
// continues to use its separate operation and moderation pipeline.
func (s *UploadService) Upload(ctx context.Context, in UploadInput) (UploadResult, error) {
	if s == nil || s.repo == nil {
		return UploadResult{}, ErrUnavailable
	}
	if in.Request.ProjectID == uuid.Nil || in.Request.Personal != nil {
		return UploadResult{}, ErrInvalidUpload
	}
	destination := uploadDestination{
		authorize: func(ctx context.Context, r UploadRequest) (string, error) {
			return s.repo.AuthorizeUpload(ctx, in.Actor, r.ProjectID)
		},
		replay: func(ctx context.Context, r UploadRequest) (uploadAccepted, bool, error) {
			result, found, err := s.repo.FindUpload(ctx, in.Actor, r)
			return uploadAccepted{ID: result.Asset.ID, Project: result}, found, err
		},
		commit: func(ctx context.Context, r UploadRequest, a domain.MediaAsset, rends []domain.Rendition) (uploadAccepted, error) {
			result, err := s.repo.CommitUpload(ctx, in.Actor, r, a, rends)
			if err == nil && (result.Asset.ProjectID != r.ProjectID || result.Asset.ID == uuid.Nil) {
				return uploadAccepted{}, ErrUnavailable
			}
			return uploadAccepted{ID: result.Asset.ID, Project: result}, err
		},
		exists: func(ctx context.Context, r UploadRequest, id uuid.UUID) (bool, error) {
			return s.repo.UploadAssetExists(ctx, r.ProjectID, id)
		},
	}
	result, err := s.upload(ctx, in, destination)
	return result.Project, err
}

// upload is the single local review, normalization and private object pipeline.
func (s *UploadService) upload(ctx context.Context, in UploadInput, destination uploadDestination) (result uploadAccepted, err error) {
	if s == nil || s.prober == nil || s.normalizer == nil || s.renderer == nil || s.admission == nil || s.routedObjects == nil || s.now == nil {
		return result, ErrUnavailable
	}
	r := in.Request
	r.Target = nil
	file := in.File
	name, nameErr := SafeUploadFileName(r.FileName)
	if !in.LocalReviewConfirmed || nameErr != nil || name != r.FileName || file == nil || file.File == nil {
		return result, ErrInvalidUpload
	}
	r.SHA256, r.ByteSize = file.SHA256, file.Size
	if err := ValidateUploadRequest(r); err != nil {
		return result, err
	}
	aspect, err := destination.authorize(ctx, r)
	if err != nil {
		return result, err
	}
	if in.Target == nil {
		return result, ErrStorageNotReady
	}
	pinned, pinErr := s.admission.PinUpload(ctx, in.Actor, uploadScope(r), r.Key)
	if pinErr != nil {
		return result, pinErr
	}
	if pinned != *in.Target || pinned.SessionID == uuid.Nil || pinned.Policy.Validate() != nil {
		return result, ErrUploadConflict
	}
	r.Target = in.Target
	if result, found, err := destination.replay(ctx, r); err != nil || found {
		return result, err
	}
	if !pinned.ExpiresAt.After(s.now()) {
		return result, ErrUploadConflict
	}

	var normalization *UploadNormalization
	if file.MIMEType == "video/webm" {
		normalized, normalizeErr := s.normalizer.Normalize(ctx, file)
		if normalizeErr != nil {
			return result, normalizeErr
		}
		if normalized.File == nil || normalized.File == file || normalized.File.File == nil || normalized.File.File == file.File {
			return result, ErrInvalidUpload
		}
		defer func() { _ = normalized.File.Close() }()
		normalization = &UploadNormalization{Version: 1, Method: "webm_vp8_vp9_to_mp4_h264",
			Source: UploadSourceFacts{SHA256: r.SHA256, FileName: r.FileName, ByteSize: r.ByteSize, MIMEType: file.MIMEType, Codec: normalized.SourceCodec}}
		file, name = normalized.File, canonicalUploadName(name)
	}
	probe, err := s.prober.Probe(ctx, file)
	if err != nil {
		return result, err
	}
	if !validUploadProbe(file, probe) {
		return result, ErrUnsupportedUpload
	}
	limit := r.Target.Policy.limit(probe.Kind)
	if limit < 1 {
		return result, ErrStorageNotReady
	}
	if in.File.Size > limit || file.Size > limit {
		return result, ErrUploadTooLarge
	}
	rendered, err := s.renderer.Render(ctx, file, probe, aspect)
	if err != nil {
		return result, err
	}
	defer func() {
		for _, rendition := range rendered {
			if rendition.Result != nil {
				_ = rendition.Result.Close()
			}
		}
	}()
	if !completeUploadRendered(probe.Kind, rendered) {
		return result, ErrUnavailable
	}
	now := s.now().UTC()
	if now.IsZero() {
		return result, ErrUnavailable
	}
	id := uuid.New()
	key := uploadObjectKey(r, probe, now, id)
	locations := make([]domain.ObjectLocation, 0, len(rendered)+1)
	commitAttempted := false
	defer func() {
		if err == nil && result.ID == id {
			return
		}
		cleanCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if commitAttempted && err != nil {
			present, checkErr := destination.exists(cleanCtx, r, id)
			if checkErr != nil || present {
				return
			} // An unknown commit never destroys a usable original.
		}
		for _, location := range locations {
			_ = s.routedObjects.RemoveUploadObject(cleanCtx, location)
		}
	}()
	put := func(key string, file *Downloaded) (*domain.ObjectLocation, error) {
		location, writeErr := s.routedObjects.CreateUploadObject(ctx, *r.Target, key, file)
		if location.ID != uuid.Nil {
			locations = append(locations, location)
		}
		if writeErr != nil {
			return nil, writeErr
		}
		if !validUploadLocation(location, *r.Target, key, file) {
			return nil, ErrObjectMismatch
		}
		return &location, nil
	}
	resolveWriteFailure := func(writeErr error) (uploadAccepted, error) {
		if !errors.Is(writeErr, ErrUploadConflict) {
			return uploadAccepted{}, writeErr
		}
		// A concurrent request can accept the same admission after our initial
		// replay lookup, closing it before we reserve the remaining objects.
		accepted, found, err := destination.replay(ctx, r)
		if err != nil || found {
			return accepted, err
		}
		return uploadAccepted{}, writeErr
	}
	originalLocation, writeErr := put(key, file)
	if writeErr != nil {
		return resolveWriteFailure(writeErr)
	}
	sha := file.SHA256
	if normalization != nil {
		if probe.Width == nil || probe.Height == nil || probe.DurationMS == nil || probe.Codec == nil {
			return result, ErrInvalidUpload
		}
		normalization.Canonical = UploadCanonicalFacts{SHA256: file.SHA256, ByteSize: file.Size, MIMEType: file.MIMEType, Codec: *probe.Codec,
			Width: *probe.Width, Height: *probe.Height, DurationMS: *probe.DurationMS}
	}
	review, err := json.Marshal(LocalUploadReview{Method: "local_workspace_owner_review", PrincipalID: in.Actor.ID, ReviewedAt: now, SHA256: r.SHA256, RightsConfirmed: true, NoAuthorizationRequiredRealPerson: true, Normalization: normalization})
	if err != nil {
		return result, err
	}
	asset := domain.MediaAsset{ID: id, ProjectID: r.ProjectID, Personal: r.Personal, Kind: probe.Kind, Origin: domain.OriginUpload, Status: domain.StatusReady,
		ObjectKey: key, FileName: name, MimeType: file.MIMEType, ByteSize: file.Size, SHA256: &sha, Width: probe.Width, Height: probe.Height,
		DurationMS: probe.DurationMS, FPS: probe.FPS, AudioChannels: probe.AudioChannels, Codec: probe.Codec,
		ModerationStatus: domain.ModerationPassed, ModerationDetail: review, Revision: 1, CreateTime: now, UpdateTime: now}
	if originalLocation != nil {
		asset.ObjectLocation = originalLocation
	}
	if err = asset.Validate(); err != nil {
		return result, err
	}
	rends := make([]domain.Rendition, 0, len(rendered))
	for _, rendition := range rendered {
		objectKey := path.Join(strings.TrimSuffix(key, path.Ext(key)), string(rendition.Kind)+"."+rendition.Ext)
		location, writeErr := put(objectKey, rendition.Result)
		if writeErr != nil {
			return resolveWriteFailure(writeErr)
		}
		width, height := rendition.Dimensions()
		size := rendition.Result.Size
		rends = append(rends, domain.Rendition{ID: uuid.New(), MediaAssetID: id, Kind: rendition.Kind, ObjectKey: objectKey, ObjectLocation: location,
			Width: width, Height: height, ByteSize: &size, CreateTime: now, UpdateTime: now})
	}
	commitAttempted = true
	result, err = destination.commit(ctx, r, asset, rends)
	if err != nil {
		return uploadAccepted{}, err
	}
	if result.ID == uuid.Nil {
		return uploadAccepted{}, ErrUnavailable
	}
	return result, nil
}

func validUploadLocation(location domain.ObjectLocation, target UploadTarget, key string, file *Downloaded) bool {
	return file != nil && location.ID != uuid.Nil && location.Ref.Key == key &&
		location.Ref.ProfileID == target.ProfileID && location.Ref.Bucket == target.Bucket &&
		location.Ref.Validate() == nil && location.State == domain.ObjectLocationPresent &&
		location.ByteSize != nil && *location.ByteSize == file.Size &&
		location.SHA256 != nil && *location.SHA256 == file.SHA256 &&
		location.MIMEType != nil && *location.MIMEType == file.MIMEType
}

// LocalUploadReview records an explicit human declaration, never a machine check.
type LocalUploadReview struct {
	Method                            string               `json:"method"`
	PrincipalID                       uuid.UUID            `json:"principal_id"`
	ReviewedAt                        time.Time            `json:"reviewed_at"`
	SHA256                            string               `json:"sha256"`
	RightsConfirmed                   bool                 `json:"rights_confirmed"`
	NoAuthorizationRequiredRealPerson bool                 `json:"no_authorization_required_real_person"`
	Normalization                     *UploadNormalization `json:"normalization,omitempty"`
}

func validUploadProbe(file *Downloaded, p ProbeResult) bool {
	if p.Codec == nil || *p.Codec == "" {
		return false
	}
	// Bound decoded frame size before invoking the renderer. int64 arithmetic
	// prevents an overflowing pixel product from bypassing the upload limit.
	if p.Kind == domain.KindImage || p.Kind == domain.KindVideo {
		if p.Width == nil || p.Height == nil || *p.Width < 1 || *p.Height < 1 || *p.Width > 8192 || *p.Height > 8192 || int64(*p.Width)*int64(*p.Height) > 40_000_000 {
			return false
		}
	}
	switch p.Kind {
	case domain.KindImage:
		return file.Size <= MaxUploadImageBytes && p.Width != nil && p.Height != nil && *p.Width > 0 && *p.Height > 0 &&
			(file.MIMEType == "image/png" && p.Extension == "png" || file.MIMEType == "image/jpeg" && p.Extension == "jpg" || file.MIMEType == "image/webp" && p.Extension == "webp" || file.MIMEType == "image/gif" && p.Extension == "gif" && *p.Codec == "gif")
	case domain.KindVideo:
		return file.Size <= MaxUploadVideoBytes && p.DurationMS != nil && *p.DurationMS > 0 && *p.DurationMS <= 60000 && p.Width != nil && p.Height != nil &&
			(file.MIMEType == "video/mp4" && p.Extension == "mp4" || file.MIMEType == "video/quicktime" && p.Extension == "mov")
	case domain.KindAudio:
		return file.Size <= MaxUploadAudioBytes && p.DurationMS != nil && *p.DurationMS > 0 && p.AudioChannels != nil &&
			(file.MIMEType == "audio/mpeg" && p.Extension == "mp3" || file.MIMEType == "audio/wave" && p.Extension == "wav" || file.MIMEType == "audio/mp4" && p.Extension == "m4a")
	case domain.KindModel:
		format := file.MIMEType == "model/gltf-binary" && p.Extension == "glb" && *p.Codec == "glb2" || file.MIMEType == "model/gltf+json" && p.Extension == "gltf" && *p.Codec == "gltf2"
		return file.Size <= MaxUploadModelBytes && format &&
			p.Width == nil && p.Height == nil && p.DurationMS == nil && p.FPS == nil && p.AudioChannels == nil
	case domain.KindDocument:
		return file.Size >= 1 && file.Size <= MaxUploadDocumentBytes && p.Width == nil && p.Height == nil && p.DurationMS == nil && p.FPS == nil && p.AudioChannels == nil &&
			(file.MIMEType == domain.MIMEText && p.Extension == "txt" && *p.Codec == "txt" || file.MIMEType == domain.MIMEMarkdown && p.Extension == "md" && *p.Codec == "md" || file.MIMEType == domain.MIMEDOCX && p.Extension == "docx" && *p.Codec == "docx")
	default:
		return false
	}
}

// Both individual uploads and package imports publish the same set of copies.
func requiredUploadRenditions(kind domain.Kind) []domain.RenditionKind {
	if kind == domain.KindAudio {
		return []domain.RenditionKind{domain.RenditionWaveform, domain.RenditionAudioPreview}
	}
	return requiredRenditions(kind)
}

func completeUploadRendered(kind domain.Kind, files []RenditionFile) bool {
	required := requiredUploadRenditions(kind)
	if len(files) != len(required) {
		return false
	}
	for i, target := range required {
		f := files[i]
		if f.Kind != target || f.Result == nil || f.Result.File == nil || !f.ValidShape() || f.Ext == "" {
			return false
		}
	}
	return true
}

// UploadSummary is the repository's safe projection of a reviewed upload.
func UploadSummary(asset domain.MediaAsset) AssetSummary { return summary(asset) }

// ValidateUploadRequest enforces the durable receipt's bounded identity.
func ValidateUploadRequest(r UploadRequest) error {
	name, err := SafeUploadFileName(r.FileName)
	if err != nil || name != r.FileName || !validUploadOwnership(r) || r.VideoLink && r.Personal == nil || r.Key == uuid.Nil || r.RequestID == uuid.Nil || r.ByteSize < 1 || r.ByteSize > MaxUploadVideoBytes || len(r.SHA256) != 64 {
		return ErrInvalidUpload
	}
	for _, c := range r.SHA256 {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return ErrInvalidUpload
		}
	}
	return nil
}
