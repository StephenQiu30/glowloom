package aigateway

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	subject "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/application"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	mediaobjects "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/objectstorage"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
	objectplatform "github.com/StephenQiu30/glowloom-server/backend/internal/platform/objectstorage"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

// GatewayObjectReads opens only a previously admitted, exact physical object.
// Recovery rehashes the actual bytes rather than trusting stored metadata.
type GatewayObjectReads interface {
	Get(context.Context, objectplatform.Ref) (io.ReadCloser, error)
}

// GatewayArchiver receives only saved bytes and source metadata, never paid send authority.
type GatewayArchiver interface {
	ArchiveGatewaySource(context.Context, media.SourceOperation, uuid.UUID, uuid.UUID, *media.Downloaded) (mediadomain.MediaAsset, []mediadomain.Rendition, error)
}

// VoiceMediaPreparer is the existing personal Media byte pipeline.
type VoiceMediaPreparer interface {
	Prepare(context.Context, media.PersonalGeneratedAudioRequest, *media.Downloaded) (media.PreparedPersonalGeneratedAudio, error)
}

// OutputSummary contains no provider credentials, physical routes or private URLs.
type OutputSummary struct {
	RequestID uuid.UUID               `json:"request_id"`
	AssetID   uuid.UUID               `json:"asset_id"`
	Kind      string                  `json:"kind"`
	Status    string                  `json:"status"`
	SHA256    string                  `json:"sha256"`
	Voice     *subject.VoiceJobResult `json:"voice,omitempty"`
	Metadata  json.RawMessage         `json:"metadata,omitempty"`
}

type deliverySource pggateway.DeliverySource

// GPT Image's official API filters both prompts and generated images.
// Bind that evidence to the saved attempt's official route, never a compatible proxy.
func (s deliverySource) hasOpenAIImageReview(config catalog.ProviderConfig, kind string) bool {
	spec, ok := catalog.GetAdapterSpec("openai")
	return ok && kind == "image" && s.Call.Model.Capability == "image.generate" &&
		config.AdapterKey == spec.AdapterKey && config.BaseURL == spec.AllowedBaseURL &&
		s.Route.BaseURL == spec.AllowedBaseURL && strings.HasPrefix(s.Route.UpstreamModel, "gpt-image-")
}

type outputManifest struct {
	Ordinal     int             `json:"-"`
	RequestID   uuid.UUID       `json:"request_id"`
	AssetID     uuid.UUID       `json:"asset_id"`
	ReceiptSHA  string          `json:"receipt_sha256"`
	SHA256      string          `json:"sha256"`
	MIMEType    string          `json:"mime_type"`
	ByteSize    int64           `json:"byte_size"`
	Kind        string          `json:"kind"`
	Policy      string          `json:"policy"`
	AspectRatio string          `json:"aspect_ratio"`
	Metadata    json.RawMessage `json:"metadata,omitempty"`
}

func outputAssetID(id uuid.UUID, ordinal int) uuid.UUID {
	return uuid.NewSHA1(uuid.NameSpaceOID, []byte("ai-output/"+id.String()+"/"+strconv.Itoa(ordinal)))
}

func outputWorkID(request, asset uuid.UUID, ordinal int) uuid.UUID {
	if ordinal == 1 {
		return request
	}
	return asset
}

// PinMediaOutput is called before Queue in the very same admission transaction.
// Resolving the exact physical profile is local and performs no supplier request.
func (r *Runtime) PinMediaOutput(ctx context.Context, tx *gorm.DB, call domain.Call) error {
	if call.Model.Protocol != "media" {
		return nil
	}
	if r == nil || r.Objects == nil || tx == nil || call.ID == uuid.Nil || call.Project == uuid.Nil {
		return domain.ErrUnavailable
	}
	owner := media.StorageWorkOwner{Kind: media.StorageWorkKindOperation, OwnerID: call.Project, WorkID: call.ID}
	intent, err := pgmedia.NewStorageRoutes(tx).PinStorageWork(ctx, owner)
	if err != nil {
		return err
	}
	if intent.State != media.StorageWorkOpen {
		return domain.ErrConflict
	}
	key := "projects/" + call.Project.String() + "/" + strings.TrimSuffix(call.Model.Capability, ".generate") + "/admission/" + outputAssetID(call.ID, 1).String()
	return r.Objects.CheckWrite(ctx, objectplatform.Ref{ProfileID: intent.ProfileID, Bucket: intent.Bucket, Key: key})
}

func (r *Runtime) deliverySource(ctx context.Context, id uuid.UUID) (deliverySource, error) {
	if r == nil || r.DB == nil || id == uuid.Nil {
		return deliverySource{}, domain.ErrInvalid
	}
	out, err := pggateway.ReadDeliverySource(ctx, r.DB, id)
	return deliverySource(out), err
}

