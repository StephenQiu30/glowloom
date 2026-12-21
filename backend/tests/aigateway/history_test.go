package aigateway_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediaflow "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/workflow"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	op "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

func TestRebuiltHistoryReadsNewCallsAndPersonalMetadataWithoutMoneyMutations(t *testing.T) {
	db, _, m, a := fixture(t)
	pid := entrypointProject(t, db, a)
	entrypointSession(t, db, a)
	runtime := &aigateway.Runtime{DB: db, Provider: providerFunc(func(_ context.Context, d application.Dispatch, _ func(json.RawMessage) error) (domain.Receipt, error) {
		u := domain.Usage{Input: 10, Output: 1}
		cost, err := d.Route.Purchase.Cost(u)
		require.NoError(t, err)
		return domain.Receipt{Body: json.RawMessage(`{"choices":[{"message":{"content":"new output"},"finish_reason":"stop"}]}`), Usage: u, PurchaseMicros: cost}, nil
	})}
	c := aigateway.Creation{Runtime: runtime, Authorize: fixtureAuthority}
	history := aigateway.History{Creation: c}
	quote, err := c.Quote(t.Context(), a, pid, "history", operationhttp.QuoteItemRequest{ModelKey: m.Name, Capability: "text.generate", Mode: "text_to_text", Prompt: "literal %_ prompt", Params: json.RawMessage(`{"max_tokens":100}`), OutputCount: 1})
	require.NoError(t, err)
	_, err = c.Confirm(t.Context(), a, pid, quote.OperationID, "confirmed")
	require.NoError(t, err)
	_, err = c.Execute(t.Context(), taskruntime.Job{BusinessID: quote.OperationID.String()})
	require.NoError(t, err)
	query := op.PersonalHistoryInput{Search: "%_", Kind: "document"}
	page, err := history.ListPersonalHistory(t.Context(), a, query)
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Len(t, page.Items[0].Outputs, 1)
	require.True(t, page.Items[0].Outputs[0].CanDownload)
	require.False(t, page.Items[0].Outputs[0].CanPublish)
	output := page.Items[0].Outputs[0].ID
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		return aigateway.Authority(t.Context(), tx, a, a.ScopeID, pid, false)
	}))
	require.NoError(t, db.Exec("UPDATE workspace.project SET status='archived' WHERE id=?", pid).Error)
	archived, err := history.ListPersonalHistory(t.Context(), a, query)
	require.NoError(t, err)
	require.Len(t, archived.Items, 1)
	require.Equal(t, quote.OperationID, archived.Items[0].ID)
	require.ErrorIs(t, db.Transaction(func(tx *gorm.DB) error {
		return aigateway.Authority(t.Context(), tx, a, a.ScopeID, pid, false)
	}), domain.ErrForbidden)
	require.NoError(t, db.Exec("UPDATE workspace.project SET status='active' WHERE id=?", pid).Error)
	favorite := true
	key := uuid.New()
	in := op.PersonalHistoryCommand{Action: "favorite", Favorited: &favorite, Targets: []op.PersonalHistoryTarget{{OperationID: quote.OperationID, OutputID: &output, ExpectedRevision: 0}}}
	first, err := history.ApplyPersonalHistoryCommand(t.Context(), a, key, in)
	require.NoError(t, err)
	require.True(t, first.Results[0].OK)
	replay, err := history.ApplyPersonalHistoryCommand(t.Context(), a, key, in)
	require.NoError(t, err)
	require.Equal(t, first, replay)
	query.FavoriteOnly = true
	page, err = history.ListPersonalHistory(t.Context(), a, query)
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.True(t, page.Items[0].Outputs[0].Favorite)
	stale, err := history.ApplyPersonalHistoryCommand(t.Context(), a, uuid.New(), in)
	require.NoError(t, err)
	require.False(t, stale.Results[0].OK)
	require.Equal(t, "revision_conflict", stale.Results[0].Code)
	_, err = history.ApplyPersonalHistoryCommand(t.Context(), a, uuid.New(), op.PersonalHistoryCommand{Action: "delete", Targets: []op.PersonalHistoryTarget{{OperationID: quote.OperationID, ExpectedRevision: 1}}})
	require.NoError(t, err)
	page, err = history.ListPersonalHistory(t.Context(), a, op.PersonalHistoryInput{})
	require.NoError(t, err)
	require.Empty(t, page.Items)
	var settled, held int64
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.money_event WHERE request_id=? AND kind='settle'", quote.OperationID).Scan(&settled).Error)
	require.EqualValues(t, 1, settled)
	require.NoError(t, db.Raw("SELECT held FROM ai.account WHERE scope_id=?", a.ScopeID).Scan(&held).Error)
	require.Zero(t, held)
	_, _, _, other := fixture(t)
	page, err = history.ListPersonalHistory(t.Context(), other, op.PersonalHistoryInput{})
	require.NoError(t, err)
	require.Empty(t, page.Items)
}

