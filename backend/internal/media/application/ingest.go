// Package application coordinates generated media ingestion and its durable facts.
package application

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/fetch"
)

var (
	// ErrInvalidIngest means the workflow supplied an unusable operation/result identity.
	ErrInvalidIngest = errors.New("invalid media ingest request")
	// ErrObjectMismatch means the persisted object differs from the bytes checked locally.
	ErrObjectMismatch = errors.New("stored media object metadata mismatch")
	// ErrObjectAlreadyExists means a concurrent retry created the same key.
	ErrObjectAlreadyExists = errors.New("media object already exists")
)

// IngestInput identifies a generated result. Receipt carries the private wire
// payload for the configured staged source.
type IngestInput struct {
	OperationID string           `json:"operation_id"`
	SeqNo       int              `json:"seq_no"`
	URL         string           `json:"url"`
	Receipt     *json.RawMessage `json:"receipt,omitempty"`
}

// IngestOutput names the media and candidate records created for one result.
type IngestOutput struct {
	ProjectID      uuid.UUID              `json:"-"`
	ObjectLocation *domain.ObjectLocation `json:"-"`
	OutputID       string                 `json:"output_id"`
	MediaAssetID   string                 `json:"media_asset_id"`
	ObjectKey      string                 `json:"object_key"`
	Kind           string                 `json:"kind"`
	MIMEType       string                 `json:"mime_type"`
	ByteSize       int64                  `json:"byte_size"`
	SHA256         string                 `json:"sha256"`
}

// SourceOperation holds only the persisted facts needed to bind a generated
// media asset to its project, provider, model, and stable object path.
type SourceOperation struct {
	ID          uuid.UUID
	ProjectID   uuid.UUID
	ProviderKey string
	ModelKey    string
	Region      string
	AspectRatio string
	OutputKind  domain.Kind
	CreateTime  time.Time
}

// Downloaded retains the existing technical file contract for Media consumers.
// New cross-owner consumers use fetch.Downloaded directly; no business DTO crosses owners.
type Downloaded = fetch.Downloaded

// ProbeResult is derived from the bytes by ffprobe, never from a URL suffix.
type ProbeResult struct {
	Kind          domain.Kind
	Extension     string
	Width         *int32
	Height        *int32
	DurationMS    *int32
	FPS           *float64
	AudioChannels *int32
	Codec         *string
}

// RenditionFile contains one verified preview produced from the result bytes.
type RenditionFile struct {
	Kind   domain.RenditionKind
	Result *Downloaded
	Width  int32
	Height int32
	Ext    string
}

// ValidShape verifies the media-specific dimensions before storage.
func (r RenditionFile) ValidShape() bool {
	if r.Kind == domain.RenditionAudioPreview {
		return r.Width == 0 && r.Height == 0 && r.Ext == "mp3" && r.Result != nil && r.Result.MIMEType == "audio/mpeg"
	}
	return r.Width > 0 && r.Height > 0
}

// Dimensions leaves both fields unset for an audio stream.
func (r RenditionFile) Dimensions() (*int32, *int32) {
	if r.Kind == domain.RenditionAudioPreview {
		return nil, nil
	}
	return &r.Width, &r.Height
}

// Renderer creates the previews supported by the current media.rendition schema.
type Renderer interface {
	Render(context.Context, *Downloaded, ProbeResult, string) ([]RenditionFile, error)
}

// Repository owns the database boundary. Save atomically creates the media
// asset and operation output, returning the existing row on an Activity replay.
type Repository interface {
	FindOutput(context.Context, uuid.UUID, int) (IngestOutput, bool, error)
	LoadOperation(context.Context, uuid.UUID) (SourceOperation, error)
	SaveOutput(context.Context, domain.MediaAsset, []domain.Rendition, int, uuid.UUID) (IngestOutput, error)
	FindRenditions(context.Context, uuid.UUID) ([]domain.Rendition, error)
}

// Downloader fetches one provider result through an SSRF-safe network boundary.
type Downloader interface {
	Download(context.Context, string) (*Downloaded, error)
}

// StagedSource verifies the receipt against the durable operation and output
// before exposing immutable artifact facts and a deferred private download.
type StagedSource interface {
	Bind(context.Context, uuid.UUID, int, json.RawMessage) (StagedArtifact, error)
}

// ArtifactContent is the expected byte identity of a generated original.
type ArtifactContent struct {
	SizeBytes int64
	MIMEType  string
	SHA256    string
}

// Kind returns the top-level media type used to validate an ingest candidate.
func (a ArtifactContent) Kind() domain.Kind {
	kind, subtype, ok := strings.Cut(a.MIMEType, "/")
	if !ok || subtype == "" {
		return ""
	}
	return domain.Kind(kind)
}

