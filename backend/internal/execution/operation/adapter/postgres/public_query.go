package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

const publicTaskColumns = `o.id, o.project_id, o.batch_id, o.capability, o.mode,
 COALESCE(m.model_key,'') AS model_key, COALESCE(m.display_name,'') AS model_name,
 COALESCE(o.target_type,'') AS target_type, o.target_id, o.origin, o.status,
 o.quote_micros, o.settled_micros, o.failure_code, (SELECT c.response_summary->>'failure_code' FROM operation.provider_call c
 WHERE o.status IN ('manual','submitting','submitted','unknown','reconciling') AND c.operation_id=o.id AND c.project_id=o.project_id AND c.action='submit' AND c.outcome='unknown' AND NOT c.is_delete ORDER BY c.attempt DESC LIMIT 1) AS submit_failure_code, o.retryable,
 EXISTS(SELECT 1 FROM operation.operation_event AS e WHERE e.operation_id=o.id
   AND e.reason='user_cancel_requested' AND NOT e.is_delete) AS cancel_requested,
 o.create_time, o.update_time, o.started_at, o.finished_at,o.source_context::text AS source_json`
const publicTaskSelect = `SELECT ` + publicTaskColumns
const publicTaskJoin = ` FROM operation.operation AS o
 LEFT JOIN catalog.model_profile_version AS v ON v.id=o.model_profile_version_id
 LEFT JOIN catalog.model_profile AS m ON m.id=v.model_profile_id`

func publicTaskBaseQuery(tx *gorm.DB) *gorm.DB {
	return tx.Table("operation.operation AS o").
		Joins("LEFT JOIN catalog.model_profile_version AS v ON v.id = o.model_profile_version_id").
		Joins("LEFT JOIN catalog.model_profile AS m ON m.id = v.model_profile_id")
}

type publicTaskDetailRow struct {
	Summary               publicTaskRow `gorm:"embedded"`
	Params                string
	OutputCount           int32
	QuoteDetail           string
	QuoteExpiresAt        *time.Time
	ReusedFromID          *uuid.UUID
	PromptPreparationJSON *string
	TargetContentVersion  string
}

type publicTaskRow struct {
	ID, ProjectID                                             uuid.UUID
	BatchID                                                   *uuid.UUID
	Capability, Mode, ModelKey, ModelName, TargetType, Origin string
	TargetID                                                  *uuid.UUID
	Status                                                    domain.Status
	QuoteMicros, SettledMicros                                *int64
	FailureCode, SubmitFailureCode                            *string
	Retryable                                                 *bool
	CancelRequested                                           bool
	CreateTime, UpdateTime                                    time.Time
	StartedAt, FinishedAt                                     *time.Time
	SourceJSON                                                *string
	CanvasPromptPreview                                       string
}

func (r publicTaskRow) summary() (application.TaskSummary, error) {
	if r.FailureCode == nil && r.SubmitFailureCode != nil {
		safe := application.SafeProviderFailureCode(strings.TrimPrefix(*r.SubmitFailureCode, "provider_"), "unknown")
		r.FailureCode = &safe
	}
	item := application.TaskSummary{CanvasPromptPreview: r.CanvasPromptPreview, ID: r.ID, ProjectID: r.ProjectID, BatchID: r.BatchID, Capability: r.Capability, Mode: r.Mode, ModelKey: r.ModelKey, ModelName: r.ModelName, TargetType: r.TargetType, TargetID: r.TargetID, Origin: r.Origin, Status: r.Status, QuoteMicros: r.QuoteMicros, SettledMicros: r.SettledMicros, FailureCode: r.FailureCode, Retryable: r.Retryable, CancelRequested: r.CancelRequested, CreateTime: r.CreateTime, UpdateTime: r.UpdateTime, StartedAt: r.StartedAt, FinishedAt: r.FinishedAt}
	if r.SourceJSON != nil {
		var err error
		item.Source, err = decodeCanvasSource([]byte(*r.SourceJSON))
		if err != nil {
			return application.TaskSummary{}, err
		}
	}
	return item, nil
}

type publicBatchRow struct {
	ID, ProjectID                                         uuid.UUID
	Kind                                                  string
	Status                                                domain.BatchStatus
	TotalCount, SucceededCount, FailedCount, UnknownCount int32
	QuoteTotalMicros                                      int64
	PausedReason                                          *string
	CancelRequestedAt                                     *time.Time
}

func (s *Store) requirePublicProject(tx *gorm.DB, actor identityapp.Principal, projectID uuid.UUID, active bool) error {
	if err := s.requireProject(tx, actor, projectID, active); err != nil {
		return err
	}
	var found int
	r := tx.Table("workspace.project").
		Select("1").
		Where("id = ? AND org_id = ? AND NOT is_delete AND (NOT ? OR status = 'active')", projectID, actor.OrgID, active).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&found)
	if r.Error != nil {
		return fmt.Errorf("check public task project: %w", r.Error)
	}
	if r.RowsAffected != 1 {
		return application.ErrPublicNotFound
	}
	return nil
}

