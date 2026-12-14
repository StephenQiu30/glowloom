package prompt

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgprompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/adapter/postgres"
	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// EditorInputs connects saved editor input reads to an existing generation transaction.
type EditorInputs struct {
	store *pgprompt.DraftStore
}

// ProvideEditorInputs binds Prompt reads to the quote, confirmation or recovery transaction.
func ProvideEditorInputs(tx *gorm.DB, subjectSources func(*gorm.DB) promptapp.SubjectSources) *EditorInputs {
	return &EditorInputs{store: ProvideDraftStore(tx, subjectSources)}
}

// WithCanvasInputs uses the owning Canvas service after Backend project authorization.
func WithCanvasInputs(tx *gorm.DB, subjects func(*gorm.DB) promptapp.SubjectSources, inputs promptapp.CanvasInputs) *EditorInputs {
	return &EditorInputs{store: draftStore(tx, subjects, inputs)}
}

// ReadQuoteInput resolves the locked saved input and its result target.
func (e *EditorInputs) ReadQuoteInput(ctx context.Context, actor identity.Principal, project uuid.UUID, source promptdomain.InputSource) (promptapp.InputSnapshot, error) {
	input, err := e.store.ReadQuoteInput(ctx, ActorFromPrincipal(actor), project, source)
	return input, identityError(err)
}

// ReadConfirmationInput revalidates the draft and its references under the caller's locks.
func (e *EditorInputs) ReadConfirmationInput(ctx context.Context, actor identity.Principal, project uuid.UUID, source promptdomain.InputSource) (promptdomain.Draft, error) {
	draft, err := e.store.ReadConfirmationInput(ctx, ActorFromPrincipal(actor), project, source)
	return draft, identityError(err)
}

// AuthorizeInputOwner checks ownership independently of the input's readiness.
func (e *EditorInputs) AuthorizeInputOwner(ctx context.Context, actor identity.Principal, project uuid.UUID, owner promptdomain.InputOwner) error {
	return identityError(e.store.AuthorizeInputOwner(ctx, ActorFromPrincipal(actor), project, owner))
}

// ProvidePreferenceStore binds preferences to the monolith's exact-session checks.
func ProvidePreferenceStore(db *gorm.DB) *pgprompt.Store {
	return pgprompt.NewScopedStore(db, SessionAccess)
}

// QuoteCompiler adapts a Prompt compiler to the monolith's verified principal.
type QuoteCompiler struct {
	compiler *promptapp.Compiler
}

// ProvideQuoteCompiler reads the selected preference in the caller's transaction.
func ProvideQuoteCompiler(tx *gorm.DB) *QuoteCompiler {
	return &QuoteCompiler{compiler: promptapp.NewCompiler(ProvidePreferenceStore(tx))}
}

// Prepare returns the frozen prompt for the authorized quote input.
func (c *QuoteCompiler) Prepare(ctx context.Context, actor identity.Principal, request promptapp.TemplateRequest, runtime promptapp.RuntimeContext) (promptapp.Preparation, error) {
	out, err := c.compiler.Prepare(ctx, ActorFromPrincipal(actor), request, runtime)
	return out, identityError(err)
}