// StagedArtifact contains the verified facts needed to admit or replay a result.
type StagedArtifact struct {
	ProjectID uuid.UUID
	ArtifactContent
	Download func(context.Context) (*Downloaded, error)
}

// Prober verifies the downloaded bytes and extracts media metadata.
type Prober interface {
	Probe(context.Context, *Downloaded) (ProbeResult, error)
}

// ObjectInfo contains metadata needed to verify a conditional write.
type ObjectInfo struct {
	Size        int64
	ContentType string
	SHA256      string
}

// IngestService owns the order of external transfer and durable registration.
type IngestService struct {
	repo       Repository
	downloader Downloader
	staged     StagedSource
	prober     Prober
	renderer   Renderer
	objects    RoutedIngestObjects
	targets    IngestWorkReader
	now        func() time.Time
}

// Ingest transfers one result and atomically registers its media and output rows.
func (s *IngestService) Ingest(ctx context.Context, input IngestInput) (IngestOutput, error) {
	if !s.configured() {
		return IngestOutput{}, ErrUnavailable
	}
	opID, err := uuid.Parse(input.OperationID)
	if err != nil || opID == uuid.Nil || input.SeqNo < 1 || input.SeqNo > 8 || (input.URL == "") == (input.Receipt == nil) {
		return IngestOutput{}, ErrInvalidIngest
	}
	if input.Receipt != nil {
		if s.staged == nil {
			return IngestOutput{}, ErrInvalidIngest
		}
		artifact, err := s.staged.Bind(ctx, opID, input.SeqNo, *input.Receipt)
		if err != nil {
			return IngestOutput{}, fmt.Errorf("validate staged media receipt: %w", err)
		}
		return s.IngestStaged(ctx, opID, input.SeqNo, artifact)
	}
	if s.downloader == nil {
		return IngestOutput{}, ErrInvalidIngest
	}
	return s.ingest(ctx, opID, input.SeqNo, nil, func(ctx context.Context) (*Downloaded, error) {
		return s.downloader.Download(ctx, input.URL)
	})
}

// IngestStaged uses the receipt already verified by the artifact's owner.
func (s *IngestService) IngestStaged(ctx context.Context, opID uuid.UUID, sequence int, artifact StagedArtifact) (IngestOutput, error) {
	if !s.configured() {
		return IngestOutput{}, ErrUnavailable
	}
	if opID == uuid.Nil || sequence < 1 || sequence > 8 || artifact.ProjectID == uuid.Nil || artifact.Download == nil || artifact.SizeBytes < 1 || len(artifact.SHA256) != 64 {
		return IngestOutput{}, ErrInvalidIngest
	}
	switch artifact.Kind() {
	case domain.KindImage, domain.KindVideo, domain.KindAudio:
	default:
		return IngestOutput{}, ErrInvalidIngest
	}
	return s.ingest(ctx, opID, sequence, &artifact, artifact.Download)
}

func (s *IngestService) configured() bool {
	return s != nil && s.repo != nil && s.prober != nil && s.renderer != nil && s.objects != nil
}

func (a StagedArtifact) matchesOutput(output IngestOutput) bool {
	return output.ProjectID == a.ProjectID && output.Kind == string(a.Kind()) && a.ArtifactContent == (ArtifactContent{SizeBytes: output.ByteSize, MIMEType: output.MIMEType, SHA256: output.SHA256})
}

