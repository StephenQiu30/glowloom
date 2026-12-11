package aigateway

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	op "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func publicationKind(kind mediadomain.Kind) bool {
	return kind == mediadomain.KindImage || kind == mediadomain.KindVideo
}

// PublishHistory freezes only the selected, currently owned formal image/video result.
func (h History) PublishHistory(ctx context.Context, a identity.Principal, key uuid.UUID, in op.HistoryPublicationInput) (op.HistoryPublicationReceipt, error) {
	out := op.HistoryPublicationReceipt{Items: []op.HistoryPublicationResult{}}
	if key == uuid.Nil {
		return out, op.ErrInvalidPublicQuery
	}
	command := uuid.NewSHA1(key, []byte("ai/publication"))
	hash := domain.Digest(canonical(struct {
		Scope uuid.UUID
		Input op.HistoryPublicationInput
	}{a.ScopeID, in}))
	err := h.Creation.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := h.Creation.auth()(ctx, tx, a, a.ScopeID, uuid.Nil, false); err != nil {
			return err
		}
		if err := pggateway.LockProjectCommand(ctx, tx, a.ID, command); err != nil {
			return err
		}
		prior, found, err := pggateway.ReadProjectCommand(ctx, tx, a.ID, command)
		if err != nil {
			return err
		}
		if found {
			if prior.InputHash != hash {
				return op.ErrPublicationConflict
			}
			return json.Unmarshal(prior.Response, &out)
		}
		for _, target := range in.Targets {
			result := op.HistoryPublicationResult{OperationID: target.OperationID, OutputID: target.OutputID, Status: "failed", ErrorCode: "not_publishable"}
			task, err := h.task(ctx, tx, a, target.OperationID)
			if errors.Is(err, op.ErrPublicNotFound) {
				out.Items = append(out.Items, result)
				continue
			}
			if err != nil {
				return err
			}
			if err := h.Creation.auth()(ctx, tx, a, a.ScopeID, task.ProjectID, false); err != nil {
				return err
			}
			var asset uuid.UUID
			for _, output := range task.Outputs {
				if output.ID == target.OutputID && task.Status == "completed" && output.ModerationStatus == "passed" && publicationKind(mediadomain.Kind(output.Kind)) && output.MediaAssetID != nil {
					asset = *output.MediaAssetID
				}
			}
			if asset == uuid.Nil {
				out.Items = append(out.Items, result)
				continue
			}
			output, found, err := pggateway.LockReadyOutput(ctx, tx, task.ID, asset)
			if err != nil {
				return err
			}
			kind := mediadomain.Kind(output.Kind)
			if !found || !publicationKind(kind) {
				out.Items = append(out.Items, result)
				continue
			}
			proof := media.GatewayDeliveryIdentity{ProjectID: task.ProjectID, RequestID: task.ID, AssetID: asset, Kind: kind, SHA256: output.SHA256}
			_, readable, err := pgmedia.NewDeliveryAssets(tx).LockGatewayDeliveryAsset(ctx, proof)
			if err != nil {
				return err
			}
			if !readable {
				out.Items = append(out.Items, result)
				continue
			}
			var prompt *string
			if in.PublishPrompt {
				for _, input := range task.Inputs {
					if input.Role == "prompt" {
						prompt = input.Text
					}
				}
			}
			id, err := pggateway.SavePublication(ctx, tx, pggateway.Publication{
				ID: uuid.New(), ActorID: a.ID, ScopeID: a.ScopeID, ProjectID: task.ProjectID,
				RequestID: task.ID, AssetID: asset, Title: in.Title, Description: in.Description, Prompt: prompt,
			})
			if err != nil {
				return err
			}
			result.Status = "published"
			result.WorkID = &id
			result.URL = "/works/" + id.String()
			result.ErrorCode = ""
			out.Items = append(out.Items, result)
		}
		return pggateway.SaveProjectCommand(ctx, tx, a.ID, command, hash, canonical(out))
	})
	return out, err
}

// FindPublishedWork rechecks current project, physical bytes and moderation before signing.
func (h History) FindPublishedWork(ctx context.Context, id uuid.UUID) (op.PublishedWorkFile, error) {
	var file op.PublishedWorkFile
	err := db.ReadSnapshot(ctx, h.Creation.Runtime.DB, func(tx *gorm.DB) error {
		row, found, err := pggateway.ReadPublishedOutput(ctx, tx, pgworkspace.PublishedWorkProjects(tx), id)
		if err != nil {
			return err
		}
		kind := mediadomain.Kind(row.OutputKind)
		if !found || !publicationKind(kind) {
			return op.ErrPublicNotFound
		}
		proof := media.GatewayDeliveryIdentity{ProjectID: row.ProjectID, RequestID: row.RequestID, AssetID: row.AssetID, Kind: kind, SHA256: row.SHA256}
		asset, readable, err := pgmedia.NewDeliveryAssets(tx).ReadGatewayDeliveryAsset(ctx, proof)
		if err != nil {
			return err
		}
		if !readable {
			return op.ErrPublicNotFound
		}
		work := op.PublishedWork{
			ID: row.ID, Title: row.Title, Description: row.Description, Prompt: row.Prompt,
			Kind: string(asset.Kind), CreatedAt: row.CreatedAt,
		}
		file = op.PublishedWorkFile{
			Work: work, AssetID: row.AssetID, LocationID: asset.Location.ID, Revision: asset.Revision,
			ProfileID: asset.Location.Ref.ProfileID, Bucket: asset.Location.Ref.Bucket, ObjectKey: asset.Location.Ref.Key,
		}
		return nil
	})
	if err != nil {
		return op.PublishedWorkFile{}, err
	}
	return file, nil
}