// A frozen creation quote belongs to the entry point and run which presented it.
func TestAgentQuoteConfirmationRequiresOriginalRun(t *testing.T) {
	db, _, model, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	public := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db, Provider: providerFunc(textProvider)}, Authorize: fixtureAuthority}
	creator := public
	creator.Run, creator.Origin = uuid.New(), "agent_creation"
	item := entrypointTextInput(model)
	batch, err := creator.BatchQuote(t.Context(), actor, project, uuid.NewString(), []operationhttp.QuoteItemRequest{item, item})
	require.NoError(t, err)
	require.Len(t, batch.Items, 2)
	ids := []uuid.UUID{*batch.Items[0].OperationID, *batch.Items[1].OperationID}
	other := creator
	other.Run = uuid.New()
	for _, caller := range []aigateway.Creation{public, other} {
		_, err = caller.Confirm(t.Context(), actor, project, ids[0], uuid.NewString())
		require.ErrorIs(t, err, domain.ErrForbidden)
		for _, excluded := range [][]uuid.UUID{nil, ids} {
			_, err = caller.ConfirmBatch(t.Context(), actor, project, *batch.BatchID, uuid.NewString(), excluded)
			require.ErrorIs(t, err, domain.ErrForbidden)
		}
	}
	var count int64
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE id IN ?", ids).Scan(&count).Error)
	require.Zero(t, count)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.batch_decision WHERE batch_id=?", *batch.BatchID).Scan(&count).Error)
	require.Zero(t, count)
}

func TestBatchConfirmationSelectionIsImmutableAndInsufficientFundsRollBackAllChildren(t *testing.T) {
	for _, balance := range []int64{1, 100} {
		t.Run(map[int64]string{1: "rollback", 100: "selection"}[balance], func(t *testing.T) {
			db, _, m, a := fixture(t, balance)
			pid := uuid.New()
			require.NoError(t, db.Exec(`INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,name,aspect_ratio,style_type) VALUES(?,?,?,?,'Batch','16:9','realistic')`, pid, a.OrgID, a.ID, a.ScopeID).Error)
			c := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db, Provider: providerFunc(func(context.Context, application.Dispatch, func(json.RawMessage) error) (domain.Receipt, error) {
				t.Fatal("quotes must not call provider")
				return domain.Receipt{}, nil
			})}, Authorize: fixtureAuthority}
			item := operationhttp.QuoteItemRequest{ModelKey: m.Name, Mode: "text_to_text", Prompt: "batch", Params: json.RawMessage(`{"max_tokens":100}`), OutputCount: 1}
			batch, err := c.BatchQuote(t.Context(), a, pid, "batch", []operationhttp.QuoteItemRequest{item, item, item})
			require.NoError(t, err)
			var exclude []uuid.UUID
			if balance > 1 {
				exclude = []uuid.UUID{*batch.Items[2].OperationID}
			}
			response, err := c.ConfirmBatch(t.Context(), a, pid, *batch.BatchID, "decision", exclude)
			var count int64
			if balance == 1 {
				require.ErrorIs(t, err, domain.ErrFunds)
				require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE scope_id=?", a.ScopeID).Scan(&count).Error)
				require.Zero(t, count)
				return
			}
			require.NoError(t, err)
			again, err := c.ConfirmBatch(t.Context(), a, pid, *batch.BatchID, "decision", exclude)
			require.NoError(t, err)
			require.JSONEq(t, string(response), string(again))
			_, err = c.ConfirmBatch(t.Context(), a, pid, *batch.BatchID, "decision", nil)
			require.ErrorIs(t, err, domain.ErrConflict)
			_, err = c.ConfirmBatch(t.Context(), a, pid, *batch.BatchID, "different", exclude)
			require.ErrorIs(t, err, domain.ErrConflict)
			require.NoError(t, db.Raw("SELECT count(*) FROM ai.request WHERE scope_id=?", a.ScopeID).Scan(&count).Error)
			require.EqualValues(t, 2, count)
		})
	}
}

