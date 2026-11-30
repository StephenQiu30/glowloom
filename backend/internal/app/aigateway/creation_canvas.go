package aigateway

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operationdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// freezeCreationSource stores the original node content version alongside the
// source. A later Task read can safely survive an edit or deletion of that node.
func (c Creation) freezeCreationSource(ctx context.Context, tx *gorm.DB, a identity.Principal, project uuid.UUID, in operationhttp.QuoteItemRequest) ([]byte, error) {
	var canvasID, nodeID uuid.UUID
	var revision int64
	switch {
	case in.InputSource != nil && in.Source != nil:
		return nil, domain.ErrInvalid
	case in.InputSource != nil:
		if in.InputSource.Kind != "canvas_input" {
			return canonical(in.InputSource), nil
		}
		canvasID, nodeID, revision = in.InputSource.CanvasID, in.InputSource.NodeID, in.InputSource.CanvasRevision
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

	var target struct{ Version int64 }
	r := tx.Raw(`SELECT n.content_version AS version FROM canvas.document d
		JOIN canvas.node n ON n.document_id=d.id
		WHERE d.id=? AND d.project_id=? AND d.revision=? AND n.id=? AND n.node_type<>?
		AND NOT d.is_delete AND NOT n.is_delete FOR SHARE OF d,n`,
		canvasID, project, revision, nodeID, canvasdomain.NodeTypeStoryboard).Scan(&target)
	if r.Error != nil {
		return nil, r.Error
	}
	if r.RowsAffected != 1 {
		return nil, domain.ErrConflict
	}
	version := strconv.FormatInt(target.Version, 10)
	if in.InputSource != nil {
		return canonical(struct {
			*promptdomain.InputSource
			Version string `json:"target_content_version"`
		}{in.InputSource, version}), nil
	}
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
	var visible bool
	if err := tx.Raw("SELECT EXISTS(SELECT 1 FROM canvas.document WHERE id=? AND project_id=? AND NOT is_delete)", canvas, project).Row().Scan(&visible); err != nil {
		return err
	}
	if !visible {
		return domain.ErrForbidden
	}
	return nil
}

// canvasTasks restores this canvas's operations in stable newest-first order.
func (c Creation) canvasTasks(ctx context.Context, a identity.Principal, project, canvas uuid.UUID, limit int, token string) (operationhttp.TaskPageResponse, error) {
	var page operationhttp.TaskPageResponse
	if canvas == uuid.Nil || limit < 1 || limit > 200 {
		return page, domain.ErrInvalid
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
		if err := c.auth()(ctx, tx, a, a.ScopeID, project, false); err != nil {
			return err
		}
		if err := c.authorizeCanvasRead(ctx, tx, a, project, canvas); err != nil {
			return err
		}
		q := tx.Table("ai.creation").Select("id, created_at").
			Where("project_id=? AND scope_id=? AND source->>'canvas_id'=?", project, a.ScopeID, canvas.String())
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
