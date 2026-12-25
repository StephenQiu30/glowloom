package aigateway

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	canvaspg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvasapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operationdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// CanvasBindingReader checks document ownership with the Canvas service.
type CanvasBindingReader interface {
	ReadDocumentBinding(context.Context, uuid.UUID) (canvasapp.Location, error)
}

// freezeCreationSource stores the original node content version alongside the
// source. A later Task read can safely survive an edit or deletion of that node.
func (c Creation) freezeCreationSource(ctx context.Context, tx *gorm.DB, a identity.Principal, project uuid.UUID, in operationhttp.QuoteItemRequest) ([]byte, error) {
	var canvasID, nodeID uuid.UUID
	var revision int64
	switch {
	case in.InputSource != nil && in.Source != nil:
		return nil, domain.ErrInvalid
	case in.InputSource != nil:
		if in.InputSource.Kind == "canvas_input" {
			if err := c.authorizeCanvasRead(ctx, tx, a, project, in.InputSource.CanvasID); err != nil {
				return nil, err
			}
		}
		return canonical(in.InputSource), nil
	case in.Source == nil:
		return canonical(nil), nil
	case !in.Source.Valid() || in.Source.RowID != nil:
		return nil, domain.ErrInvalid
	case in.Source.ShotID != nil:
		// A shot has its own revision and adoption command. It does not replace its board.
		return canonical(in.Source), nil
	default:
		canvasID, nodeID, revision = in.Source.CanvasID, in.Source.NodeID, in.Source.Revision
	}

	if err := c.authorizeCanvasRead(ctx, tx, a, project, canvasID); err != nil {
		return nil, err
	}

	var contentVersion int64
	if reader := c.Runtime.CanvasInputs; reader != nil {
		version, err := reader.NodeVersion(ctx, a.ScopeID, project, canvasID, nodeID, revision)
		if errors.Is(err, promptdomain.ErrInputStale) {
			return nil, domain.ErrConflict
		}
		if err != nil {
			return nil, err
		}
		contentVersion = version
	} else {
		version, found, err := canvaspg.LockOrdinaryQuoteSource(tx, project, canvasID, nodeID, revision)
		if err != nil {
			return nil, err
		}
		if !found {
			return nil, domain.ErrConflict
		}
		contentVersion = version
	}
	version := strconv.FormatInt(contentVersion, 10)
	return canonical(struct {
		*operationdomain.CanvasSource
		Version string `json:"target_content_version"`
	}{in.Source, version}), nil
}

// Canvas visibility follows the owning project's content authority. The canvas ID
// supplied to a project route must identify a live document in that same project.
func (c Creation) authorizeCanvasRead(ctx context.Context, tx *gorm.DB, a identity.Principal, project, canvas uuid.UUID) error {
	access := mediawire.NewCanvasProjectAccess(tx)
	if c.Run != uuid.Nil {
		access = mediawire.NewWorkerCanvasProjectAccess(tx)
	}
	if err := access.AuthorizeProject(ctx, a, project, false); err != nil {
		if errors.Is(err, mediaapp.ErrNotFound) || errors.Is(err, identity.ErrForbidden) || errors.Is(err, identity.ErrSessionInvalid) {
			return domain.ErrForbidden
		}
		return err
	}
	if c.CanvasBindings != nil {
		binding, err := c.CanvasBindings.ReadDocumentBinding(ctx, canvas)
		if errors.Is(err, canvasapp.ErrNotFound) || (err == nil && (binding.ProjectID != project || binding.ScopeID != a.ScopeID)) {
			return domain.ErrForbidden
		}
		return err
	}
	visible, err := canvaspg.HasProjectDocument(tx, project, canvas)
	if err != nil {
		return err
	}
	if !visible {
		return domain.ErrForbidden
	}
	return nil
}

// CanvasOperationPage is a bounded mapping for live canvases. History uses
// the separate newest-first task query and its own cursor.
type CanvasOperationPage struct {
	Items      []pggateway.CanvasOperationNode `json:"items"`
	NextCursor *string                         `json:"next_cursor,omitempty"`
}

