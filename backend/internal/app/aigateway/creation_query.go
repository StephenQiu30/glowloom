package aigateway

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	operationdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

func submission(row creationRow) (operation.Submission, error) {
	out := operation.Submission{ID: row.ID, OperationID: row.ID, Epoch: row.Epoch, ConfirmKey: row.ConfirmKey, State: row.State}
	var quote operation.CreateFreeQuoteResult
	if json.Unmarshal(row.Source, &out.InputSource) != nil || json.Unmarshal(row.Draft, &out.Draft) != nil || json.Unmarshal(row.Presentation, &quote) != nil {
		return out, domain.ErrInvalid
	}
	out.Quote = &operation.EditorQuote{QuoteDetail: quote.QuoteDetail, CompilerVersion: quote.CompilerVersion, ReferenceMapping: quote.ReferenceMapping, QuoteMicros: quote.QuoteMicros, AvailableMicros: quote.AvailableMicros, FinalPrompt: quote.FinalPrompt, ExpiresAt: quote.ExpiresAt, Confirmable: quote.Confirmable}
	return out, nil
}

// CurrentSubmission recovers editor intent from the rebuilt source slot.
func (c Creation) CurrentSubmission(ctx context.Context, a identity.Principal, p uuid.UUID, owner promptdomain.InputOwner) (operation.SubmissionCurrent, error) {
	var out operation.SubmissionCurrent
	err := c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.auth()(ctx, tx, a, a.ScopeID, p, false); err != nil {
			return err
		}
		if err := promptwire.ProvideEditorInputs(tx, subjectwire.NewPromptSources).AuthorizeInputOwner(ctx, a, p, owner); err != nil {
			return err
		}
		var slot struct {
			Epoch      int64
			CreationID *uuid.UUID
		}
		if err := tx.Raw("SELECT epoch,creation_id FROM ai.creation_slot WHERE actor_id=? AND project_id=? AND owner_key=?", a.ID, p, owner.Key()).Scan(&slot).Error; err != nil {
			return err
		}
		out.Epoch = slot.Epoch
		if slot.CreationID == nil {
			return nil
		}
		row, err := c.row(tx, a, p, *slot.CreationID)
		if err != nil {
			return err
		}
		s, err := submission(row)
		out.Submission = &s
		return err
	})
	return out, err
}

// ResolveSubmission closes a quoted or acknowledged intent; accepted unknown costs stay protected.
func (c Creation) ResolveSubmission(ctx context.Context, a identity.Principal, in operation.SubmissionResolution) (operation.SubmissionCurrent, error) {
	var out operation.SubmissionCurrent
	if in.Key == uuid.Nil || in.Action != "discard_quote" && in.Action != "acknowledge_result" {
		return out, domain.ErrInvalid
	}
	err := c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.auth()(ctx, tx, a, a.ScopeID, in.ProjectID, false); err != nil {
			return err
		}
		if err := tx.Exec("SELECT id FROM ai.creation WHERE id=? FOR UPDATE", in.ID).Error; err != nil {
			return err
		}
		row, err := c.row(tx, a, in.ProjectID, in.ID)
		if err != nil {
			return err
		}
		if row.ActorID != a.ID || row.OwnerKey == nil {
			return domain.ErrForbidden
		}
		var slot struct {
			Epoch      int64
			CreationID *uuid.UUID
		}
		if err := tx.Raw("SELECT epoch,creation_id FROM ai.creation_slot WHERE actor_id=? AND project_id=? AND owner_key=? FOR UPDATE", a.ID, in.ProjectID, *row.OwnerKey).Scan(&slot).Error; err != nil {
			return err
		}
		if row.State == "closed" {
			out.Epoch = slot.Epoch
			return nil
		}
		if slot.Epoch != in.ExpectedEpoch || slot.CreationID == nil || *slot.CreationID != row.ID {
			return operation.ErrSubmissionEpoch
		}
		if row.State == "accepted" && in.Action == "acknowledge_result" {
			record, err := c.store(tx, a).Read(ctx, a.ScopeID, row.ID)
			if err != nil {
				return err
			}
			if record.State != "settled" && record.State != "released" {
				return domain.ErrUnknown
			}
		}
		if row.State == "accepted" && in.Action != "acknowledge_result" {
			return operation.ErrSubmissionAccepted
		}
		if row.State == "quoted" && in.Action != "discard_quote" {
			return domain.ErrConflict
		}
		if err := tx.Exec("UPDATE ai.creation SET state='closed' WHERE id=?", row.ID).Error; err != nil {
			return err
		}
		out.Epoch = slot.Epoch + 1
		return tx.Exec("UPDATE ai.creation_slot SET epoch=?,creation_id=NULL WHERE actor_id=? AND project_id=? AND owner_key=?", out.Epoch, a.ID, in.ProjectID, *row.OwnerKey).Error
	})
	return out, err
}

