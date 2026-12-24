package postgres

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// readDeliveryReady checks the complete original result set. Supplier manifests
// define actual outputs; planned output_count is only used for legacy results.
// Non-nil attachedOutputs reuse output and asset facts from the caller's snapshot.
func (s *Store) readDeliveryReady(tx *gorm.DB, projectID, id uuid.UUID, status domain.Status, attachedOutputs []deliveryOutput) (ready, conflict bool, err error) {
	if !status.IsTerminal() {
		return false, false, nil
	}
	var op struct {
		OutputCount                int
		Model, Price               *uuid.UUID
		RequestKey                 string
		Result                     platformdb.JSONB
		ReusedFromID               *uuid.UUID
		InputHash                  string
		QuoteMicros, SettledMicros *int64
		ReuseCompleted             bool
		ManagedBinding             bool
		ProviderCalls              int64
	}
	if err = tx.Table("operation.operation o").
		Select(`o.output_count, o.model_profile_version_id AS model, o.price_rule_version_id AS price, o.provider_request_key AS request_key, p.result, o.reused_from_id, o.input_hash, o.quote_micros, o.settled_micros,
			EXISTS(SELECT 1 FROM operation.provider_binding b WHERE b.operation_id=o.id) AS managed_binding,
			EXISTS(SELECT 1 FROM operation.operation_event e WHERE e.operation_id=o.id AND e.reason='reused_result' AND e.to_status='completed' AND NOT e.is_delete) AS reuse_completed,
			(SELECT count(*) FROM operation.provider_call c WHERE c.operation_id=o.id AND c.project_id=o.project_id AND NOT c.is_delete) AS provider_calls`).
		Joins("LEFT JOIN operation.provider_result p ON p.operation_id = o.id").
		Where("o.id = ? AND o.project_id = ? AND NOT o.is_delete", id, projectID).
		Scan(&op).Error; err != nil {
		return false, false, fmt.Errorf("read original delivery manifest: %w", err)
	}
	var manifest *application.ManagedResult
	expected := op.OutputCount
	if len(op.Result) > 0 {
		manifest = &application.ManagedResult{}
		if json.Unmarshal(op.Result, manifest) != nil || manifest.Validate() != nil || op.Model == nil || op.Price == nil || manifest.Identity != (application.ProviderDispatchIdentity{ProjectID: projectID, OperationID: id, ModelProfileVersionID: *op.Model, PriceRuleVersionID: *op.Price, RequestKey: op.RequestKey, Action: "submit", Attempt: 1}) {
			return false, true, nil
		}
		if manifest.State != application.ManagedResultSucceeded {
			return false, false, nil
		}
		expected = len(manifest.Artifacts)
		if manifest.Text != "" {
			expected = 1
		}
	}
	if expected < 1 {
		return false, false, nil
	}
	outputs := attachedOutputs
	if outputs == nil {
		outputs, err = readDeliveryOutputs(tx, projectID, id)
		if err != nil {
			return false, false, err
		}
	}
	if manifest == nil && op.ReusedFromID != nil {
		if status != domain.StatusCompleted || !op.ReuseCompleted || op.QuoteMicros == nil || *op.QuoteMicros != 0 || op.SettledMicros == nil || *op.SettledMicros != 0 || op.ProviderCalls != 0 {
			return false, true, nil
		}
		ready, err := s.readReusedDeliveryReady(tx, reuseSourceIdentity{ID: id, ProjectID: projectID, SourceID: *op.ReusedFromID, InputHash: op.InputHash, OutputCount: int32(op.OutputCount)}, outputs)
		return ready, !ready, err
	}
	if attachedOutputs == nil {
		if err := s.attachDeliveryAssets(tx, projectID, outputs); err != nil {
			return false, false, err
		}
	}
	if manifest == nil {
		// This immutable binding is written only for managed-cloud execution.
		// A missing manifest cannot turn that task into a legacy planned set;
		// current catalog configuration or creation time is not historical proof.
		if op.ManagedBinding {
			return false, false, nil
		}
		base := 0
		if len(outputs) > 0 {
			base = outputs[0].Sequence
		}
		return validLegacyDelivery(outputs, expected, base, false), false, nil
	}
	if op.ReusedFromID != nil {
		return false, true, nil
	}
	if len(outputs) != expected {
		return false, false, nil
	}
	for index, out := range outputs {
		if out.Sequence != index+1 || out.Deleted || out.Moderation != "passed" {
			return false, false, nil
		}
		if manifest.Text != "" {
			var value struct {
				Text string `json:"text"`
			}
			if out.Kind != "json" || json.Unmarshal(out.Payload, &value) != nil || value.Text != manifest.Text {
				return false, false, nil
			}
			continue
		}
		if out.Kind != domain.OutputKindMedia || out.Asset == nil || !out.Asset.Ready || out.Asset.SourceOperationID == nil || *out.Asset.SourceOperationID != id {
			return false, false, nil
		}
		artifact := manifest.Artifacts[index]
		if out.Asset.Content != (media.ArtifactContent{SizeBytes: artifact.Size, MIMEType: artifact.MIME, SHA256: artifact.SHA256}) {
			return false, false, nil
		}
	}
	return true, false, nil
}