func (c Creation) canvasBindingsPage(ctx context.Context, a identity.Principal, project, canvas, node uuid.UUID, token string) (CanvasOperationPage, error) {
	const limit = 200
	var page CanvasOperationPage
	if canvas == uuid.Nil || project == uuid.Nil || (node != uuid.Nil && token != "") {
		return page, domain.ErrInvalid
	}
	if c.CanvasBindings == nil {
		return page, errors.New("canvas binding service unavailable")
	}
	binding, err := httpapi.CursorBinding([]uuid.UUID{a.ID, a.ScopeID, project, canvas, node})
	if err != nil {
		return page, err
	}
	type cursor struct {
		After   uuid.UUID `json:"after"`
		Binding string    `json:"binding"`
	}
	var pos cursor
	if token != "" && (len(token) > 1024 || !httpapi.DecodeCursorToken(token, &pos) || pos.Binding != binding || pos.After == uuid.Nil) {
		return page, domain.ErrInvalid
	}
	err = c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.readScope(ctx, tx, a, a.ScopeID, project, false); err != nil {
			return err
		}
		if err := c.authorizeCanvasRead(ctx, tx, a, project, canvas); err != nil {
			return err
		}
		rows, err := pggateway.CanvasOperationNodes(ctx, tx, a.ScopeID, project, canvas, node, pos.After, limit+1)
		if err != nil {
			return err
		}
		page.Items = rows
		if len(rows) > limit {
			page.Items = rows[:limit]
			page.NextCursor, err = httpapi.EncodeCursorToken(cursor{After: rows[limit-1].NodeID, Binding: binding})
		}
		return err
	})
	return page, err
}

// taskPage restores project or canvas operations in stable newest-first order.
func (c Creation) taskPage(ctx context.Context, a identity.Principal, project, canvas uuid.UUID, limit int, token string) (operationhttp.TaskPageResponse, error) {
	var page operationhttp.TaskPageResponse
	if project == uuid.Nil || limit < 1 || limit > 200 {
		return page, domain.ErrInvalid
	}
	if canvas != uuid.Nil && c.CanvasBindings == nil {
		return page, errors.New("canvas binding service unavailable")
	}
	binding, err := httpapi.CursorBinding([]uuid.UUID{a.ID, a.ScopeID, project, canvas})
	if err != nil {
		return page, err
	}
	type position struct {
		CreatedAt time.Time `json:"created_at"`
		ID        uuid.UUID `json:"id"`
	}
	type cursor struct {
		position
		Binding string `json:"binding"`
	}
	var after cursor
	if token != "" && (len(token) > 1024 || !httpapi.DecodeCursorToken(token, &after) || after.Binding != binding || after.ID == uuid.Nil || after.CreatedAt.IsZero()) {
		return page, domain.ErrInvalid
	}
	var rows []position
	err = c.Runtime.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := c.readScope(ctx, tx, a, a.ScopeID, project, false); err != nil {
			return err
		}
		q := tx.Table("ai.creation").Select("id, created_at").
			Where("project_id=? AND scope_id=?", project, a.ScopeID)
		if canvas != uuid.Nil {
			if err := c.authorizeCanvasRead(ctx, tx, a, project, canvas); err != nil {
				return err
			}
			q = q.Where("source->>'canvas_id'=?", canvas.String())
		}
		if token != "" {
			q = q.Where("(created_at, id) < (?, ?)", after.CreatedAt, after.ID)
		}
		return q.Order("created_at DESC, id DESC").Limit(limit + 1).Scan(&rows).Error
	})
	if err != nil {
		return page, err
	}
	if len(rows) > limit {
		rows = rows[:limit]
		page.NextCursor, err = httpapi.EncodeCursorToken(cursor{position: rows[limit-1], Binding: binding})
		if err != nil {
			return page, err
		}
	}
	ids := make([]uuid.UUID, len(rows))
	for i, row := range rows {
		ids[i] = row.ID
	}
	page.Items, err = c.taskSummaries(ctx, a, project, ids)
	return page, err
}