// Deliver archives the original successful receipt without dispatching a model.
// Billable video archives wake settlement once the asset is ready.
func (r *Runtime) Deliver(ctx context.Context, id uuid.UUID) error {
	source, err := r.deliverySource(ctx, id)
	if err != nil {
		return err
	}
	var result operation.GenerationResult
	if json.Unmarshal(source.Receipt.Body, &result) != nil || result.State != operation.ProviderTaskSucceeded || result.Outcome != operation.ProviderOutcomeCompleted {
		return domain.ErrInvalid
	}
	artifacts := result.MediaArtifacts(strings.TrimSuffix(source.Call.Model.Capability, ".generate"))
	if len(artifacts) == 0 || len(artifacts) > 32 {
		return domain.ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Minute)
	defer cancel()
	for i, artifact := range artifacts {
		if err := r.deliverArtifact(ctx, source, result, artifact, i+1); err != nil {
			return err
		}
	}
	return nil
}

func (r *Runtime) deliverArtifact(ctx context.Context, source deliverySource, result operation.GenerationResult, artifact operation.GeneratedArtifact, ordinal int) error {
	id := source.Call.ID
	published, err := pggateway.DeliveryOutputPublished(ctx, r.DB, id, ordinal)
	if err != nil || published {
		return err
	}
	file, manifest, err := r.deliveryInput(ctx, source, result, artifact, ordinal)
	if err != nil {
		return err
	}
	defer func() { _ = file.Close() }()
	kind := manifest.Kind
	token, err := r.claimDelivery(ctx, manifest)
	if err != nil {
		return err
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		_ = pggateway.ReleaseDeliveryClaim(cleanup, r.DB, id, token)
	}()
	voice, found, err := pggateway.ReadVoiceIntent(ctx, r.DB, id)
	if err != nil {
		return err
	}
	if found {
		if source.Call.Project == uuid.Nil {
			return r.deliverVoice(ctx, source, voice, manifest, token, file)
		}
		if err := validateTeamVoice(source, voice, manifest); err != nil {
			return err
		}
	}
	if source.Call.Project == uuid.Nil {
		return domain.ErrInvalid
	}
	if err := r.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error { _, err := deliveryProjectActor(ctx, tx, source.Call); return err }); err != nil {
		return err
	}
	archive := r.MediaArchive
	if archive == nil {
		if r.Objects == nil {
			return domain.ErrUnavailable
		}
		routes := pgmedia.NewStorageRoutes(r.DB)
		archive = media.NewGeneratedOutputArchiver(routes, mediaobjects.NewGeneratedObjects(r.Objects, routes), mediaflow.FFProber{}, mediaflow.FFRenderer{})
	}
	var config catalog.ProviderConfig
	if json.Unmarshal(source.Route.DriverConfig, &config) != nil || config.Validate() != nil {
		return domain.ErrInvalid
	}
	region := string(config.Region)
	facts := media.SourceOperation{ID: id, ProjectID: source.Call.Project, ProviderKey: source.Route.Supplier.String(), ModelKey: source.Call.Model.Name, Region: region, AspectRatio: manifest.AspectRatio, OutputKind: mediadomain.Kind(kind), CreateTime: source.Created}
	workID := outputWorkID(id, manifest.AssetID, ordinal)
	if ordinal > 1 {
		parent := media.StorageWorkOwner{Kind: media.StorageWorkKindOperation, OwnerID: source.Call.Project, WorkID: id}
		if err := pgmedia.NewStorageRoutes(r.DB).SplitOperationStorageWork(ctx, parent, workID); err != nil {
			return err
		}
	}
	asset, rends, err := archive.ArchiveGatewaySource(ctx, facts, manifest.AssetID, workID, file)
	if err != nil {
		return err
	}
	if kind == "image" && source.Receipt.Usage.ImagePixels[ordinal-1] > 0 && (asset.Width == nil || asset.Height == nil ||
		int64(*asset.Width)*int64(*asset.Height) != source.Receipt.Usage.ImagePixels[ordinal-1]) {
		return media.ErrObjectMismatch
	}
	if asset.SourceAIRequestID == nil || *asset.SourceAIRequestID != id || asset.SHA256 == nil || *asset.SHA256 != manifest.SHA256 || asset.ByteSize != manifest.ByteSize || asset.MimeType != manifest.MIMEType {
		return media.ErrObjectMismatch
	}
	state := "pending"
	reviewMethod := ""
	if manifest.Policy == "provider_success_v1" {
		reviewMethod = "ai_gateway_provider_success_v1"
	} else if source.hasOpenAIImageReview(config, kind) {
		reviewMethod = "openai_image_generation_filter_v1"
	}
	if reviewMethod != "" {
		asset.ModerationStatus = mediadomain.ModerationPassed
		asset.Status = mediadomain.StatusReady
		asset.ModerationDetail = canonical(map[string]any{"method": reviewMethod, "request_id": id, "receipt_sha256": manifest.ReceiptSHA, "output_sha256": manifest.SHA256})
		state = "ready"
	}
	summary := OutputSummary{RequestID: id, AssetID: asset.ID, Kind: kind, Status: string(asset.Status), SHA256: manifest.SHA256, Metadata: manifest.Metadata}
	if found {
		asset.FileName = "智能配音.mp3"
		summary.Voice = &subject.VoiceJobResult{ProjectID: &source.Call.Project, AssetID: asset.ID, AssetRevision: asset.Revision, Kind: kind, MIMEType: asset.MimeType, FileName: asset.FileName, LibraryItemID: asset.ID, LibrarySource: "subject"}
	}
	if state == "ready" && source.Call.MediaEstimate != nil && source.Call.MediaEstimate.Variable && source.Call.Model.RequiresDelivery() {
		asset.Status = mediadomain.StatusProcessing
	}
	return r.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := pggateway.VerifyDeliveryClaim(ctx, tx, id, token, domain.Digest(canonical(manifest))); err != nil {
			return err
		}
		actor, err := deliveryProjectActor(ctx, tx, source.Call)
		if err != nil {
			return err
		}
		if err := pgmedia.NewScopedStore(tx, mediawire.NewMediaWorkerScopeAccess).AcceptGatewayOutput(ctx, actor, asset, rends, workID); err != nil {
			return err
		}
		if err := pggateway.FinishDelivery(ctx, tx, id, token, state, canonical(summary)); err != nil {
			return err
		}
		if source.Call.Model.RequiresDelivery() && state == "ready" && ordinal == len(result.MediaArtifacts(kind)) {
			if source.Call.Model.VideoMetering != nil && source.Receipt.PurchasePending {
				requestState, err := pggateway.LockDeliveryRequestState(ctx, tx, id)
				if err != nil {
					return err
				}
				if requestState != "received" {
					return nil
				}
			}
			return taskruntime.Enqueue(ctx, tx, pggateway.SettlementKind, id.String(), time.Now())
		}
		return nil
	})
}