// Task projects outputs and billing exclusively from the new request/hold/receipt.
func (c Creation) Task(ctx context.Context, a identity.Principal, p, id uuid.UUID) (operation.TaskDetail, error) {
	out := operation.TaskDetail{Inputs: []operation.TaskInput{}, Outputs: []operation.TaskOutput{}, Events: []operation.TaskEvent{}, Params: json.RawMessage(`{}`), OutputCount: 1}
	err := c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.auth()(ctx, tx, a, a.ScopeID, p, false); err != nil {
			return err
		}
		row, err := c.row(tx, a, p, id)
		if err != nil {
			return err
		}
		call, err := c.store(tx, a).LoadQuote(ctx, a.ScopeID, id)
		if err != nil {
			// An expired unconfirmed quote remains readable but cannot buy an execution.
			var q struct{ Contract []byte }
			if e := tx.Raw("SELECT contract FROM ai.quote WHERE id=?", id).Scan(&q).Error; e != nil {
				return e
			}
			if json.Unmarshal(q.Contract, &call) != nil {
				return err
			}
		}
		var quote operation.CreateFreeQuoteResult
		if json.Unmarshal(row.Presentation, &quote) != nil {
			return domain.ErrInvalid
		}
		out.TaskSummary = operation.TaskSummary{ID: id, ProjectID: p, Capability: "text.generate", Mode: "text_to_text", ModelKey: call.Model.Name, ModelName: call.Model.Name, TargetType: "free", Origin: call.Origin, Status: "quoted", QuoteMicros: &quote.QuoteMicros}
		if call.Model.Protocol == "media" {
			var mediaIntent domain.MediaInput
			if json.Unmarshal(call.Raw, &mediaIntent) != nil {
				return domain.ErrInvalid
			}
			out.Capability = mediaIntent.Capability
			out.Mode = mediaIntent.Mode
			out.Params = canonical(mediaIntent.Params)
			for i, ref := range mediaIntent.References {
				id := ref.ID
				out.Inputs = append(out.Inputs, operation.TaskInput{Sequence: int32(i + 1), Role: ref.Role, MediaAssetID: &id})
			}
		}
		out.Params = generationParams(call)
		out.QuoteDetail = quote.QuoteDetail
		out.QuoteExpiresAt = &quote.ExpiresAt
		out.EditorDraft = quote.EditorDraft
		out.EditorCompilerVersion = quote.CompilerVersion
		out.EditorReferenceMapping = quote.ReferenceMapping
		text := quote.FinalPrompt
		out.Inputs = append(out.Inputs, operation.TaskInput{Sequence: 0, Role: "prompt", Text: &text})
		var source struct {
			promptdomain.InputSource
			TargetContentVersion string `json:"target_content_version"`
		}
		if len(row.Source) > 0 {
			if err := json.Unmarshal(row.Source, &source); err != nil {
				return err
			}
		}
		out.TargetContentVersion = source.TargetContentVersion
		if source.Kind == "canvas_input" {
			out.Source = &operationdomain.CanvasSource{CanvasID: source.CanvasID, NodeID: source.NodeID, Revision: source.CanvasRevision}
		} else {
			var canvasSource operationdomain.CanvasSource
			if json.Unmarshal(row.Source, &canvasSource) == nil && canvasSource.Valid() {
				out.Source = &canvasSource
			}
		}
		var created time.Time
		if e := tx.Raw("SELECT created_at FROM ai.creation WHERE id=?", id).Row().Scan(&created); e != nil {
			return e
		}
		out.CreateTime = created
		out.UpdateTime = created
		var n int64
		if err := tx.Raw("SELECT count(*) FROM ai.request WHERE id=?", id).Scan(&n).Error; err != nil {
			return err
		}
		if n == 0 {
			if out.Source != nil && out.Source.ShotID != nil && !time.Now().Before(quote.ExpiresAt) {
				out.Status = operationdomain.StatusExpired
			}
			return nil
		}
		record, err := c.store(tx, a).ReadProjectResult(ctx, a.ScopeID, p, id)
		if err != nil {
			return err
		}
		if call.Model.VideoMetering != nil && record.Receipt != nil && record.Receipt.Usage.IsVideoUsage() {
			var detail map[string]any
			if json.Unmarshal(quote.QuoteDetail, &detail) != nil || detail == nil {
				return domain.ErrInvalid
			}
			detail["actual_tokens"] = record.Receipt.Usage.Output
			out.QuoteDetail = canonical(detail)
		}
		reserved, charged, released := record.Held*100000, record.Charged*100000, record.Released*100000
		out.BillingOutcome = operation.BillingOutcome{ReservedMicros: &reserved, ChargedMicros: &charged, ReleasedMicros: &released, ChargeState: "pending", ProviderSettlementState: "unknown", DeliveryState: "pending", Regenerate: "blocked", Reason: "charge_pending", ReconciliationRequired: true}
		out.Status = "submitted"
		variable := call.MediaEstimate != nil && call.MediaEstimate.Variable
		switch record.State {
		case "unknown":
			out.Status = "unknown"
			if call.Model.VideoMetering != nil && record.Receipt != nil && record.Receipt.PurchasePending {
				out.BillingOutcome.ChargeState = "unknown"
				out.BillingOutcome.Reason = "video_usage_pending"
				out.BillingOutcome.EvidencePresent = true
				if variable {
					return nil
				}
				return projectMediaDelivery(tx, p, id, record, &out)
			}
		case "received":
			out.Status = "succeeded"
			if variable {
				out.BillingOutcome.ReconciliationRequired = false
				out.BillingOutcome.EvidencePresent = record.Receipt != nil
				if record.Receipt != nil && !record.Receipt.PurchasePending {
					micros, err := call.Model.Price.Cost(record.Receipt.Usage)
					if err != nil {
						return err
					}
					charge, err := domain.Credits(micros)
					if err != nil {
						return err
					}
					if charge > record.Held {
						var available int64
						if err := tx.Raw("SELECT available FROM ai.account WHERE scope_id=?", a.ScopeID).Row().Scan(&available); err != nil {
							return err
						}
						if charge-record.Held > available {
							out.BillingOutcome.Reason = "credits_insufficient"
						}
					}
				}
				return nil
			}
			if call.Model.UsesVideoDeliveryMeter() {
				out.BillingOutcome.ReconciliationRequired = false
				out.BillingOutcome.EvidencePresent = record.Receipt != nil
				return projectMediaDelivery(tx, p, id, record, &out)
			}
		case "pending":
			out.Status = "submitted"
		case "released":
			out.Status = "cancelled"
			out.BillingOutcome.ChargeState = "released"
			out.BillingOutcome.ProviderSettlementState = "released"
			out.BillingOutcome.ReconciliationRequired = false
			out.BillingOutcome.Regenerate = "confirm"
			if call.Model.UsesVideoDeliveryMeter() && record.Receipt != nil && record.Receipt.DeliveryFailed {
				out.Status = "failed"
				out.BillingOutcome.DeliveryState = "unrecoverable"
				out.BillingOutcome.ProviderSettlementState = "unknown"
				out.BillingOutcome.EvidencePresent = true
			}
		case "settled":
			out.Status = "completed"
			out.SettledMicros = &charged
			out.BillingOutcome.ChargeState = "settled"
			out.BillingOutcome.ProviderSettlementState = "settled"
			if call.Model.VideoMetering != nil || record.Receipt != nil && record.Receipt.PurchaseEstimated {
				out.BillingOutcome.ProviderSettlementState = "unknown"
			}
			out.BillingOutcome.DeliveryState = "ready"
			out.BillingOutcome.ReconciliationRequired = false
			out.BillingOutcome.Regenerate = "confirm"
			out.BillingOutcome.EvidencePresent = true
			var flags struct {
				ReconciliationOnly bool `json:"reconciliation_only"`
			}
			_ = json.Unmarshal(record.Receipt.Body, &flags)
			if flags.ReconciliationOnly {
				out.Status = "failed"
				out.BillingOutcome.DeliveryState = "unrecoverable"
				return nil
			}
			if call.Model.Protocol == "media" {
				return projectMediaDelivery(tx, p, id, record, &out)
			}
			text, e := resultText(record, call.Model)
			if e != nil {
				out.Status = "failed"
				code := textUnavailableCode(record)
				out.FailureCode = &code
				out.BillingOutcome.Reason = code
				out.BillingOutcome.DeliveryState = "unrecoverable"
				return nil
			}
			preview, truncated := textPreview(text)
			out.Outputs = append(out.Outputs, operation.TaskOutput{ID: uuid.NewSHA1(id, []byte("output/0")), Sequence: 0, Kind: "json", Text: &preview, TextTruncated: truncated, OutputPolicy: "unreviewed_text_v1", ModerationStatus: "skipped", CreateTime: record.Created})
		}
		return nil
	})
	return out, err
}