type deliveryOutput struct {
	ID               uuid.UUID
	Sequence         int
	Kind, Moderation string
	Deleted          bool
	Payload          platformdb.JSONB
	AssetID          *uuid.UUID
	Asset            *media.DeliveryAsset `gorm:"-"`
	CreateTime       time.Time
}

func readDeliveryOutputs(tx *gorm.DB, projectID, id uuid.UUID) ([]deliveryOutput, error) {
	outputs := []deliveryOutput{}
	err := tx.Table("operation.operation_output").
		Select(`id, seq_no AS sequence, kind, moderation_status AS moderation, is_delete AS deleted, media_asset_id AS asset_id, create_time,
			CASE WHEN moderation_status IN ('passed','skipped') AND NOT is_delete THEN json_payload END AS payload`).
		Where("operation_id = ? AND project_id = ?", id, projectID).
		Order("seq_no").
		Scan(&outputs).Error
	if err != nil {
		return nil, fmt.Errorf("read original delivery outputs: %w", err)
	}
	return outputs, nil
}

func (s *Store) attachDeliveryAssets(tx *gorm.DB, projectID uuid.UUID, groups ...[]deliveryOutput) error {
	assets := make(map[uuid.UUID]*media.DeliveryAsset)
	for _, outputs := range groups {
		for _, out := range outputs {
			if out.AssetID == nil {
				continue
			}
			if _, known := assets[*out.AssetID]; !known || out.Asset != nil {
				assets[*out.AssetID] = out.Asset
			}
		}
	}
	var ids []uuid.UUID
	for id, asset := range assets {
		if asset == nil {
			ids = append(ids, id)
		}
	}
	read, err := s.readDeliveryAssets(tx, projectID, ids)
	if err != nil {
		return err
	}
	for id, asset := range read {
		assets[id] = &asset
	}
	for _, outputs := range groups {
		for index, out := range outputs {
			if out.AssetID != nil {
				if asset := assets[*out.AssetID]; asset != nil {
					outputs[index].Asset = asset
				} else {
					outputs[index].AssetID = nil
				}
			}
		}
	}
	return nil
}

func (s *Store) readDeliveryAssets(tx *gorm.DB, projectID uuid.UUID, ids []uuid.UUID) (map[uuid.UUID]media.DeliveryAsset, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	reader, err := s.deliveryMedia(tx)
	if err != nil {
		return nil, err
	}
	return reader.ReadDeliveryAssets(tx.Statement.Context, projectID, ids)
}

// Legacy archives accept their established complete zero- or one-based set.
// Reuse only accepts the zero-based set validated by lockReusableSourceOutputs.
// The project-owned output link is authority for historical assets; an absent
// source_operation_id is valid under that established contract.
func validLegacyDelivery(outputs []deliveryOutput, expected, base int, reusable bool) bool {
	if expected < 1 || len(outputs) != expected || (base != 0 && base != 1) || (reusable && base != 0) {
		return false
	}
	for index, out := range outputs {
		if out.Sequence != index+base || out.Deleted || !reusableModeration(out.Moderation) {
			return false
		}
		switch out.Kind {
		case "json":
			if len(out.Payload) == 0 || out.AssetID != nil {
				return false
			}
		case "media":
			if out.Asset == nil || !out.Asset.Reusable || len(out.Payload) != 0 {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// Completion records independent copied outputs. The source's frozen identity
// and exact payload/asset relationship remain evidence, while hiding its history
// or disabling an old catalog does not revoke the completed copy's access.
func (s *Store) readReusedDeliveryReady(tx *gorm.DB, identity reuseSourceIdentity, outputs []deliveryOutput) (bool, error) {
	if identity.ID == identity.SourceID || identity.InputHash == "" || identity.OutputCount < 1 {
		return false, nil
	}
	var source struct{ OutputCount int32 }
	result := tx.Table("operation.operation").
		Select("output_count").
		Where("id = ? AND project_id = ? AND input_hash = ? AND origin <> ? AND status = ?", identity.SourceID, identity.ProjectID, identity.InputHash, "agent", "completed").
		Scan(&source)
	if result.Error != nil {
		return false, fmt.Errorf("read frozen reuse source: %w", result.Error)
	}
	if result.RowsAffected != 1 || source.OutputCount != identity.OutputCount {
		return false, nil
	}
	original, err := readDeliveryOutputs(tx, identity.ProjectID, identity.SourceID)
	if err != nil {
		return false, err
	}
	if err := s.attachDeliveryAssets(tx, identity.ProjectID, outputs, original); err != nil {
		return false, err
	}
	if !validLegacyDelivery(outputs, int(identity.OutputCount), 0, true) || !validLegacyDelivery(original, int(identity.OutputCount), 0, true) {
		return false, nil
	}
	for index, out := range outputs {
		previous := original[index]
		if out.Sequence != previous.Sequence || out.Kind != previous.Kind {
			return false, nil
		}
		if out.Kind == "media" {
			if *out.AssetID != *previous.AssetID {
				return false, nil
			}
		} else if !jsonEqual(out.Payload, previous.Payload) {
			return false, nil
		}
	}
	return true, nil
}