func (r *Runtime) claimDelivery(ctx context.Context, m outputManifest) (uuid.UUID, error) {
	raw := canonical(m)
	return pggateway.ClaimDelivery(ctx, r.DB, m.RequestID, m.Ordinal, pggateway.DeliveryManifest{
		AssetID: m.AssetID, Manifest: raw, ManifestSHA256: domain.Digest(raw),
		SHA256: m.SHA256, ReceiptSHA256: m.ReceiptSHA, Kind: m.Kind,
	})
}

func (r *Runtime) deliveryBytes(ctx context.Context, s deliverySource, result operation.GenerationResult, artifact operation.GeneratedArtifact) (*media.Downloaded, error) {
	if len(artifact.Bytes) > 0 {
		file, err := media.ReadUpload(ctx, bytes.NewReader(artifact.Bytes), "output"+mediaExtension(artifact.MediaType))
		if err != nil {
			return nil, err
		}
		if file.MIMEType != artifact.MediaType {
			_ = file.Close()
			return nil, media.ErrObjectMismatch
		}
		return file, nil
	}
	if artifact.URL == "" {
		return nil, domain.ErrInvalid
	}
	return r.downloadResult(ctx, s, result, artifact)
}
func mediaExtension(mime string) string {
	switch mime {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "audio/mpeg":
		return ".mp3"
	case "audio/wave", "audio/x-wav":
		return ".wav"
	case "audio/ogg":
		return ".ogg"
	case "video/mp4":
		return ".mp4"
	case "video/quicktime":
		return ".mov"
	case "text/plain":
		return ".srt"
	default:
		return ".bin"
	}
}

func deliveryProjectActor(ctx context.Context, tx *gorm.DB, call domain.Call) (media.Actor, error) {
	scope, err := scopewire.ProvideScopeAccess(tx).Resolve(ctx, call.Actor, call.Scope, true)
	if err != nil {
		return media.Actor{}, err
	}
	actor := media.Actor{ID: call.Actor, ScopeID: call.Scope, OrgID: scope.PhysicalScopeID}
	if err := mediawire.NewMediaWorkerScopeAccess(tx).AuthorizeProject(ctx, actor, call.Project, true); err != nil {
		return actor, err
	}
	return actor, nil
}

func (r *Runtime) deliveryAspect(ctx context.Context, call domain.Call, kind string) (string, error) {
	aspect, err := pggateway.ReadDeliveryAspect(ctx, r.DB, call.ID)
	if err != nil || aspect != "" {
		return aspect, err
	}
	// New outputs inherit the approved input, including creator overrides.
	// A previously claimed first output above remains authoritative on replay.
	if kind == "image" || kind == "video" {
		var frozen domain.MediaInput
		if json.Unmarshal(call.Raw, &frozen) == nil {
			if kind == "video" && call.Model.VideoMetering != nil && call.Model.AdaptiveVideoMode(frozen.Mode) {
				return "auto", nil
			}
			for _, key := range []string{"aspect_ratio", "ratio"} {
				if value, ok := frozen.Params[key].(string); ok && value != "" {
					if value == "adaptive" {
						return "auto", nil
					}
					return value, nil
				}
			}
		}
	}
	if call.Project == uuid.Nil {
		return "16:9", nil
	}
	return pgworkspace.ReadProjectAspectRatio(ctx, r.DB, call.Project, false)
}