func TestMediaTaskRetainsQuotedOutputLimit(t *testing.T) {
	db, store, _, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	const adapter, upstream = "volcengine_ark", "doubao-seedream-5-0-pro-260628"
	d := mediaDispatch(t, adapter, "image.generate", "text2image", upstream)
	m := d.Call.Model
	m.Name, m.PurchaseCap = "group-"+uuid.NewString(), 10_000_000
	m.Price.Request = 0
	m.Price.Source = &domain.PriceSource{Adapter: adapter, Upstream: upstream}
	m.Price.MediaTariff = &domain.MediaTariff{Meter: domain.ArkImagePixels, MaxQuantity: 8,
		Image: &domain.ImagePixelTariff{GroupMax: 4, Tiers: []domain.ImagePixelTier{{UnitPrice: "0.30"}}, ReferenceUnitPrice: "0.02"}}
	m.Parameters = map[string]domain.Parameter{"size": {Type: "string", Default: json.RawMessage(`"1K"`)}}
	require.NoError(t, store.PublishModel(t.Context(), m))
	c := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db}}
	q, err := c.Quote(t.Context(), actor, project, "group", operationhttp.QuoteItemRequest{
		ModelKey: m.Name, Capability: m.Capability, Mode: "text2image", Prompt: "group", Params: json.RawMessage(`{"size":"1K"}`), OutputCount: 3,
	})
	require.NoError(t, err)
	detail, err := c.Task(t.Context(), actor, project, q.OperationID)
	require.NoError(t, err)
	require.EqualValues(t, 3, detail.OutputCount)
	require.Empty(t, detail.Outputs)
}

