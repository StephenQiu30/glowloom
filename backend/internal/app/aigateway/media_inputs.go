package aigateway

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	operationwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/operation"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	catalog "github.com/StephenQiu30/glowloom-server/backend/internal/execution/catalog/domain"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

func (r *Runtime) referenceFact(ctx context.Context, tx *gorm.DB, a identity.Principal, p uuid.UUID, ref domain.Reference) (domain.Reference, operation.ProjectMediaObject, error) {
	var fact operation.ProjectMediaObject
	bound := false
	if ref.BindingID != uuid.Nil {
		binding, err := subjectwire.GatewayBinding(ctx, tx, subjectwire.UseRegistry(r.Objects), a, p, ref.BindingID)
		if err != nil {
			return ref, fact, err
		}
		if binding.Media.AssetID != ref.ID || ref.AssetRevision != 0 && ref.AssetRevision != binding.Media.Revision || ref.Version != "" && ref.Version != binding.BindingSHA256 && ref.Version != strconv.FormatInt(binding.Media.Revision, 10) {
			return ref, fact, domain.ErrForbidden
		}
		ref.Version = binding.BindingSHA256
		bound = true
	}
	assetProject := &p
	if bound {
		assetProject = nil
	}
	asset, err := pgmedia.NewStore(tx).LockProviderInputAsset(ctx, ref.ID, assetProject)
	if errors.Is(err, media.ErrNotFound) {
		return ref, fact, domain.ErrForbidden
	}
	if err != nil {
		return ref, fact, err
	}
	if ref.AssetRevision != 0 && ref.AssetRevision != asset.Revision {
		return ref, fact, domain.ErrConflict
	}
	if !bound {
		if ref.Version != "" && ref.Version != asset.SHA256 && ref.Version != strconv.FormatInt(asset.Revision, 10) {
			return ref, fact, domain.ErrConflict
		}
		ref.Version = asset.SHA256
	}
	fact = operation.ProjectMediaObject{
		AssetID: ref.ID, ProjectID: p, LocationID: &asset.LocationID, ProfileID: asset.Object.ProfileID, Bucket: asset.Object.Bucket, Key: asset.Object.Key,
		SHA256: asset.SHA256, Kind: string(asset.Kind), Role: ref.Role, ByteSize: asset.ByteSize, DurationMS: asset.DurationMS, Width: asset.Width, Height: asset.Height,
	}
	return ref, fact, nil
}

// Check the selected revision before proposal, approval and admission. A change
// to the asset can invalidate consent even if the original bytes stayed the same.
func verifySelectedRevisions(ctx context.Context, tx *gorm.DB, actor identity.Principal, project uuid.UUID, raw []byte) error {
	if len(raw) == 0 {
		return nil
	}
	var refs []domain.Reference
	if json.Unmarshal(raw, &refs) != nil || len(refs) > domain.MaxMediaReferences {
		return domain.ErrInvalid
	}
	for _, ref := range refs {
		if ref.AssetRevision == 0 {
			continue
		}
		projectID := &project
		expected := ref.Version
		if ref.BindingID != uuid.Nil {
			binding, err := subjectwire.QuoteBinding(ctx, tx, actor, project, ref.BindingID)
			if err != nil {
				return err
			}
			if ref.Version != binding.BindingSHA256 || binding.Media.AssetID != ref.ID || binding.Media.Revision != ref.AssetRevision {
				return domain.ErrConflict
			}
			expected = binding.Media.SHA256
			projectID = nil
		}
		asset, err := pgmedia.NewStore(tx).LockProviderInputAsset(ctx, ref.ID, projectID)
		if errors.Is(err, media.ErrNotFound) {
			return domain.ErrConflict
		}
		if err != nil {
			return err
		}
		if ref.AssetRevision != asset.Revision || expected != asset.SHA256 {
			return domain.ErrConflict
		}
	}
	return nil
}

