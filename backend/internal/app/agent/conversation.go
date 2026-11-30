package agent

import (
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	promptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/prompt"
	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
)

// ConversationInputs wires the formal draft, catalog and quote owners for Agent input admission.
func (b *Boundary) ConversationInputs(quotes app.QuoteReader) *app.ConversationInputService {
	drafts := promptwire.ProvideDraftStore(b.db, subjectwire.NewPromptSources)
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