func projectMediaDelivery(tx *gorm.DB, project, id uuid.UUID, record domain.Record, out *operation.TaskDetail) error {
	out.Status = "ingesting"
	out.BillingOutcome.DeliveryState = "pending"
	var work struct{ Failed bool }
	if err := tx.Raw("SELECT failed_at IS NOT NULL AS failed FROM infra.task_work WHERE kind=? AND business_id=?", pggateway.DeliveryKind, id.String()).Scan(&work).Error; err != nil {
		return err
	}
	if work.Failed {
		out.BillingOutcome.DeliveryState = "recoverable"
		out.Status = "failed"
	}
	var artifacts []struct {
		AssetID       uuid.UUID
		Ordinal       int
		State, SHA256 string
		Kind          mediadomain.Kind
		Summary       []byte
	}
	if err := tx.Raw("SELECT asset_id,ordinal,state,kind,sha256,summary FROM ai.output WHERE request_id=? ORDER BY ordinal", id).Scan(&artifacts).Error; err != nil {
		return err
	}
	expected := 1
	if record.Receipt != nil {
		var result operation.GenerationResult
		if json.Unmarshal(record.Receipt.Body, &result) == nil {
			expected = max(expected, len(result.MediaArtifacts(strings.TrimSuffix(out.Capability, ".generate"))))
		}
	}
	allReady := len(artifacts) == expected
	for _, artifact := range artifacts {
		if len(artifact.Summary) == 0 {
			allReady = false
			continue
		}
		var summary OutputSummary
		if json.Unmarshal(artifact.Summary, &summary) != nil || summary.AssetID != artifact.AssetID ||
			summary.Kind != string(artifact.Kind) || summary.SHA256 != artifact.SHA256 {
			return domain.ErrInvalid
		}
		sequence := artifact.Ordinal - 1
		item := operation.TaskOutput{ID: uuid.NewSHA1(id, []byte("output/"+strconv.Itoa(sequence))),
			Sequence: int32(sequence), Kind: summary.Kind, MediaAssetID: &artifact.AssetID,
			ModerationStatus: "pending", CreateTime: record.Created, Metadata: summary.Metadata}
		if artifact.State == "ready" {
			read := media.GatewayDeliveryIdentity{ProjectID: project, RequestID: id, AssetID: artifact.AssetID, Kind: artifact.Kind, SHA256: artifact.SHA256}
			_, readable, err := pgmedia.NewDeliveryAssets(tx).ReadGatewayDeliveryAsset(tx.Statement.Context, read)
			if err != nil {
				return err
			}
			if !readable {
				allReady = false
				out.BillingOutcome.DeliveryState = "unrecoverable"
				item.ModerationStatus, item.MediaAssetID, item.Metadata = "unavailable", nil, nil
			} else {
				item.ModerationStatus = "passed"
			}
		} else {
			allReady = false
		}
		out.Outputs = append(out.Outputs, item)
		if item.MediaAssetID != nil {
			out.CanvasResults = append(out.CanvasResults, operation.CanvasHistoryResult{AssetID: *item.MediaAssetID, Kind: item.Kind})
		}
	}
	if allReady {
		out.Status = "completed"
		out.BillingOutcome.DeliveryState = "ready"
	}
	return nil
}

