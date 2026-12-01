package agent

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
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