func (s *IngestService) ingest(ctx context.Context, opID uuid.UUID, sequence int, artifact *StagedArtifact, download func(context.Context) (*Downloaded, error)) (IngestOutput, error) {
	if existing, found, err := s.repo.FindOutput(ctx, opID, sequence); err != nil {
		return IngestOutput{}, fmt.Errorf("find media output: %w", err)
	} else if found {
		if artifact != nil && !artifact.matchesOutput(existing) {
			return IngestOutput{}, ErrObjectMismatch
		}
		target, err := s.ingestTarget(ctx, opID, existing.ProjectID)
		if err != nil {
			return IngestOutput{}, err
		}
		if err := s.verifyIngestObject(ctx, target, existing.ObjectLocation, existing.ObjectKey, existing.ByteSize, existing.MIMEType, existing.SHA256); err != nil {
			return IngestOutput{}, err
		}
		assetID, parseErr := uuid.Parse(existing.MediaAssetID)
		if parseErr != nil || assetID == uuid.Nil {
			return IngestOutput{}, ErrObjectMismatch
		}
		renditions, err := s.repo.FindRenditions(ctx, assetID)
		if err != nil {
			return IngestOutput{}, fmt.Errorf("find existing media renditions: %w", err)
		}
		// A legacy output remains replayable. It has no read-only preview.
		legacyAudio := domain.Kind(existing.Kind) == domain.KindAudio && len(renditions) == 0
		if !legacyAudio && !completeRenditions(domain.Kind(existing.Kind), renditions) {
			return IngestOutput{}, ErrObjectMismatch
		}
		for _, rendition := range renditions {
			if rendition.ByteSize == nil {
				return IngestOutput{}, ErrObjectMismatch
			}
			loc := rendition.ObjectLocation
			if loc == nil || loc.MIMEType == nil || loc.SHA256 == nil {
				return IngestOutput{}, ErrObjectMismatch
			}
			if err := s.verifyIngestObject(ctx, target, loc, rendition.ObjectKey, *rendition.ByteSize, *loc.MIMEType, *loc.SHA256); err != nil {
				return IngestOutput{}, err
			}
		}
		return existing, nil
	}
	op, err := s.repo.LoadOperation(ctx, opID)
	if err != nil {
		return IngestOutput{}, fmt.Errorf("load source operation: %w", err)
	}
	if artifact != nil && (artifact.ProjectID != op.ProjectID || artifact.Kind() != op.OutputKind) {
		return IngestOutput{}, ErrInvalidIngest
	}
	target, err := s.ingestTarget(ctx, op.ID, op.ProjectID)
	if err != nil {
		return IngestOutput{}, err
	}
	downloaded, err := download(ctx)
	if err != nil {
		return IngestOutput{}, fmt.Errorf("download media result: %w", err)
	}
	if downloaded == nil || downloaded.File == nil {
		return IngestOutput{}, ErrInvalidIngest
	}
	defer func() { _ = downloaded.Close() }()
	if artifact != nil && artifact.ArtifactContent != (ArtifactContent{SizeBytes: downloaded.Size, MIMEType: downloaded.MIMEType, SHA256: downloaded.SHA256}) {
		return IngestOutput{}, ErrObjectMismatch
	}
	probe, err := s.prober.Probe(ctx, downloaded)
	if err != nil {
		return IngestOutput{}, fmt.Errorf("probe media result: %w", err)
	}
	if probe.Extension == "" || probe.Kind == "" {
		return IngestOutput{}, ErrInvalidIngest
	}
	if probe.Kind != op.OutputKind {
		return IngestOutput{}, ErrInvalidIngest
	}
	rendered, err := s.renderer.Render(ctx, downloaded, probe, op.AspectRatio)
	if err != nil {
		return IngestOutput{}, fmt.Errorf("render media previews: %w", err)
	}
	if !completeRendered(probe.Kind, rendered) {
		for _, rendition := range rendered {
			if rendition.Result != nil {
				_ = rendition.Result.Close()
			}
		}
		return IngestOutput{}, ErrInvalidIngest
	}
	defer func() {
		for _, rendition := range rendered {
			_ = rendition.Result.Close()
		}
	}()
	assetID := uuid.NewSHA1(uuid.NameSpaceOID, []byte("media-asset/"+opID.String()+"/"+strconv.Itoa(sequence)))
	outputID := uuid.NewSHA1(uuid.NameSpaceOID, []byte("operation-output/"+opID.String()+"/"+strconv.Itoa(sequence)))
	objectKey := path.Join("projects", op.ProjectID.String(), string(probe.Kind),
		op.CreateTime.UTC().Format("2006"), op.CreateTime.UTC().Format("01"), assetID.String()+"."+probe.Extension)
	if _, err := downloaded.File.Seek(0, io.SeekStart); err != nil {
		return IngestOutput{}, fmt.Errorf("rewind media result: %w", err)
	}
	if err := s.authorizeObjectWrite(ctx, op); err != nil {
		return IngestOutput{}, err
	}
	originalLocation, err := s.writeIngestObject(ctx, target, objectKey, downloaded)
	if err != nil {
		return IngestOutput{}, err
	}

	now := s.now().UTC()
	providerKey, modelKey, region := op.ProviderKey, op.ModelKey, op.Region
	sha := downloaded.SHA256
	asset := domain.MediaAsset{
		ID: assetID, ProjectID: op.ProjectID, Kind: probe.Kind,
		Origin: domain.OriginGenerated, Status: domain.StatusProcessing,
		ObjectKey: objectKey, ObjectLocation: originalLocation, MimeType: downloaded.MIMEType, ByteSize: downloaded.Size,
		SHA256: &sha, Width: probe.Width, Height: probe.Height, DurationMS: probe.DurationMS,
		FPS: probe.FPS, AudioChannels: probe.AudioChannels, Codec: probe.Codec,
		SourceOperationID: &opID, ProviderKey: &providerKey, ModelKey: &modelKey,
		Region: &region, ModerationStatus: domain.ModerationPending,
		Revision: 1, CreateTime: now, UpdateTime: now,
	}
	if err := asset.Validate(); err != nil {
		return IngestOutput{}, fmt.Errorf("validate generated media asset: %w", err)
	}
	toSave := make([]domain.Rendition, 0, len(rendered))
	for _, file := range rendered {
		if file.Result == nil || file.Result.File == nil || file.Ext == "" || !file.ValidShape() {
			return IngestOutput{}, ErrInvalidIngest
		}
		key := path.Join(strings.TrimSuffix(objectKey, path.Ext(objectKey)), string(file.Kind)+"."+file.Ext)
		if _, err := file.Result.File.Seek(0, io.SeekStart); err != nil {
			return IngestOutput{}, fmt.Errorf("rewind media preview: %w", err)
		}
		if err := s.authorizeObjectWrite(ctx, op); err != nil {
			return IngestOutput{}, err
		}
		location, err := s.writeIngestObject(ctx, target, key, file.Result)
		if err != nil {
			return IngestOutput{}, err
		}

		width, height := file.Dimensions()
		size := file.Result.Size
		rendition := domain.Rendition{
			ID:           uuid.NewSHA1(uuid.NameSpaceOID, []byte("media-rendition/"+assetID.String()+"/"+string(file.Kind))),
			MediaAssetID: assetID, Kind: file.Kind, ObjectKey: key, ObjectLocation: location,
			Width: width, Height: height, ByteSize: &size,
			CreateTime: now, UpdateTime: now,
		}
		if err := rendition.Validate(); err != nil {
			return IngestOutput{}, fmt.Errorf("validate media preview: %w", err)
		}
		toSave = append(toSave, rendition)
	}
	result, err := s.repo.SaveOutput(ctx, asset, toSave, sequence, outputID)
	if err != nil {
		return IngestOutput{}, fmt.Errorf("register media output: %w", err)
	}
	if artifact != nil && !artifact.matchesOutput(result) {
		return IngestOutput{}, ErrObjectMismatch
	}
	return result, nil
}