// List returns the same new task projection used by direct task queries.
func (c Creation) List(ctx context.Context, a identity.Principal, p uuid.UUID) ([]operation.TaskSummary, error) {
	var ids []uuid.UUID
	err := c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.auth()(ctx, tx, a, a.ScopeID, p, false); err != nil {
			return err
		}
		return tx.Raw("SELECT id FROM ai.creation WHERE project_id=? AND scope_id=? ORDER BY created_at DESC,id DESC LIMIT 100", p, a.ScopeID).Scan(&ids).Error
	})
	if err != nil {
		return nil, err
	}
	return c.taskSummaries(ctx, a, p, ids)
}

// StoryboardCandidates restores the original quotes and tasks for a stable shot.
func (c Creation) StoryboardCandidates(ctx context.Context, a identity.Principal, projectID, canvasID, boardID, shotID uuid.UUID) ([]operation.TaskSummary, error) {
	if projectID == uuid.Nil || canvasID == uuid.Nil || boardID == uuid.Nil || shotID == uuid.Nil {
		return nil, domain.ErrInvalid
	}
	var ids []uuid.UUID
	err := c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.auth()(ctx, tx, a, a.ScopeID, projectID, false); err != nil {
			return err
		}
		return tx.Raw(`SELECT id FROM ai.creation
			WHERE project_id=? AND scope_id=? AND source->>'canvas_id'=? AND source->>'node_id'=? AND source->>'shot_id'=?
			ORDER BY created_at DESC,id DESC`,
			projectID, a.ScopeID, canvasID.String(), boardID.String(), shotID.String()).Scan(&ids).Error
	})
	if err != nil {
		return nil, err
	}
	return c.taskSummaries(ctx, a, projectID, ids)
}

func (c Creation) taskSummaries(ctx context.Context, a identity.Principal, projectID uuid.UUID, ids []uuid.UUID) ([]operation.TaskSummary, error) {
	result := make([]operation.TaskSummary, 0, len(ids))
	for _, id := range ids {
		task, err := c.Task(ctx, a, projectID, id)
		if err != nil {
			return result, err
		}
		result = append(result, task.TaskSummary)
	}
	return result, nil
}