func TestRebuiltMediaHistoryPublicationAndSubjectPickerUseFormalNewOutput(t *testing.T) {
	db, store, _, a := fixture(t)
	pid := entrypointProject(t, db, a)
	entrypointSession(t, db, a)
	m := mediaModel(t, store, "image.generate", "provider_success_v1")
	body := pngBytes(t)
	objects := &durableBytes{t: t, db: db, routes: pgmedia.NewStorageRoutes(db), files: map[string][]byte{}}
	runtime := &aigateway.Runtime{DB: db, Objects: fixtureMediaStorage(t, db), MediaArchive: mediaapp.NewGeneratedOutputArchiver(objects.routes, objects, mediaflow.FFProber{}, mediaflow.FFRenderer{})}
	runtime.Provider = providerFunc(func(_ context.Context, d application.Dispatch, _ func(json.RawMessage) error) (domain.Receipt, error) {
		cost, err := d.Route.Purchase.Cost(domain.Usage{})
		require.NoError(t, err)
		raw, _ := json.Marshal(op.GenerationResult{Outcome: op.ProviderOutcomeCompleted, State: op.ProviderTaskSucceeded, TaskID: "published-source", Images: []op.GeneratedImage{{Bytes: body, MediaType: "image/png"}}})
		return domain.Receipt{Body: raw, PurchaseMicros: cost}, nil
	})
	c := aigateway.Creation{Runtime: runtime}
	q, err := c.Quote(t.Context(), a, pid, "publication", operationhttp.QuoteItemRequest{ModelKey: m.Name, Capability: m.Capability, Mode: "text2image", Prompt: "private prompt", Params: json.RawMessage(`{}`), OutputCount: 1})
	require.NoError(t, err)
	_, err = c.Confirm(t.Context(), a, pid, q.OperationID, "confirm")
	require.NoError(t, err)
	_, err = c.Execute(t.Context(), taskruntime.Job{BusinessID: q.OperationID.String()})
	require.NoError(t, err)
	require.NoError(t, runtime.Deliver(t.Context(), q.OperationID))
	task, err := c.Task(t.Context(), a, pid, q.OperationID)
	require.NoError(t, err)
	require.Len(t, task.Outputs, 1)
	h := aigateway.History{Creation: c}
	pendingModel := mediaModel(t, store, "image.generate", "")
	pending, err := c.Quote(t.Context(), a, pid, "pending-history", operationhttp.QuoteItemRequest{ModelKey: pendingModel.Name, Capability: pendingModel.Capability, Mode: "text2image", Prompt: "pending history fixture", Params: json.RawMessage(`{}`), OutputCount: 1})
	require.NoError(t, err)
	_, err = c.Confirm(t.Context(), a, pid, pending.OperationID, "confirm-pending-history")
	require.NoError(t, err)
	_, err = c.Execute(t.Context(), taskruntime.Job{BusinessID: pending.OperationID.String()})
	require.NoError(t, err)
	require.NoError(t, runtime.Deliver(t.Context(), pending.OperationID))
	history, err := h.ListPersonalHistory(t.Context(), a, op.PersonalHistoryInput{Kind: "image", Search: "pending history fixture"})
	require.NoError(t, err)
	require.Len(t, history.Items, 1)
	require.Len(t, history.Items[0].Outputs, 1)
	candidate := history.Items[0].Outputs[0]
	require.NotEqual(t, uuid.Nil, candidate.ID)
	require.Equal(t, "pending", candidate.ModerationStatus)
	require.Nil(t, candidate.MediaAssetID)
	require.False(t, candidate.CanDownload)
	require.False(t, candidate.CanPublish)
	pendingTask, err := c.Task(t.Context(), a, pid, pending.OperationID)
	require.NoError(t, err)
	require.Empty(t, pendingTask.CanvasResults)

	key := uuid.New()
	input := op.HistoryPublicationInput{Title: "明确公开的结果", Targets: []op.HistoryPublicationTarget{{OperationID: q.OperationID, OutputID: task.Outputs[0].ID}}}
	asset := *task.Outputs[0].MediaAssetID
	var location uuid.UUID
	require.NoError(t, db.Raw("SELECT object_location_id FROM media.media_asset WHERE id=?", asset).Row().Scan(&location))
	require.NoError(t, db.Exec("UPDATE media.object_location SET state='unknown' WHERE id=?", location).Error)
	unreadable, err := c.Task(t.Context(), a, pid, q.OperationID)
	require.NoError(t, err)
	require.Len(t, unreadable.Outputs, 1)
	if unreadable.BillingOutcome.DeliveryState != "unrecoverable" || unreadable.Outputs[0].MediaAssetID != nil {
		t.Error("task exposed an unreadable published candidate")
	}
	rejected, err := op.NewHistoryPublisher(h).Publish(t.Context(), a, uuid.New(), input)
	require.NoError(t, err)
	require.Len(t, rejected.Items, 1)
	if rejected.Items[0].Status != "failed" || rejected.Items[0].ErrorCode != "not_publishable" {
		t.Error("publish accepted an unreadable asset")
	}
	require.NoError(t, db.Exec("UPDATE media.object_location SET state='present' WHERE id=?", location).Error)
	var published op.HistoryPublicationReceipt
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL ROLE glowloom_app").Error; err != nil {
			return err
		}
		runtime := *h.Creation.Runtime
		runtime.DB = tx
		scoped := h
		scoped.Creation.Runtime = &runtime
		var err error
		published, err = op.NewHistoryPublisher(scoped).Publish(t.Context(), a, key, input)
		return err
	}))
	require.Equal(t, "published", published.Items[0].Status)
	replay, err := op.NewHistoryPublisher(h).Publish(t.Context(), a, key, input)
	require.NoError(t, err)
	require.Equal(t, published, replay)
	republished, err := op.NewHistoryPublisher(h).Publish(t.Context(), a, uuid.New(), input)
	require.NoError(t, err)
	require.Equal(t, published.Items, republished.Items)
	file, err := h.FindPublishedWork(t.Context(), *published.Items[0].WorkID)
	require.NoError(t, err)
	require.Nil(t, file.Work.Prompt)
	require.Equal(t, *task.Outputs[0].MediaAssetID, file.AssetID)
	require.NotEqual(t, uuid.Nil, file.LocationID)
	require.NoError(t, db.Exec("UPDATE media.object_location SET state='unknown' WHERE id=?", location).Error)
	_, err = h.FindPublishedWork(t.Context(), *published.Items[0].WorkID)
	require.ErrorIs(t, err, op.ErrPublicNotFound)
	require.NoError(t, db.Exec("UPDATE media.object_location SET state='accepted' WHERE id=?", location).Error)
	var digest string
	require.NoError(t, db.Raw("SELECT sha256 FROM ai.output WHERE request_id=?", q.OperationID).Row().Scan(&digest))
	require.NoError(t, db.Exec("UPDATE media.media_asset SET sha256=repeat('e',64) WHERE id=?", asset).Error)
	mismatched, err := c.Task(t.Context(), a, pid, q.OperationID)
	require.NoError(t, err)
	require.Len(t, mismatched.Outputs, 1)
	require.Equal(t, "unrecoverable", mismatched.BillingOutcome.DeliveryState)
	require.Nil(t, mismatched.Outputs[0].MediaAssetID)
	rejected, err = op.NewHistoryPublisher(h).Publish(t.Context(), a, uuid.New(), input)
	require.NoError(t, err)
	require.Len(t, rejected.Items, 1)
	require.Equal(t, "not_publishable", rejected.Items[0].ErrorCode)
	_, err = h.FindPublishedWork(t.Context(), *published.Items[0].WorkID)
	require.ErrorIs(t, err, op.ErrPublicNotFound)
	require.NoError(t, db.Exec("UPDATE media.media_asset SET sha256=? WHERE id=?", digest, asset).Error)
	require.NoError(t, db.Exec("UPDATE workspace.project SET status='archived' WHERE id=?", pid).Error)
	_, err = h.FindPublishedWork(t.Context(), *published.Items[0].WorkID)
	require.NoError(t, err)
	require.NoError(t, db.Exec("UPDATE workspace.project SET is_delete=true WHERE id=?", pid).Error)
	_, err = h.FindPublishedWork(t.Context(), *published.Items[0].WorkID)
	require.ErrorIs(t, err, op.ErrPublicNotFound)
	require.NoError(t, db.Exec("UPDATE workspace.project SET status='active',is_delete=false WHERE id=?", pid).Error)
	actor := mediaapp.Actor{ID: a.ID, OrgID: a.OrgID, ScopeID: a.ScopeID, SessionID: a.SessionID, CredentialEpoch: a.CredentialEpoch, PlatformEpoch: a.PlatformEpoch}
	picker := subjectwire.NewSourceLibrary(db, subjectwire.Objects{}, time.Minute)
	page, err := picker.List(t.Context(), actor, mediaapp.SubjectCatalogueQuery{Kind: "image", Page: 1, PageSize: 20})
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	require.Equal(t, file.AssetID, page.Items[0].Media.ID)
	_, err = h.ApplyPersonalHistoryCommand(t.Context(), a, uuid.New(), op.PersonalHistoryCommand{Action: "delete", Targets: []op.PersonalHistoryTarget{{OperationID: q.OperationID, ExpectedRevision: 0}}})
	require.NoError(t, err)
	page, err = picker.List(t.Context(), actor, mediaapp.SubjectCatalogueQuery{Kind: "image", Page: 1, PageSize: 20})
	require.NoError(t, err)
	require.Empty(t, page.Items)
	require.NoError(t, db.Exec("UPDATE media.media_asset SET is_delete=true WHERE id=?", file.AssetID).Error)
	_, err = h.FindPublishedWork(t.Context(), *published.Items[0].WorkID)
	require.ErrorIs(t, err, op.ErrPublicNotFound)
	unavailable, err := c.Task(t.Context(), a, pid, q.OperationID)
	require.NoError(t, err)
	require.Equal(t, "unrecoverable", unavailable.BillingOutcome.DeliveryState)
	require.Nil(t, unavailable.Outputs[0].MediaAssetID)
}