func requiredRenditions(kind domain.Kind) []domain.RenditionKind {
	switch kind {
	case domain.KindImage:
		return []domain.RenditionKind{domain.RenditionThumb256, domain.RenditionThumb640}
	case domain.KindVideo:
		return []domain.RenditionKind{domain.RenditionPoster, domain.RenditionProxy720p}
	case domain.KindAudio:
		return []domain.RenditionKind{domain.RenditionAudioPreview}
	default:
		return nil
	}
}

func completeRendered(kind domain.Kind, rendered []RenditionFile) bool {
	required := requiredRenditions(kind)
	if len(rendered) != len(required) {
		return false
	}
	for i, target := range required {
		if rendered[i].Kind != target || rendered[i].Result == nil {
			return false
		}
	}
	return true
}

func completeRenditions(kind domain.Kind, renditions []domain.Rendition) bool {
	required := requiredRenditions(kind)
	if len(renditions) != len(required) {
		return false
	}
	for i, target := range required {
		if renditions[i].Kind != target {
			return false
		}
	}
	return true
}

// authorizeObjectWrite re-reads durable operation authority after potentially long
// download/render work and before each new original or rendition object write.
// Existing writes are retained on denial; no provider submission is performed here.
func (s *IngestService) authorizeObjectWrite(ctx context.Context, frozen SourceOperation) error {
	current, err := s.repo.LoadOperation(ctx, frozen.ID)
	if err != nil {
		return fmt.Errorf("authorize media object write: %w", err)
	}
	if current.ID != frozen.ID || current.ProjectID != frozen.ProjectID || current.ProviderKey != frozen.ProviderKey || current.ModelKey != frozen.ModelKey || current.Region != frozen.Region || current.AspectRatio != frozen.AspectRatio || current.OutputKind != frozen.OutputKind || !current.CreateTime.Equal(frozen.CreateTime) {
		return ErrInvalidIngest
	}
	return nil
}

// RecordModerationInput records one final review decision for a generated
// candidate. A failed moderation call leaves both rows pending for retry.
type RecordModerationInput struct {
	OperationID string                  `json:"operation_id"`
	OutputID    string                  `json:"output_id"`
	Status      domain.ModerationStatus `json:"status"`
	Reason      string                  `json:"reason,omitempty"`
}

// RecordModerationOutput confirms the persisted moderation decision.
type RecordModerationOutput struct {
	Status domain.ModerationStatus `json:"status"`
}