// ListPublicTasks obtains an authorized page in a repeatable snapshot.
func (s *Store) ListPublicTasks(ctx context.Context, actor identityapp.Principal, input application.ListTasksInput) (application.TaskPage, error) {
	page := application.TaskPage{Items: []application.TaskSummary{}}
	if s == nil || s.db == nil {
		return page, ErrUnavailable
	}
	if input.ProjectID == uuid.Nil || input.Limit < 1 || input.Limit > 200 {
		return page, application.ErrInvalidPublicQuery
	}
	err := db.ReadSnapshot(ctx, s.db, func(tx *gorm.DB) error {
		page = application.TaskPage{Items: []application.TaskSummary{}}
		if err := s.requirePublicProject(tx, actor, input.ProjectID, false); err != nil {
			return err
		}
		selection := publicTaskColumns
		if input.CanvasID != nil {
			selection += `, (SELECT left(i.text_value, 240) FROM operation.operation_input i WHERE i.operation_id = o.id AND i.role = 'prompt' AND NOT i.is_delete ORDER BY i.seq_no LIMIT 1) AS canvas_prompt_preview`
		}
		q := publicTaskBaseQuery(tx).
			Select(selection).
			Where("o.project_id = ? AND NOT o.is_delete AND "+agentOwnerPredicate, input.ProjectID, actor.ID).
			Where("(? = '' OR o.status = ?) AND (? = '' OR o.capability = ?) AND (? = '' OR m.model_key = ?) AND (? = '' OR o.origin = ?)",
				input.Status, input.Status, input.Capability, input.Capability, input.ModelKey, input.ModelKey, input.Origin, input.Origin)
		for _, field := range []struct {
			name string
			id   *uuid.UUID
		}{{"canvas_id", input.CanvasID}, {"node_id", input.NodeID}, {"row_id", input.RowID}} {
			if field.id != nil {
				q = q.Where("o.source_context->>'"+field.name+"' = ?", field.id.String())
			}
		}
		// Canvas history lists executions; node/row restoration also needs unconfirmed quotes.
		if input.CanvasID != nil && input.NodeID == nil && input.Status == "" {
			q = q.Where("o.status NOT IN ('draft', 'quoted', 'expired')")
		}
		if input.After != nil {
			q = q.Where("(o.create_time, o.id) < (?, ?)", input.After.CreateTime, input.After.ID)
		}
		var rows []publicTaskRow
		if err := q.Order("o.create_time DESC, o.id DESC").Limit(input.Limit + 1).Scan(&rows).Error; err != nil {
			return fmt.Errorf("read public task page: %w", err)
		}
		for _, row := range rows {
			item, err := row.summary()
			if err != nil {
				return err
			}
			page.Items = append(page.Items, item)
		}
		if len(page.Items) > input.Limit {
			page.Items = page.Items[:input.Limit]
			last := page.Items[len(page.Items)-1]
			page.Next = &application.TaskCursor{ID: last.ID, CreateTime: last.CreateTime}
		}
		if input.CanvasID != nil && len(page.Items) > 0 {
			indexes := make(map[uuid.UUID]int, len(page.Items))
			var ids []uuid.UUID
			for i, item := range page.Items {
				if item.Status == domain.StatusCompleted {
					ids = append(ids, item.ID)
					indexes[item.ID] = i
				}
			}
			if len(ids) > 0 {
				var results []struct {
					OperationID, AssetID uuid.UUID
					Kind                 string
				}
				if err := tx.Table("operation.operation_output AS output").
					Select("output.operation_id, asset.id AS asset_id, asset.kind").
					Joins("JOIN media.media_asset AS asset ON asset.id = output.media_asset_id AND asset.project_id = output.project_id").
					Where("output.operation_id IN ? AND output.project_id = ? AND output.moderation_status = 'passed' AND NOT output.is_delete AND NOT asset.is_delete", ids, input.ProjectID).
					Order("output.operation_id, output.seq_no").
					Scan(&results).Error; err != nil {
					return fmt.Errorf("read canvas results: %w", err)
				}
				for _, result := range results {
					item := &page.Items[indexes[result.OperationID]]
					item.CanvasResults = append(item.CanvasResults, application.CanvasHistoryResult{AssetID: result.AssetID, Kind: result.Kind})
				}
			}
		}
		return nil
	})
	return page, err
}