func TestTeamAssetHistorySharesOutputsWithoutPrivatePrompts(t *testing.T) {
	f := sharedFixture(t, 100)
	ctx := t.Context()
	p := entrypointProject(t, f.db, f.member)
	rt := &aigateway.Runtime{DB: f.db, Provider: providerFunc(func(_ context.Context, d application.Dispatch, _ func(json.RawMessage) error) (domain.Receipt, error) {
		u := domain.Usage{Input: 10, Output: 1}
		cost, err := d.Route.Purchase.Cost(u)
		require.NoError(t, err)
		return domain.Receipt{Body: json.RawMessage(`{"choices":[{"message":{"content":"team output"},"finish_reason":"stop"}]}`), Usage: u, PurchaseMicros: cost}, nil
	})}
	c := aigateway.Creation{Runtime: rt}
	history := aigateway.History{Creation: c}
	input := operationhttp.QuoteItemRequest{ModelKey: f.model.Name, Capability: "text.generate", Mode: "text_to_text", Prompt: "unshared prompt from a private chat", Params: json.RawMessage(`{"max_tokens":100}`), OutputCount: 1}
	quote, err := c.Quote(ctx, f.member, p, "team-history", input)
	require.NoError(t, err)
	_, err = c.Confirm(ctx, f.member, p, quote.OperationID, "confirmed")
	require.NoError(t, err)
	_, err = c.Execute(ctx, taskruntime.Job{BusinessID: quote.OperationID.String()})
	require.NoError(t, err)
	filter := op.PersonalHistoryInput{AuthorID: f.member.ID, Source: "drama"}
	own, err := history.ListPersonalHistory(ctx, f.member, filter)
	require.NoError(t, err)
	require.Len(t, own.Items, 1)
	require.Equal(t, input.Prompt, own.Items[0].PromptPreview)
	page, err := history.ListPersonalHistory(ctx, f.viewer, filter)
	require.NoError(t, err)
	require.Len(t, page.Items, 1)
	shared := page.Items[0]
	require.Equal(t, f.member.ID, shared.AuthorID)
	require.Equal(t, "drama", shared.SourceKind)
	require.False(t, shared.RequestedByMe)
	require.Empty(t, shared.PromptPreview)
	require.Len(t, shared.Outputs, 1)
	require.Equal(t, "team output", *shared.Outputs[0].Text)
	require.False(t, shared.Outputs[0].CanDownload)
	require.False(t, shared.Outputs[0].CanPublish)
	require.Nil(t, shared.SettledMicros)
	task, err := c.Task(ctx, f.owner, p, quote.OperationID)
	require.NoError(t, err)
	require.Empty(t, task.Inputs)
	require.Nil(t, task.EditorDraft)
	require.Empty(t, task.QuoteDetail)
	filter.Search = "unshared prompt"
	found, err := history.ListPersonalHistory(ctx, f.admin, filter)
	require.NoError(t, err)
	require.Empty(t, found.Items)
	require.NoError(t, f.db.Exec("UPDATE workspace.team_member SET status='removed' WHERE team_id=? AND user_id=?", f.team, f.member.ID).Error)
	_, err = c.Task(ctx, f.member, p, quote.OperationID)
	require.ErrorIs(t, err, domain.ErrForbidden)
	retained, err := history.ListPersonalHistory(ctx, f.admin, op.PersonalHistoryInput{})
	require.NoError(t, err)
	require.Len(t, retained.Items, 1)
}