func (r *Runtime) freezeReferences(ctx context.Context, tx *gorm.DB, a identity.Principal, p uuid.UUID, model domain.Model, refs []domain.Reference) ([]domain.Reference, error) {
	if len(refs) > model.MediaReferenceLimit() {
		return nil, domain.ErrInvalid
	}
	result := make([]domain.Reference, 0, len(refs))
	for _, ref := range refs {
		resolved, fact, err := r.referenceFact(ctx, tx, a, p, ref)
		if err != nil {
			return nil, err
		}
		if !matchesMeterReference(model, fact) {
			return nil, domain.ErrInvalid
		}
		if tariff := model.Price.MediaTariff; fact.DurationMS != nil &&
			(tariff != nil && tariff.ArkAudio != nil || model.VideoMetering != nil && (fact.Role == "reference_video" || fact.Role == "reference_audio")) {
			resolved.DurationMS = *fact.DurationMS
		}
		if model.VideoMetering != nil && model.VideoMetering.AdaptiveInputs &&
			(fact.Role == "first_frame" || fact.Role == "reference_video") && fact.Width != nil && fact.Height != nil {
			resolved.Geometry = &domain.VideoGeometry{Width: int64(*fact.Width), Height: int64(*fact.Height)}
		}
		result = append(result, resolved)
	}
	return result, nil
}
func (r *Runtime) mediaReferences(ctx context.Context, d application.Dispatch, refs []domain.Reference) ([]operation.ProviderReference, error) {
	var a identity.Principal
	raw, err := pggateway.ReadDeliveryJobActor(ctx, r.DB, d.Call.ID)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, &a); err != nil || a.ID != d.Call.Actor {
		return nil, domain.ErrForbidden
	}
	facts := make([]operation.ProjectMediaObject, 0, len(refs))
	err = r.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if a.SessionID != uuid.Nil {
			if err := Authority(ctx, tx, a, d.Call.Scope, d.Call.Project, false); err != nil {
				return err
			}
		} else {
			if _, err := scopewire.ProvideScopeAccess(tx).Resolve(ctx, a.ID, d.Call.Scope, true); err != nil {
				return err
			}
			if err := projectScope(ctx, tx, d.Call.Scope, d.Call.Project); err != nil {
				return err
			}
		}
		for _, ref := range refs {
			current, fact, err := r.referenceFact(ctx, tx, a, d.Call.Project, ref)
			if err != nil {
				return err
			}
			if current.Version != ref.Version || !matchesMeterReference(d.Call.Model, fact) ||
				ref.DurationMS != 0 && (fact.DurationMS == nil || ref.DurationMS != *fact.DurationMS) ||
				ref.Geometry != nil && (fact.Width == nil || fact.Height == nil ||
					ref.Geometry.Width != int64(*fact.Width) || ref.Geometry.Height != int64(*fact.Height)) {
				return domain.ErrConflict
			}
			facts = append(facts, fact)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	result := make([]operation.ProviderReference, 0, len(facts))
	signer := operationwire.NewProjectMediaSigner(r.Objects)
	for _, fact := range facts {
		signed, err := signer.SignProjectMedia(ctx, fact, 15*time.Minute)
		if err != nil {
			return nil, err
		}
		result = append(result, signed)
	}
	return result, nil
}

func matchesMeterReference(model domain.Model, fact operation.ProjectMediaObject) bool {
	if tariff := model.Price.MediaTariff; tariff != nil && tariff.ArkAudio != nil {
		switch fact.Role {
		case "reference_image":
			return fact.Kind == "image"
		case "reference_audio", "separate_audio":
			return fact.Kind == "audio" && fact.DurationMS != nil && *fact.DurationMS >= 2000 && *fact.DurationMS <= catalog.ArkAudioMaxDurationMS
		case "reference_video", "dubbing_video":
			return fact.Kind == "video" && fact.DurationMS != nil && *fact.DurationMS >= 2000 && *fact.DurationMS <= catalog.ArkAudioMaxDurationMS
		default:
			return false
		}
	}
	if meter := model.VideoMetering; meter != nil {
		switch fact.Role {
		case "reference_video":
			return meter.MaxReferenceSeconds > 0 && fact.Kind == "video" && fact.DurationMS != nil &&
				*fact.DurationMS >= meter.MinReferenceSeconds*1000 && *fact.DurationMS <= meter.MaxReferenceSeconds*1000
		case "reference_audio":
			return meter.MaxReferenceSeconds > 0 && fact.Kind == "audio"
		default:
			return fact.Kind == "image"
		}
	}
	if !model.UsesOutputVideoDuration() {
		return true
	}
	switch fact.Role {
	case "character_image":
		return fact.Kind == "image"
	case "driving_video":
		return fact.Kind == "video" && fact.DurationMS != nil && *fact.DurationMS > 0 &&
			*fact.DurationMS <= (model.Price.MediaTariff.MaxQuantity-1)*1000
	case "driving_audio":
		return fact.Kind == "audio" && fact.DurationMS != nil && *fact.DurationMS > 0 &&
			*fact.DurationMS < model.Price.MediaTariff.MaxQuantity*1000
	default:
		return false
	}
}
