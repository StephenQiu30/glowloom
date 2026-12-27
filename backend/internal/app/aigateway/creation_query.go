package aigateway

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/provider"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	operationdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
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
		if err := c.editorInputs(tx, a.ScopeID).AuthorizeInputOwner(ctx, a, p, owner); err != nil {
			return err
		}
		slot, err := pggateway.ReadCreationSlot(ctx, tx, a.ID, p, owner.Key(), false)
		if err != nil {
			return err
		}
		out.Epoch = slot.Epoch
		if slot.CreationID == nil {
			return nil
		}
		row, err := pggateway.ReadCreation(ctx, tx, a.ScopeID, p, *slot.CreationID)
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
		if err := pggateway.LockCreation(ctx, tx, in.ID); err != nil {
			return err
		}
		row, err := pggateway.ReadCreation(ctx, tx, a.ScopeID, in.ProjectID, in.ID)
		if err != nil {
			return err
		}
		if row.ActorID != a.ID || row.OwnerKey == nil {
			return domain.ErrForbidden
		}
		slot, err := pggateway.ReadCreationSlot(ctx, tx, a.ID, in.ProjectID, *row.OwnerKey, true)
		if err != nil {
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
		out.Epoch = slot.Epoch + 1
		return pggateway.CloseCreationAndAdvanceSlot(ctx, tx, a.ID, in.ProjectID, row.ID, *row.OwnerKey, out.Epoch)
	})
	return out, err
}

// A provider may bill an unsuccessful generation even though the creator's
// hold was fully returned. Only a receipt or confirmed no-charge closes it.
func providerSettlement(record domain.Record) string {
	r := record.Receipt
	switch {
	case r == nil && record.State == "released":
		return "released"
	case r == nil || r.PurchasePending || r.PurchaseEstimated:
		return "unknown"
	case record.State == "released" && r.PurchaseMicros == 0:
		return "released"
	default:
		return "settled"
	}
}

// Task adds a best-effort diagnostic for the requester only, after closing
// the task transaction. A missing Agent must never hide the original bill.
func (c Creation) Task(ctx context.Context, a identity.Principal, p, id uuid.UUID) (operation.TaskDetail, error) {
	out, err := c.readTask(ctx, a, p, id)
	if err != nil || !out.RequestedByMe || out.Status != "unknown" || out.Capability != "image.generate" ||
		out.BillingOutcome.Reason != "charge_unknown" || c.Runtime.AgentGateway == nil {
		return out, err
	}
	lookup, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	d, readErr := c.store(c.Runtime.DB, a).UnknownImageAttempt(lookup, id)
	if readErr != nil || d.Attempt == uuid.Nil || d.Call.Project != p {
		return out, nil
	}
	code, readErr := c.Runtime.AgentGateway.GetImageFailure(lookup, provider.MediaBinding(d))
	if readErr == nil && code != "" {
		out.FailureCode = &code
	}
	return out, nil
}

