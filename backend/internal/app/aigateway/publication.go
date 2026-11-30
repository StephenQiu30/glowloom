package aigateway

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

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
		if err := tx.Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", a.ID.String()+command.String()).Error; err != nil {
			return err
		}
		var prior struct {
			InputHash string
			Response  []byte
		}
		q := tx.Raw("SELECT input_hash,response FROM ai.project_command WHERE actor_id=? AND command_key=?", a.ID, command).Scan(&prior)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 1 {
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
			var outputProof struct {
				Kind   mediadomain.Kind
				SHA256 string
			}
			output := tx.Raw(`SELECT kind,sha256 FROM ai.output WHERE request_id=? AND asset_id=? AND state='ready' FOR SHARE`, task.ID, asset).Scan(&outputProof)
			if output.Error != nil {
				return output.Error
			}
			if output.RowsAffected != 1 || !publicationKind(outputProof.Kind) {
				out.Items = append(out.Items, result)
				continue
			}
			proof := media.GatewayDeliveryIdentity{ProjectID: task.ProjectID, RequestID: task.ID, AssetID: asset, Kind: outputProof.Kind, SHA256: outputProof.SHA256}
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
			id := uuid.New()
			if err := tx.Exec("INSERT INTO ai.work(id,actor_id,scope_id,project_id,request_id,asset_id,title,description,prompt) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(actor_id,request_id) DO NOTHING", id, a.ID, a.ScopeID, task.ProjectID, task.ID, asset, in.Title, in.Description, prompt).Error; err != nil {
				return err
			}
			if err := tx.Raw("SELECT id FROM ai.work WHERE actor_id=? AND request_id=?", a.ID, task.ID).Row().Scan(&id); err != nil {
				return err
			}
			result.Status = "published"
			result.WorkID = &id
			result.URL = "/works/" + id.String()
			result.ErrorCode = ""
			out.Items = append(out.Items, result)
		}
		return tx.Exec("INSERT INTO ai.project_command(actor_id,command_key,input_hash,response) VALUES(?,?,?,?::jsonb)", a.ID, command, hash, string(canonical(out))).Error
	})
	return out, err
}

// FindPublishedWork rechecks current project, physical bytes and moderation before signing.
func (h History) FindPublishedWork(ctx context.Context, id uuid.UUID) (op.PublishedWorkFile, error) {
	var file op.PublishedWorkFile
	err := db.ReadSnapshot(ctx, h.Creation.Runtime.DB, func(tx *gorm.DB) error {
		var row struct {
			op.PublishedWork              `gorm:"embedded"`
			ProjectID, RequestID, AssetID uuid.UUID
			OutputKind                    mediadomain.Kind
			SHA256                        string
		}
		q := tx.Raw(`SELECT w.id,w.title,w.description,w.prompt,w.created_at,w.project_id,w.request_id,w.asset_id,o.kind AS output_kind,o.sha256
 FROM ai.work w JOIN workspace.project p ON p.id=w.project_id AND NOT p.is_delete
 JOIN ai.request r ON r.id=w.request_id AND r.project_id=p.id AND r.state='settled'
 JOIN ai.output o ON o.request_id=r.id AND o.asset_id=w.asset_id AND o.state='ready'
 WHERE w.id=?`, id).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || !publicationKind(row.OutputKind) {
			return op.ErrPublicNotFound
		}
		proof := media.GatewayDeliveryIdentity{ProjectID: row.ProjectID, RequestID: row.RequestID, AssetID: row.AssetID, Kind: row.OutputKind, SHA256: row.SHA256}
		asset, readable, err := pgmedia.NewDeliveryAssets(tx).ReadGatewayDeliveryAsset(ctx, proof)
		if err != nil {
			return err
		}
		if !readable {
			return op.ErrPublicNotFound
		}
		row.Kind = string(asset.Kind)
		file = op.PublishedWorkFile{
			Work: row.PublishedWork, AssetID: row.AssetID, LocationID: asset.Location.ID, Revision: asset.Revision,
			ProfileID: asset.Location.Ref.ProfileID, Bucket: asset.Location.Ref.Bucket, ObjectKey: asset.Location.Ref.Key,
		}
		return nil
	})
	if err != nil {
		return op.PublishedWorkFile{}, err
	}
	return file, nil
}