// ReadPublicTask reads the task and child facts without exposing provider evidence.
func (s *Store) ReadPublicTask(ctx context.Context, actor identityapp.Principal, projectID, operationID uuid.UUID) (application.TaskDetail, error) {
	result := application.TaskDetail{Inputs: []application.TaskInput{}, Outputs: []application.TaskOutput{}, Events: []application.TaskEvent{}}
	if s == nil || s.db == nil {
		return result, ErrUnavailable
	}
	err := db.ReadSnapshot(ctx, s.db, func(tx *gorm.DB) error {
		result = application.TaskDetail{Inputs: []application.TaskInput{}, Outputs: []application.TaskOutput{}, Events: []application.TaskEvent{}}
		if err := s.requirePublicProject(tx, actor, projectID, false); err != nil {
			return err
		}
		var task publicTaskDetailRow
		row := publicTaskBaseQuery(tx).
			Select(publicTaskColumns+`, o.params::text AS params, o.output_count, o.quote_detail::text AS quote_detail, o.quote_expires_at, o.reused_from_id, o.prompt_preparation::text AS prompt_preparation_json, (SELECT ps.target_content_version::text FROM operation.prompt_submission ps WHERE ps.operation_id = o.id AND ps.project_id = o.project_id) AS target_content_version`).
			Where("o.id = ? AND o.project_id = ? AND NOT o.is_delete AND "+agentOwnerPredicate, operationID, projectID, actor.ID).
			Scan(&task)
		if row.Error != nil {
			return fmt.Errorf("read public task: %w", row.Error)
		}
		if row.RowsAffected != 1 {
			return application.ErrPublicNotFound
		}
		var err error
		result.TaskSummary, err = task.Summary.summary()
		if err != nil {
			return err
		}
		result.TargetContentVersion = task.TargetContentVersion
		var editorSnapshot struct{ Snapshot, Quote []byte }
		if err := tx.Table("operation.prompt_submission").
			Select("snapshot, quote").
			Where("operation_id = ? AND project_id = ? AND actor_id = ?", operationID, projectID, actor.ID).
			Scan(&editorSnapshot).Error; err != nil {
			return err
		}
		if len(editorSnapshot.Snapshot) > 0 {
			draft, err := promptdomain.DecodeDraft(editorSnapshot.Snapshot)
			if err != nil {
				return err
			}
			result.EditorDraft = &draft
			var quote application.CreateFreeQuoteResult
			if err := json.Unmarshal(editorSnapshot.Quote, &quote); err != nil {
				return err
			}
			result.EditorCompilerVersion = quote.CompilerVersion
			result.EditorReferenceMapping = quote.ReferenceMapping
		}
		result.Params, result.QuoteDetail = json.RawMessage(task.Params), json.RawMessage(task.QuoteDetail)
		result.OutputCount, result.QuoteExpiresAt, result.ReusedFromID = task.OutputCount, task.QuoteExpiresAt, task.ReusedFromID
		if task.PromptPreparationJSON != nil {
			var preparation domain.PromptPreparation
			if err := json.Unmarshal([]byte(*task.PromptPreparationJSON), &preparation); err != nil || preparation.ValidateFor(result.Capability) != nil {
				return fmt.Errorf("invalid stored prompt preparation")
			}
			result.PromptPreparation = &preparation
		}
		if len(result.Params) == 0 {
			result.Params = json.RawMessage(`{}`)
		}
		if len(result.QuoteDetail) == 0 {
			result.QuoteDetail = json.RawMessage(`{}`)
		}
		if err := tx.Table("operation.operation_input").
			Select("seq_no AS sequence, role, text_value AS text, media_asset_id, mask_asset_id").
			Where("operation_id = ? AND NOT is_delete", operationID).
			Order("seq_no").
			Scan(&result.Inputs).Error; err != nil {
			return fmt.Errorf("read public task inputs: %w", err)
		}
		if result.PromptPreparation != nil {
			if len(result.Inputs) == 0 || result.Inputs[0].Sequence != 0 || result.Inputs[0].Role != "prompt" || result.Inputs[0].Text == nil {
				return fmt.Errorf("missing frozen prepared prompt")
			}
			if quotePromptDigest(*result.Inputs[0].Text) != result.PromptPreparation.ContentSHA256 {
				return fmt.Errorf("frozen prepared prompt digest mismatch")
			}
		}
		outputs, err := readDeliveryOutputs(tx, projectID, operationID)
		if err != nil {
			return err
		}
		if err := s.attachDeliveryAssets(tx, projectID, outputs); err != nil {
			return err
		}
		result.BillingOutcome, err = s.readBillingOutcome(tx, projectID, operationID, result.Status, outputs)
		if err != nil {
			return err
		}
		var terminalDeliveryAllowed bool
		if result.Status.IsTerminal() && result.Status != domain.StatusCompleted {
			terminalDeliveryAllowed, err = originalDeliveryAllowed(tx, projectID, operationID, result.BillingOutcome)
			if err != nil {
				return err
			}
		}
		displayStatus := result.Status
		if terminalDeliveryAllowed {
			displayStatus = domain.StatusCompleted
		}
		for _, row := range outputs {
			// Candidate metadata survives unavailability. Media access endpoints
			// separately authorize the actual bytes.
			if row.Deleted || (row.Kind == domain.OutputKindMedia && row.Asset == nil) {
				continue
			}
			kind := row.Kind
			if kind == domain.OutputKindMedia {
				kind = string(row.Asset.Kind)
			}
			output := application.TaskOutput{ID: row.ID, Sequence: int32(row.Sequence), Kind: kind, MediaAssetID: row.AssetID, ModerationStatus: row.Moderation, CreateTime: row.CreateTime}
			if row.AssetID != nil && row.Asset != nil && row.Asset.Revision > 0 {
				output.MediaAssetRevision = row.Asset.Revision
			}
			output.IncludeReviewedText(result.Capability, displayStatus, json.RawMessage(row.Payload))
			result.Outputs = append(result.Outputs, output)
		}
		if (result.Status == "completed" || terminalDeliveryAllowed && result.BillingOutcome.DeliveryState == "ready") && result.Capability == "audio.generate" && result.Mode == "omni_audio" && slices.ContainsFunc(outputs, func(row deliveryOutput) bool {
			return row.Kind == domain.OutputKindMedia && row.Moderation == "passed" && !row.Deleted
		}) {
			var subtitle struct{ Value []byte }
			if err := tx.Table("operation.provider_result").
				Select("result->'subtitle' AS value").
				Where("operation_id = ?", operationID).
				Scan(&subtitle).Error; err != nil {
				return err
			}
			if len(subtitle.Value) > 0 && string(subtitle.Value) != "null" {
				var value application.AudioSubtitle
				if json.Unmarshal(subtitle.Value, &value) != nil || !value.Valid(240000) {
					return application.ErrProviderCallConflict
				}
				result.AudioSubtitle = &value
			}
		}
		if err := tx.Table("operation.operation_event").
			Select("id, from_status, to_status, reason, create_time").
			Where("operation_id = ? AND NOT is_delete", operationID).
			Order("create_time, id").
			Limit(1000).
			Scan(&result.Events).Error; err != nil {
			return fmt.Errorf("read public task history: %w", err)
		}
		return nil
	})
	return result, err
}

