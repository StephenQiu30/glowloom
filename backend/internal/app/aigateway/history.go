package aigateway

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	op "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// History projects caller-owned new requests and independent personal metadata.
type History struct{ Creation Creation }

func (h History) readAuthority(ctx context.Context, tx *gorm.DB, a identity.Principal, sid, pid uuid.UUID, admin bool) error {
	if h.Creation.Authorize != nil {
		if err := h.Creation.Authorize(ctx, tx, a, sid, uuid.Nil, admin); err != nil {
			return err
		}
		return readableProjectScope(ctx, tx, a.OrgID, sid, pid)
	}
	return ReadAuthority(ctx, tx, a, sid, pid, admin)
}
func (h History) task(ctx context.Context, tx *gorm.DB, a identity.Principal, id uuid.UUID) (op.TaskDetail, error) {
	project, found, err := pggateway.ReadHistoryProject(ctx, tx, id, a.ScopeID, a.ID)
	if err != nil {
		return op.TaskDetail{}, err
	}
	if !found {
		return op.TaskDetail{}, op.ErrPublicNotFound
	}
	return h.projectTask(ctx, tx, a, project, id)
}

func (h History) projectTask(ctx context.Context, tx *gorm.DB, a identity.Principal, project, id uuid.UUID) (op.TaskDetail, error) {
	runtime := *h.Creation.Runtime
	runtime.DB = tx
	c := h.Creation
	c.Runtime = &runtime
	c.Authorize = h.readAuthority
	return c.readTask(ctx, a, project, id)
}

// ListPersonalHistory retains stable keyset browsing over the rebuilt calls only.
func (h History) ListPersonalHistory(ctx context.Context, a identity.Principal, in op.PersonalHistoryInput) (op.PersonalHistoryPage, error) {
	out := op.PersonalHistoryPage{Items: []op.PersonalHistoryItem{}}
	if err := in.Normalize(); err != nil {
		return out, err
	}
	err := h.Creation.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := h.readAuthority(ctx, tx, a, a.ScopeID, uuid.Nil, false); err != nil {
			return err
		}
		filter := pggateway.PersonalHistoryFilter{AuthorID: in.AuthorID, Source: in.Source,
			Kind: in.Kind, Capability: in.Capability, Search: in.Search, CreatedFrom: in.CreatedFrom,
			CreatedBefore: in.CreatedBefore, Limit: in.Limit, Ascending: in.Order == "asc",
			FavoriteOnly: in.FavoriteOnly, ProcessTypes: in.ProcessTypes, Resolutions: in.Resolutions,
			Ratios: in.Ratios, GenerationModes: in.GenerationModes,
		}
		if in.After != nil {
			filter.CursorTime, filter.CursorID = in.After.CreateTime, in.After.ID
		}
		entries, err := pggateway.ListPersonalHistory(ctx, tx, pgworkspace.HistoryProjectsForScope(tx, a.OrgID, a.ScopeID), pgidentity.AccountDisplayNames(tx), a.ID, a.ScopeID, filter)
		if err != nil {
			return err
		}
		more := len(entries) > in.Limit
		if more {
			entries = entries[:in.Limit]
		}
		for _, entry := range entries {
			task, err := h.projectTask(ctx, tx, a, entry.ProjectID, entry.ID)
			if err != nil {
				return err
			}
			item := op.PersonalHistoryItem{AuthorID: entry.AuthorID, AuthorName: entry.AuthorName, SourceKind: entry.SourceKind, RequestedByMe: task.RequestedByMe, TaskSummary: task.TaskSummary, HistoryRevision: entry.Revision, Outputs: []op.PersonalHistoryOutput{}}
			for _, input := range task.Inputs {
				if input.Role == "prompt" && input.Text != nil {
					r := []rune(*input.Text)
					item.PromptPreview = string(r[:min(240, len(r))])
				}
			}
			for _, output := range task.Outputs {
				ready := task.Status == "completed" && (output.ModerationStatus == "passed" || (output.Kind == "json" && output.ModerationStatus == "skipped" && output.OutputPolicy == "unreviewed_text_v1" && output.Text != nil))
				item.Outputs = append(item.Outputs, op.PersonalHistoryOutput{TaskOutput: output, Favorite: entry.Favorite, MetadataRevision: entry.Revision, ProcessTypes: []string{}, CanDownload: ready && entry.Writable, CanPublish: ready && entry.Writable && task.RequestedByMe && (output.Kind == "image" || output.Kind == "video")})
			}
			out.Items = append(out.Items, item)
		}
		if more && len(out.Items) > 0 {
			last := out.Items[len(out.Items)-1]
			out.Next = &op.TaskCursor{ID: last.ID, CreateTime: last.CreateTime}
		}
		return nil
	})
	return out, err
}

// ApplyPersonalHistoryCommand records a permanent partial-result receipt for one-output MVP metadata.
func (h History) ApplyPersonalHistoryCommand(ctx context.Context, a identity.Principal, key uuid.UUID, in op.PersonalHistoryCommand) (op.PersonalHistoryCommandReceipt, error) {
	out := op.PersonalHistoryCommandReceipt{RequestID: key, Action: in.Action, Results: []op.PersonalHistoryCommandResult{}}
	if err := in.Validate(key); err != nil {
		return out, err
	}
	hash := domain.Digest(canonical(struct {
		Scope uuid.UUID
		Input op.PersonalHistoryCommand
	}{a.ScopeID, in}))
	command := uuid.NewSHA1(key, []byte("ai/history"))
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
				return op.ErrHistoryCommandConflict
			}
			return json.Unmarshal(prior.Response, &out)
		}
		for _, target := range in.Targets {
			result := op.PersonalHistoryCommandResult{OperationID: target.OperationID, OutputID: target.OutputID, Code: "not_found", AffectedOutputIDs: []uuid.UUID{}}
			task, err := h.task(ctx, tx, a, target.OperationID)
			if errors.Is(err, op.ErrPublicNotFound) {
				out.Results = append(out.Results, result)
				continue
			}
			if err != nil {
				return err
			}
			oid := uuid.NewSHA1(task.ID, []byte("output/0"))
			if target.OutputID != nil && (*target.OutputID != oid || len(task.Outputs) == 0) {
				out.Results = append(out.Results, result)
				continue
			}
			meta, err := pggateway.LockHistoryMetadata(ctx, tx, task.ID, a.ID)
			if err != nil {
				return err
			}
			result.Revision = meta.Revision
			if meta.Revision != target.ExpectedRevision || meta.DeletedAt != nil {
				result.Code = "revision_conflict"
				out.Results = append(out.Results, result)
				continue
			}
			var deletion *time.Time
			if in.Action == "delete" {
				now := time.Now()
				deletion = &now
			}
			if err := pggateway.UpdateHistoryMetadata(ctx, tx, task.ID, a.ID, in.Favorited, deletion); err != nil {
				return err
			}
			result.OK = true
			result.Code = "ok"
			result.Revision++
			if len(task.Outputs) > 0 {
				result.AffectedOutputIDs = []uuid.UUID{oid}
			}
			out.Results = append(out.Results, result)
		}
		return pggateway.SaveProjectCommand(ctx, tx, a.ID, command, hash, canonical(out))
	})
	return out, err
}