// readTask projects outputs and billing exclusively from the request/hold/receipt.
func (c Creation) readTask(ctx context.Context, a identity.Principal, p, id uuid.UUID) (operation.TaskDetail, error) {
	if c.Authorize == nil {
		c.Authorize = ReadAuthority
	}
	out := operation.TaskDetail{Inputs: []operation.TaskInput{}, Outputs: []operation.TaskOutput{}, Events: []operation.TaskEvent{}, Params: json.RawMessage(`{}`), OutputCount: 1}
	err := c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.readScope(ctx, tx, a, a.ScopeID, p, false); err != nil {
			return err
		}
		row, err := pggateway.ReadCreation(ctx, tx, a.ScopeID, p, id)
		if err != nil {
			return err
		}
		call, err := c.store(tx, a).LoadQuote(ctx, a.ScopeID, id)
		if err != nil {
			// An expired unconfirmed quote remains readable but cannot buy an execution.
			raw, readErr := pggateway.ReadStoredQuoteContract(ctx, tx, a.ScopeID, id)
			if readErr != nil {
				return readErr
			}
			if json.Unmarshal(raw, &call) != nil {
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
			// Group generation can return fewer images than requested. Keep
			// the frozen limit separate from the actual delivery manifest.
			if mediaIntent.OutputCount < 0 || mediaIntent.OutputCount > call.Model.MaxMediaOutputs() {
				return domain.ErrInvalid
			}
			out.OutputCount = int32(max(1, mediaIntent.OutputCount))
			out.Capability = mediaIntent.Capability
			out.Mode = mediaIntent.Mode
			out.Params = canonical(mediaIntent.Params)
			for i, ref := range mediaIntent.References {
				id := ref.ID
				out.Inputs = append(out.Inputs, operation.TaskInput{Sequence: int32(i + 1), Role: ref.Role, MediaAssetID: &id, MediaAssetRevision: ref.AssetRevision})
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
		// Peers see task progress but must not all write the same generated
		// content to the shared document. Never expose another actor's ID.
		out.RequestedByMe = row.ActorID == a.ID
		out.TargetContentVersion = source.TargetContentVersion
		if source.Kind == "canvas_input" {
			out.Source = &operationdomain.CanvasSource{CanvasID: source.CanvasID, NodeID: source.NodeID, Revision: source.CanvasRevision}
		} else {
			var canvasSource operationdomain.CanvasSource
			if json.Unmarshal(row.Source, &canvasSource) == nil && canvasSource.Valid() {
				out.Source = &canvasSource
			}
		}
		out.CreateTime = row.CreatedAt
		out.UpdateTime = row.CreatedAt
		hasRequest, err := pggateway.HasRequest(ctx, tx, id)
		if err != nil {
			return err
		}
		if !hasRequest {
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
		reserved, charged, released := record.Held*billingdomain.MicrosPerCredit, record.Charged*billingdomain.MicrosPerCredit, record.Released*billingdomain.MicrosPerCredit
		out.BillingOutcome = operation.BillingOutcome{ReservedMicros: &reserved, ChargedMicros: &charged, ReleasedMicros: &released, ChargeState: "pending", ProviderSettlementState: providerSettlement(record), DeliveryState: "pending", Regenerate: "blocked", Reason: "charge_pending", ReconciliationRequired: true}
		out.Status = "submitted"
		out.Queued = record.Queued
		variable := call.MediaEstimate != nil && call.MediaEstimate.Variable
		switch record.State {
		case "unknown":
			out.Status = "unknown"
			out.BillingOutcome.ChargeState = "unknown"
			out.BillingOutcome.Reason = "charge_unknown"
			if record.Receipt != nil && record.Receipt.PurchasePending && (call.Model.RequiresDelivery() || call.Model.VideoMetering != nil) {
				out.BillingOutcome.Reason = "video_usage_pending"
				if call.Model.Capability == "image.generate" {
					out.BillingOutcome.Reason = "image_usage_pending"
				}
				out.BillingOutcome.EvidencePresent = true
				if variable {
					return nil
				}
				return projectMediaDelivery(ctx, tx, p, id, record, &out)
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
					capture, err := domain.Capture(record.Held, record.Authorized, micros)
					if err != nil {
						return err
					}
					if capture.Extra > 0 {
						_, block, err := pggateway.CreditAvailability(ctx, tx, a.ScopeID, call.Actor, call.Project, call.Run, capture.Extra)
						if err != nil {
							return err
						}
						if block != "" {
							out.BillingOutcome.Reason = block
						}
					}
				}
				return nil
			}
			if call.Model.UsesVideoDeliveryMeter() {
				out.BillingOutcome.ReconciliationRequired = false
				out.BillingOutcome.EvidencePresent = record.Receipt != nil
				return projectMediaDelivery(ctx, tx, p, id, record, &out)
			}
		case "pending":
			out.Status = "submitted"
		case "released":
			out.Status = "cancelled"
			out.BillingOutcome.ChargeState = "released"
			out.BillingOutcome.Reason = "reservation_released"
			out.BillingOutcome.ReconciliationRequired = false
			out.BillingOutcome.Regenerate = "confirm"
			if record.Receipt == nil && record.Charged == 0 && record.Held == record.Released {
				unsent, readErr := pggateway.AllAttemptsNotSent(ctx, tx, id)
				if readErr != nil {
					return readErr
				}
				if unsent {
					out.BillingOutcome.Reason = "not_sent"
					out.BillingOutcome.DeliveryState = "unrecoverable"
				}
			}
			if call.Model.UsesVideoDeliveryMeter() && record.Receipt != nil && record.Receipt.DeliveryFailed {
				out.Status = "failed"
				out.BillingOutcome.DeliveryState = "unrecoverable"
				out.BillingOutcome.EvidencePresent = true
			}
		case "settled":
			if record.Receipt == nil {
				return domain.ErrUnknown
			}
			out.Status = "completed"
			out.SettledMicros = &charged
			out.BillingOutcome.ChargeState = "settled"
			out.BillingOutcome.Reason = "charge_settled"
			if record.Corrected {
				out.BillingOutcome.ChargeState = "refund_confirmed"
				out.BillingOutcome.RefundedMicros = &charged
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
				return projectMediaDelivery(ctx, tx, p, id, record, &out)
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
	if err == nil && !out.RequestedByMe {
		// Shared results never expose another member's draft, prompt or bill.
		out.Inputs = []operation.TaskInput{}
		out.Params = json.RawMessage(`{}`)
		out.EditorDraft, out.EditorReferenceMapping, out.PromptPreparation = nil, nil, nil
		out.EditorCompilerVersion, out.CanvasPromptPreview = "", ""
		out.BillingOutcome = operation.BillingOutcome{}
		out.QuoteDetail, out.QuoteExpiresAt, out.QuoteMicros, out.SettledMicros = nil, nil, nil, nil
		for i := range out.Outputs {
			out.Outputs[i].Metadata = nil
		}
	}
	return out, err
}

func projectMediaDelivery(ctx context.Context, tx *gorm.DB, project, id uuid.UUID, record domain.Record, out *operation.TaskDetail) error {
	out.Status = "ingesting"
	out.BillingOutcome.DeliveryState = "pending"
	failed, err := taskruntime.IsFailed(ctx, tx, pggateway.DeliveryKind, id.String())
	if err != nil {
		return err
	}
	if failed {
		out.BillingOutcome.DeliveryState = "recoverable"
		out.Status = "failed"
	}
	artifacts, err := pggateway.ListDeliveryOutputs(ctx, tx, id)
	if err != nil {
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
			summary.Kind != artifact.Kind || summary.SHA256 != artifact.SHA256 {
			return domain.ErrInvalid
		}
		sequence := artifact.Ordinal - 1
		item := operation.TaskOutput{ID: uuid.NewSHA1(id, []byte("output/"+strconv.Itoa(sequence))),
			Sequence: int32(sequence), Kind: summary.Kind, ModerationStatus: "pending", CreateTime: record.Created}
		if artifact.State == "ready" {
			read := media.GatewayDeliveryIdentity{ProjectID: project, RequestID: id, AssetID: artifact.AssetID, Kind: mediadomain.Kind(artifact.Kind), SHA256: artifact.SHA256}
			asset, readable, err := pgmedia.NewDeliveryAssets(tx).ReadGatewayDeliveryAsset(ctx, read)
			if err != nil {
				return err
			}
			if !readable {
				allReady = false
				out.BillingOutcome.DeliveryState = "unrecoverable"
				item.ModerationStatus = "unavailable"
			} else {
				item.ModerationStatus = "passed"
				item.MediaAssetID = &artifact.AssetID
				item.MediaAssetRevision = asset.Revision
				item.Metadata = summary.Metadata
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
		if err := c.readScope(ctx, tx, a, a.ScopeID, p, false); err != nil {
			return err
		}
		var err error
		ids, err = pggateway.ListRecentCreationIDs(ctx, tx, a.ScopeID, p)
		return err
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
		if err := c.readScope(ctx, tx, a, a.ScopeID, projectID, false); err != nil {
			return err
		}
		var err error
		ids, err = pggateway.ListShotCreationIDs(ctx, tx, a.ScopeID, projectID, canvasID, boardID, shotID)
		return err
	})
	if err != nil {
		return nil, err
	}
	return c.taskSummaries(ctx, a, projectID, ids)
}

func (c Creation) taskSummaries(ctx context.Context, a identity.Principal, projectID uuid.UUID, ids []uuid.UUID) ([]operation.TaskSummary, error) {
	result := make([]operation.TaskSummary, 0, len(ids))
	for _, id := range ids {
		task, err := c.readTask(ctx, a, projectID, id)
		if err != nil {
			return result, err
		}
		result = append(result, task.TaskSummary)
	}
	return result, nil
}