// ReadPublicBatch reads all bounded children within the same authorized snapshot.
func (s *Store) ReadPublicBatch(ctx context.Context, actor identityapp.Principal, projectID, batchID uuid.UUID) (application.BatchDetail, error) {
	result := application.BatchDetail{Items: []application.TaskSummary{}}
	if s == nil || s.db == nil {
		return result, ErrUnavailable
	}
	err := db.ReadSnapshot(ctx, s.db, func(tx *gorm.DB) error {
		result = application.BatchDetail{Items: []application.TaskSummary{}}
		if err := s.requirePublicProject(tx, actor, projectID, false); err != nil {
			return err
		}
		var batch publicBatchRow
		row := tx.Table("operation.batch").
			Select("id, project_id, kind, status, total_count, succeeded_count, failed_count, unknown_count, quote_total_micros, paused_reason, cancel_requested_at").
			Where("id = ? AND project_id = ? AND NOT is_delete", batchID, projectID).
			Scan(&batch)
		if row.Error != nil {
			return fmt.Errorf("read public batch: %w", row.Error)
		}
		if row.RowsAffected != 1 {
			return application.ErrPublicNotFound
		}
		result.ID, result.ProjectID, result.Kind, result.Status = batch.ID, batch.ProjectID, batch.Kind, batch.Status
		result.TotalCount, result.SucceededCount, result.FailedCount, result.UnknownCount = batch.TotalCount, batch.SucceededCount, batch.FailedCount, batch.UnknownCount
		result.QuoteTotalMicros, result.PausedReason, result.CancelRequestedAt = batch.QuoteTotalMicros, batch.PausedReason, batch.CancelRequestedAt
		var rows []publicTaskRow
		if err := publicTaskBaseQuery(tx).
			Select(publicTaskColumns).
			Where("o.batch_id = ? AND o.project_id = ? AND NOT o.is_delete", batchID, projectID).
			Order("o.create_time, o.id").
			Limit(301).
			Scan(&rows).Error; err != nil {
			return fmt.Errorf("read public batch items: %w", err)
		}
		for _, row := range rows {
			item, err := row.summary()
			if err != nil {
				return err
			}
			result.Items = append(result.Items, item)
		}
		if len(result.Items) > 300 {
			return fmt.Errorf("public batch exceeds bound")
		}
		return nil
	})
	return result, err
}

var _ application.PublicQueryStore = (*Store)(nil)
