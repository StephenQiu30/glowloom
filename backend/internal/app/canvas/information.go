package canvas

import (
	"context"
	"database/sql"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	billingpg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/adapter/postgres"
	billingapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// DocumentMetadataReader reads the current document and scope from Canvas.
type DocumentMetadataReader interface {
	ReadDocumentMetadata(context.Context, uuid.UUID) (app.DocumentBinding, error)
}

// Information joins Canvas metadata and the Backend-owned accounting view.
type Information struct {
	db     *gorm.DB
	canvas DocumentMetadataReader
}

// NewInformation combines Canvas metadata with settled accounting facts.
func NewInformation(db *gorm.DB, canvas DocumentMetadataReader) *Information {
	return &Information{db: db, canvas: canvas}
}

func (s *Information) Read(ctx context.Context, actor identity.Principal, id uuid.UUID, page, size int) (app.CanvasInformation, error) {
	var out app.CanvasInformation
	if id == uuid.Nil || page < 1 || page > 10000 || size < 1 || size > 100 {
		return out, domain.ErrInvalidCommand
	}
	if s.canvas == nil {
		return out, errors.New("canvas metadata service unavailable")
	}
	document, err := s.canvas.ReadDocumentMetadata(ctx, id)
	if err != nil {
		return out, err
	}
	if document.ScopeID != actor.ScopeID {
		return out, app.ErrNotFound
	}

	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		billing := billingpg.NewScopedStore(tx, func(tx *gorm.DB) billingapp.ProjectAccess {
			return informationBillingAccess{tx: tx}
		})
		facts, err := billing.ReadCanvasUsage(ctx, actor, document.ProjectID, id, page, size)
		if err != nil {
			return err
		}
		var project app.ProjectPresentation
		if err := readProjectPresentation(ctx, tx, document.ProjectID, &project); err != nil {
			return err
		}
		usage := app.CanvasUsage{
			Currency: "CNY", SettledMicros: facts.SettledMicros, TaskCount: facts.TaskCount,
			NextPage: facts.NextPage, Entries: make([]app.CanvasCharge, 0, len(facts.Entries)),
		}
		for _, entry := range facts.Entries {
			usage.Entries = append(usage.Entries, app.CanvasCharge{
				ID: entry.ID, OperationID: entry.OperationID, AmountMicros: entry.AmountMicros, CreatedAt: entry.CreatedAt, ModelKey: entry.ModelKey,
			})
		}
		out = app.CanvasInformation{
			ID: id, ProjectID: document.ProjectID, Revision: app.Revision(document.Revision),
			CreatedAt: document.CreatedAt, UpdatedAt: document.UpdatedAt, OwnerName: project.OwnerName, Usage: usage,
		}
		return nil
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	return out, err
}

type informationBillingAccess struct{ tx *gorm.DB }

func (a informationBillingAccess) AuthorizeBilling(ctx context.Context, actor identity.Principal, project uuid.UUID, write bool) error {
	return mediawire.NewCanvasProjectAccess(a.tx).AuthorizeProject(ctx, actor, project, write)
}
