package agent

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/domain"
	gatewaypg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
)

// ConversationInputs wires the formal draft, catalog and quote owners for Agent input admission.
func (b *Boundary) ConversationInputs(quotes app.QuoteReader) *app.ConversationInputService {
	drafts := promptwire.ProvideDraftStore(b.db, subjectwire.NewPromptSources)
	if quotes != nil {
		quotes = currentEvidenceQuotes{source: quotes, boundary: b}
	}
	return app.NewConversationInputService(conversationPromptSource{store: drafts}, aigateway.Catalog{DB: b.db}, quotes)
}

// ConversationHistory wires current draft source authority for historical conversation reads.
func (b *Boundary) ConversationHistory() *app.ConversationHistory {
	drafts := promptwire.ProvideDraftStore(b.db, subjectwire.NewPromptSources)
	return app.NewConversationHistory(conversationPromptSource{store: drafts})
}

// HistoryProjects rechecks the exact login and membership once for a page,
// then reads the same project states as the individual content authorizer.
func (b *Boundary) HistoryProjects(ctx context.Context, actor identity.Principal, ids []uuid.UUID) (map[uuid.UUID]app.HistoryProject, error) {
	result := make(map[uuid.UUID]app.HistoryProject, len(ids))
	err := b.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		scope, err := scopewire.ProvideRequestScopeAccess(tx).Resolve(ctx, actor, actor.ScopeID, false)
		if err != nil {
			return businessError(err)
		}
		if scope.ID != actor.ScopeID || scope.PhysicalScopeID != actor.OrgID {
			return domain.ErrNotFound
		}
		rows, err := pgworkspace.ReadHistoryProjects(ctx, tx, actor.OrgID, scope.ID, ids)
		if err != nil {
			return businessError(err)
		}
		for _, row := range rows {
			result[row.ID] = app.HistoryProject{IndependentMedia: row.IndependentMedia, IndependentCanvas: row.IndependentCanvas, Writable: !scope.ReadOnly && row.Status == workspace.ProjectStatusActive}
		}
		return nil
	})
	return result, err
}

// ConversationOperation resolves a direct task without accepting user-provided
// timestamps, titles, creation types or alternative ownership.
func (b *Boundary) ConversationOperation(ctx context.Context, scope domain.Scope, id uuid.UUID) (app.ConversationOperation, error) {
	row, ok, err := gatewaypg.ReadAcceptedCreation(ctx, b.db, scope.ScopeID, scope.ActorID, scope.ProjectID, id)
	if err != nil {
		return app.ConversationOperation{}, err
	}
	if !ok {
		return app.ConversationOperation{}, domain.ErrNotFound
	}
	kind, _, _ := strings.Cut(row.Capability, ".")
	switch kind {
	case "video":
		if row.Mode == "avatar" || row.Mode == "motion" {
			kind = row.Mode
		}
	case "audio":
		if row.Mode == "music_song" || row.Mode == "music_instrumental" {
			kind = "music"
		}
	case "image":
	default:
		return app.ConversationOperation{}, domain.ErrInvalid
	}
	title := strings.Join(strings.Fields(row.FirstLine), " ")
	if title == "" {
		title = map[string]string{"image": "图片生成", "video": "视频生成", "audio": "音频生成", "music": "音乐生成", "avatar": "数字人", "motion": "动作模仿"}[kind]
	}
	return app.ConversationOperation{AcceptedAt: row.AcceptedAt, CreationType: kind, Title: title}, nil
}

// ConversationOperationsSettled checks that all linked tasks are settled before archiving a session.
func (b *Boundary) ConversationOperationsSettled(ctx context.Context, scope domain.Scope, ids []uuid.UUID) (bool, error) {
	return gatewaypg.ConversationOperationsSettled(ctx, b.db, scope.ScopeID, scope.ActorID, scope.ProjectID, ids)
}

// ConversationSources supplies read authority without replaying an accepted input.
func (b *Boundary) ConversationSources() app.ConversationSourceReader {
	return conversationPromptSource{store: promptwire.ProvideDraftStore(b.db, subjectwire.NewPromptSources)}
}

// RunEvidenceCurrent rechecks the private session's captured sources at delivery.
func (b *Boundary) RunEvidenceCurrent(ctx context.Context, s domain.Scope, session, run uuid.UUID) (bool, error) {
	return evidencepg.RunContextCurrent(b.db.WithContext(ctx), s.ActorID, s.OrgID, s.ScopeID, s.ProjectID, session, run)
}

type currentEvidenceQuotes struct {
	source   app.QuoteReader
	boundary *Boundary
}

func (q currentEvidenceQuotes) ReadConversationQuote(ctx context.Context, a identity.Principal, project, session uuid.UUID, ref app.QuoteRef) (app.ConversationQuote, error) {
	quoted, err := q.source.ReadConversationQuote(ctx, a, project, session, ref)
	if err != nil {
		return app.ConversationQuote{}, err
	}
	err = q.boundary.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		access, err := scopewire.ProvideProjectContentAccess(tx).Authorize(ctx, a, project, false)
		if err != nil {
			return err
		}
		current, err := evidencepg.RunContextCurrent(tx, a.ID, a.OrgID, access.OwnerScopeID, project, session, ref.RunID)
		if err != nil {
			return err
		}
		if !current {
			return domain.ErrNotFound
		}
		return nil
	})
	if err != nil {
		return app.ConversationQuote{}, err
	}
	return quoted, nil
}
