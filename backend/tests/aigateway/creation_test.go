package aigateway_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	promptapp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operationdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
	"github.com/StephenQiu30/glowloom-server/backend/tests/gatewayfixture"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

type providerFunc func(context.Context, application.Dispatch, func(json.RawMessage) error) (domain.Receipt, error)

func (f providerFunc) Send(ctx context.Context, d application.Dispatch, emit func(json.RawMessage) error) (domain.Receipt, error) {
	return f(ctx, d, emit)
}

func TestTemplateQuoteUsesOnlyConsumedProjectFacts(t *testing.T) {
	db, _, model, actor := fixture(t)
	actor = identityfixture.Session(t, db, actor)
	project := uuid.New()
	require.NoError(t, db.Exec(`INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,name,aspect_ratio,style_type)
		VALUES(?,?,?,?,'template project','16:9','realistic')`, project, actor.OrgID, actor.ID, actor.ScopeID).Error)
	var unusedProjectReads int
	require.NoError(t, db.Callback().Row().Before("gorm:row").Register("test:template_project_read", func(tx *gorm.DB) {
		if strings.Contains(tx.Statement.SQL.String(), "SELECT aspect_ratio,resolution FROM workspace.project") {
			unusedProjectReads++
		}
	}))
	creation := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db}, Authorize: fixtureAuthority}
	definition, ok := promptdomain.DefinitionFor("skill_draft")
	require.True(t, ok)
	revision := int64(0)
	input := operationhttp.QuoteItemRequest{
		ModelKey: model.Name, Capability: "text.structured", Mode: "text_to_text", Prompt: "技能需求合成文本",
		Params: json.RawMessage(`{"max_tokens":100}`), OutputCount: 1,
		PromptTemplate: &promptapp.TemplateRequest{Operation: definition.Operation, ExpectedTemplateID: definition.TemplateID, ExpectedCustomizationRevision: &revision},
	}
	first, err := creation.Quote(t.Context(), actor, project, "template-quote", input)
	require.NoError(t, err)
	require.Contains(t, first.FinalPrompt, definition.OutputContract)
	require.Contains(t, first.FinalPrompt, input.Prompt)
	replay, err := creation.Quote(t.Context(), actor, project, "template-quote", input)
	require.NoError(t, err)
	require.Equal(t, first.OperationID, replay.OperationID)
	require.Equal(t, first.FinalPrompt, replay.FinalPrompt)
	require.Zero(t, unusedProjectReads)
}

func TestRebuiltWorkbenchQuoteConfirmWorkerAndBills(t *testing.T) {
	db, store, model, a := fixture(t)
	pid := uuid.New()
	require.NoError(t, db.Exec(`INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,name,aspect_ratio,style_type) VALUES(?,?,?,?,'AI workbench','16:9','realistic')`, pid, a.OrgID, a.ID, a.ScopeID).Error)
	var sends atomic.Int64
	runtime := &aigateway.Runtime{DB: db, Provider: providerFunc(func(_ context.Context, d application.Dispatch, _ func(json.RawMessage) error) (domain.Receipt, error) {
		sends.Add(1)
		require.Equal(t, "creation", d.Call.Origin)
		require.Equal(t, pid, d.Call.Project)
		usage := domain.Usage{Input: 10, Output: 2}
		cost, err := d.Route.Purchase.Cost(usage)
		require.NoError(t, err)
		return domain.Receipt{Body: json.RawMessage(`{"model":"supplier-model","choices":[{"message":{"content":"reconstructed result"},"finish_reason":"stop"}]}`), Usage: usage, PurchaseMicros: cost}, nil
	})}
	creation := aigateway.Creation{Runtime: runtime, Authorize: fixtureAuthority}
	input := operationhttp.QuoteItemRequest{ModelKey: model.Name, Capability: "text.generate", Mode: "text_to_text", Prompt: "new code", Params: json.RawMessage(`{"max_tokens":100}`), OutputCount: 1}
	engine := gin.New()
	group := engine.Group("/api", func(c *gin.Context) { c.Set("principal", a) })
	gatewayfixture.WithDirectCreationAdmission(creation).RegisterCreation(group)
	body, err := json.Marshal(input)
	require.NoError(t, err)
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/projects/"+pid.String()+"/free-operations", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "quote-once")
	res := httptest.NewRecorder()
	engine.ServeHTTP(res, req)
	require.Equal(t, http.StatusCreated, res.Code, res.Body.String())
	var quote operationhttp.QuoteResponse
	require.NoError(t, json.Unmarshal(res.Body.Bytes(), &quote))
	require.NotEqual(t, uuid.Nil, quote.OperationID)
	require.NotNil(t, quote.ConfirmKey)
	require.EqualValues(t, 100000, quote.QuoteMicros)
	require.True(t, quote.Confirmable)
	require.Contains(t, res.Body.String(), `"confirmable":true`)
	replay, err := creation.Quote(t.Context(), a, pid, "quote-once", input)
	require.NoError(t, err)
	require.Equal(t, quote.OperationID, replay.OperationID)
	var held, count int64
	require.NoError(t, db.Raw("SELECT held FROM ai.account WHERE scope_id=?", a.ScopeID).Scan(&held).Error)
	require.Zero(t, held)
	require.Zero(t, sends.Load())
	var wg sync.WaitGroup
	for range 10 {
		wg.Go(func() {
			_, err := creation.Confirm(t.Context(), a, pid, quote.OperationID, "confirmed")
			require.NoError(t, err)
		})
	}
	wg.Wait()
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.hold WHERE request_id=?", quote.OperationID).Scan(&count).Error)
	require.EqualValues(t, 1, count)
	require.NoError(t, db.Raw("SELECT count(*) FROM infra.task_work WHERE kind='ai.execute' AND business_id=?", quote.OperationID.String()).Scan(&count).Error)
	require.EqualValues(t, 1, count)
	for range 2 {
		next, err := creation.Execute(t.Context(), taskruntime.Job{Kind: "ai.execute", BusinessID: quote.OperationID.String()})
		require.NoError(t, err)
		require.True(t, next.IsZero())
	}
	require.EqualValues(t, 1, sends.Load())
	task, err := creation.Task(t.Context(), a, pid, quote.OperationID)
	require.NoError(t, err)
	require.Equal(t, "completed", string(task.Status))
	require.Len(t, task.Outputs, 1)
	require.Equal(t, "reconstructed result", *task.Outputs[0].Text)
	bills, err := store.Bills(t.Context(), a.ScopeID)
	require.NoError(t, err)
	require.Len(t, bills, 1)
	require.Equal(t, quote.OperationID, bills[0].ID)
	require.EqualValues(t, 1, bills[0].Charged)
	input.Prompt = "different"
	_, err = creation.Quote(t.Context(), a, pid, "quote-once", input)
	require.ErrorIs(t, err, domain.ErrConflict)
	require.NoError(t, db.Raw("SELECT held FROM ai.account WHERE scope_id=?", a.ScopeID).Scan(&held).Error)
	require.Zero(t, held)
}

func TestOrdinaryCanvasQuoteUsesExactProvenance(t *testing.T) {
	db, _, model, actor := fixture(t)
	actor = identityfixture.Session(t, db, actor)
	project, foreignProject := uuid.New(), uuid.New()
	require.NoError(t, db.Exec(`INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,name,aspect_ratio,style_type)
		VALUES(?,?,?,?,'quote provenance','16:9','realistic'),(?,?,?,?,'another project','16:9','realistic')`, project, actor.OrgID, actor.ID, actor.ScopeID, foreignProject, actor.OrgID, actor.ID, actor.ScopeID).Error)
	canvas, foreignCanvas := uuid.New(), uuid.New()
	require.NoError(t, db.Exec(`INSERT INTO canvas.document(id,project_id,name,revision) VALUES(?,?,'quote source',7),(?,?,'foreign source',7)`, canvas, project, foreignCanvas, foreignProject).Error)
	node, storyboard, foreignNode := uuid.New(), uuid.New(), uuid.New()
	require.NoError(t, db.Exec(`INSERT INTO canvas.node(id,document_id,node_type,node_action,x,y)
		VALUES(?,?,'text','resource',0,0),(?,?,'storyboard','tool',0,0),(?,?,'text','resource',0,0)`, node, canvas, storyboard, canvas, foreignNode, foreignCanvas).Error)
	creation := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db}, Authorize: fixtureAuthority}
	input := operationhttp.QuoteItemRequest{ModelKey: model.Name, Capability: "text.generate", Mode: "text_to_text", Prompt: "quote source", Params: json.RawMessage(`{"max_tokens":100}`), OutputCount: 1}
	valid := operationdomain.CanvasSource{CanvasID: canvas, NodeID: node, Revision: 7}
	input.Source = &valid
	quoted, err := creation.Quote(t.Context(), actor, project, uuid.NewString(), input)
	require.NoError(t, err)
	result, err := creation.Task(t.Context(), actor, project, quoted.OperationID)
	require.NoError(t, err)
	require.Equal(t, &valid, result.Source)
	for _, tc := range []struct {
		name   string
		source operationdomain.CanvasSource
		want   error
	}{
		{"stale revision", operationdomain.CanvasSource{CanvasID: canvas, NodeID: node, Revision: 6}, domain.ErrConflict},
		{"missing node", operationdomain.CanvasSource{CanvasID: canvas, NodeID: uuid.New(), Revision: 7}, domain.ErrConflict},
		{"node in other document", operationdomain.CanvasSource{CanvasID: canvas, NodeID: foreignNode, Revision: 7}, domain.ErrConflict},
		{"document in other project", operationdomain.CanvasSource{CanvasID: foreignCanvas, NodeID: foreignNode, Revision: 7}, domain.ErrForbidden},
		{"storyboard without shot", operationdomain.CanvasSource{CanvasID: canvas, NodeID: storyboard, Revision: 7}, domain.ErrConflict},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input.Source = &tc.source
			_, err := creation.Quote(t.Context(), actor, project, uuid.NewString(), input)
			require.ErrorIs(t, err, tc.want)
		})
	}
	input.Source = &valid
	require.NoError(t, db.Exec(`UPDATE canvas.node SET is_delete=true WHERE id=?`, node).Error)
	_, err = creation.Quote(t.Context(), actor, project, uuid.NewString(), input)
	require.ErrorIs(t, err, domain.ErrConflict)
	require.NoError(t, db.Exec(`UPDATE canvas.node SET is_delete=false WHERE id=?`, node).Error)
	require.NoError(t, db.Exec(`UPDATE canvas.document SET is_delete=true WHERE id=?`, canvas).Error)
	_, err = creation.Quote(t.Context(), actor, project, uuid.NewString(), input)
	require.ErrorIs(t, err, domain.ErrForbidden)
	var count int64
	require.NoError(t, db.Raw(`SELECT count(*) FROM ai.creation WHERE project_id=?`, project).Scan(&count).Error)
	require.EqualValues(t, 1, count)
}

func TestCanvasEditorConfirmationComparesFrozenDraft(t *testing.T) {
	db, _, model, actor := fixture(t)
	actor = identityfixture.Session(t, db, actor)
	project, canvas, node := uuid.New(), uuid.New(), uuid.New()
	require.NoError(t, db.Exec(`INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,name,aspect_ratio,style_type)
		VALUES(?,?,?,?,'frozen generation draft','16:9','realistic')`, project, actor.OrgID, actor.ID, actor.ScopeID).Error)
	require.NoError(t, db.Exec(`INSERT INTO canvas.document(id,project_id,name,revision) VALUES(?,?,'draft source',7)`, canvas, project).Error)
	require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec(`INSERT INTO canvas.node(id,document_id,title,node_type,node_action,input_revision,content_version,config,x,y,width,height)
		VALUES(?,?,'draft','text','resource',3,5,jsonb_build_object('text','previous result','editor','{"schemaVersion":1}'::jsonb,'draft',jsonb_build_object('composer',jsonb_build_object(
		'schemaVersion',1,'document','{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"frozen text"}]}]}'::jsonb,
		'references','[]'::jsonb,'modelVersion',?::text,'mode','text_to_text','params','{"max_tokens":100}'::jsonb,'labelState','{"highWater":{"image":0,"video":0,"audio":0,"subject":0},"allocations":{}}'::jsonb))),0,0,300,300)`, node, canvas, model.ID.String()).Error; err != nil {
			return err
		}
		return tx.Exec(`INSERT INTO canvas.node_input(node_id,input_revision,draft,created_by) SELECT id,input_revision,config->'draft',? FROM canvas.node WHERE id=?`, actor.ID, node).Error
	}))
	provider := providerFunc(func(context.Context, application.Dispatch, func(json.RawMessage) error) (domain.Receipt, error) {
		t.Error("confirmation must enqueue without calling the provider")
		return domain.Receipt{}, domain.ErrUnavailable
	})
	creation := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db, Provider: provider}, Authorize: fixtureAuthority}
	epoch := int64(0)
	source := promptdomain.InputSource{Kind: "canvas_input", CanvasID: canvas, NodeID: node, CanvasRevision: 7, InputRevision: 3}
	key := uuid.NewString()
	input := operationhttp.QuoteItemRequest{InputSource: &source, ExpectedSubmissionEpoch: &epoch}
	quote, err := creation.Quote(t.Context(), actor, project, key, input)
	require.NoError(t, err)
	require.Equal(t, "frozen text", quote.FinalPrompt)
	require.Equal(t, promptdomain.CompilerVersion, quote.CompilerVersion)
	require.NotNil(t, quote.EditorDraft)
	require.NotNil(t, quote.ConfirmKey)
	var frozen struct {
		Prompt    string
		Limit     int64
		MaxTokens int
	}
	require.NoError(t, db.Raw(`SELECT contract->'Raw'->'messages'->0->>'content' AS prompt,
		(contract->>'Limit')::bigint AS limit, (contract->'Raw'->>'max_tokens')::int AS max_tokens
		FROM ai.quote WHERE id=?`, quote.OperationID).Scan(&frozen).Error)
	require.Equal(t, quote.FinalPrompt, frozen.Prompt)
	require.Equal(t, 100, frozen.MaxTokens)
	estimate, err := creation.Estimate(t.Context(), actor, project, *quote.EditorDraft)
	require.NoError(t, err)
	require.Equal(t, strconv.FormatInt(frozen.Limit, 10), estimate.Credits)
	// Model a saved result edit with unchanged generation input.
	require.NoError(t, db.Exec(`UPDATE canvas.node SET content_version=6,config=jsonb_set(config,'{text}',to_jsonb(?::text)) WHERE id=?`, "edited result", node).Error)
	require.NoError(t, db.Exec(`UPDATE canvas.document SET revision=8 WHERE id=?`, canvas).Error)
	replay, err := creation.Quote(t.Context(), actor, project, key, input)
	require.NoError(t, err)
	require.Equal(t, quote.OperationID, replay.OperationID)
	require.Equal(t, quote.FinalPrompt, replay.FinalPrompt)
	require.Equal(t, quote.CompilerVersion, replay.CompilerVersion)
	// Inject content drift while leaving the saved input revision intact.
	const composerText = "{draft,composer,document,content,0,content,0,text}"
	require.NoError(t, db.Exec(`UPDATE canvas.node SET config=jsonb_set(config,?::text[],to_jsonb(?::text)) WHERE id=?`,
		composerText, "changed composer", node).Error)
	_, err = creation.Confirm(t.Context(), actor, project, quote.OperationID, quote.ConfirmKey.String())
	require.ErrorIs(t, err, domain.ErrConflict)
	var holds int64
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.hold WHERE request_id=?", quote.OperationID).Row().Scan(&holds))
	require.Zero(t, holds)
	require.NoError(t, db.Exec(`UPDATE canvas.node SET config=jsonb_set(config,?::text[],to_jsonb(?::text)) WHERE id=?`,
		composerText, quote.FinalPrompt, node).Error)
	_, err = creation.Confirm(t.Context(), actor, project, quote.OperationID, quote.ConfirmKey.String())
	require.NoError(t, err)
}

func TestProjectDefaultQuoteUsesAvailableVersionForItsCapability(t *testing.T) {
	db, store, model, actor := fixture(t)
	ctx := t.Context()
	project := uuid.New()
	require.NoError(t, db.Exec(`
		INSERT INTO workspace.project(id,org_id,owner_id,owner_scope_id,name,aspect_ratio,style_type,default_models)
		VALUES(?,?,?,?,'Default model','16:9','realistic',jsonb_build_object('text.generate',?::text))`,
		project, actor.OrgID, actor.ID, actor.ScopeID, model.Name).Error)
	duplicate := model
	duplicate.ID, duplicate.Protocol = uuid.New(), "responses"
	require.NoError(t, store.PublishModel(ctx, duplicate))

	creation := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db}, Authorize: fixtureAuthority}
	input := operationhttp.QuoteItemRequest{
		Capability: "text.generate", Mode: "text_to_text", Prompt: "project default",
		Params: json.RawMessage(`{"max_tokens":100}`), OutputCount: 1,
	}
	quote, err := creation.Quote(ctx, actor, project, "default-version", input)
	require.NoError(t, err)
	var detail struct {
		ModelVersion uuid.UUID `json:"model_version"`
	}
	require.NoError(t, json.Unmarshal(quote.QuoteDetail, &detail))
	require.Equal(t, model.ID, detail.ModelVersion)

	explicit := input
	explicit.ModelKey = model.Name
	_, err = creation.Quote(ctx, actor, project, "explicit-ambiguous", explicit)
	require.ErrorIs(t, err, domain.ErrUnavailable)

	route := domain.Route{
		ID: uuid.New(), ModelID: duplicate.ID, Supplier: uuid.New(), Credential: uuid.New(),
		Group: uuid.NewString(), Protocol: duplicate.Protocol, BaseURL: "https://8.8.8.8/v1",
		UpstreamModel: "synthetic-model", Purchase: duplicate.Price,
	}
	require.NoError(t, store.PublishRoute(ctx, route, []byte("synthetic"), "fixture", 2, 10000))
	_, err = creation.Quote(ctx, actor, project, "default-ambiguous", input)
	require.ErrorIs(t, err, domain.ErrUnavailable)
	replay, err := creation.Quote(ctx, actor, project, "default-version", input)
	require.NoError(t, err)
	require.Equal(t, quote.OperationID, replay.OperationID)
	require.JSONEq(t, string(quote.QuoteDetail), string(replay.QuoteDetail))

	require.NoError(t, db.Exec(`UPDATE ai.credential AS k SET state='disabled' FROM ai.route AS r
		WHERE k.id=r.credential_id AND r.model_id IN ?`, []uuid.UUID{model.ID, duplicate.ID}).Error)
	_, err = creation.Quote(ctx, actor, project, "default-unavailable", input)
	require.ErrorIs(t, err, domain.ErrUnavailable)

	require.NoError(t, db.Exec(`UPDATE workspace.project SET default_models='{"text.generate":42}' WHERE id=?`, project).Error)
	_, err = creation.Quote(ctx, actor, project, "default-malformed", input)
	require.ErrorIs(t, err, domain.ErrInvalid)
}

func TestCancelledSentRequestAndRevokedConsumedClaimRetainFundsWithoutResend(t *testing.T) {
	t.Run("client-cancel", func(t *testing.T) {
		db, store, m, a := fixture(t)
		c := call(t, m, a)
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		started := make(chan struct{})
		var sends atomic.Int64
		service := application.New(store, providerFunc(func(ctx context.Context, _ application.Dispatch, _ func(json.RawMessage) error) (domain.Receipt, error) {
			sends.Add(1)
			close(started)
			<-ctx.Done()
			return domain.Receipt{}, ctx.Err()
		}))
		finished := make(chan error, 1)
		go func() { _, err := service.Execute(ctx, c, nil); finished <- err }()
		<-started
		cancel()
		require.ErrorIs(t, <-finished, domain.ErrUnknown)
		record, err := service.Execute(t.Context(), c, nil)
		require.NoError(t, err)
		require.Equal(t, "unknown", record.State)
		require.EqualValues(t, 1, sends.Load())
		require.Zero(t, record.Charged)
		require.Zero(t, record.Released)
		var held int64
		require.NoError(t, db.Raw("SELECT held FROM ai.account WHERE scope_id=?", a.ScopeID).Scan(&held).Error)
		require.Equal(t, c.Limit, held)
	})
	t.Run("revoked-after-consumed-claim", func(t *testing.T) {
		db, _, m, a := fixture(t)
		pid := entrypointProject(t, db, a)
		entrypointSession(t, db, a)
		var sends atomic.Int64
		runtime := &aigateway.Runtime{DB: db, Provider: providerFunc(func(context.Context, application.Dispatch, func(json.RawMessage) error) (domain.Receipt, error) {
			sends.Add(1)
			return domain.Receipt{}, domain.ErrUnknown
		})}
		creation := aigateway.Creation{Runtime: runtime}
		q, err := creation.Quote(t.Context(), a, pid, "consumed", entrypointTextInput(m))
		require.NoError(t, err)
		_, err = creation.Confirm(t.Context(), a, pid, q.OperationID, "confirm")
		require.NoError(t, err)
		store := runtime.Store(a)
		call, err := store.LoadQuote(t.Context(), a.ScopeID, q.OperationID)
		require.NoError(t, err)
		dispatch, err := store.ClaimQueued(t.Context(), call)
		require.NoError(t, err)
		require.True(t, dispatch.Send)
		require.NoError(t, db.Exec("UPDATE identity.user_session SET revoked_at=clock_timestamp() WHERE id=?", a.SessionID).Error)
		_, err = creation.Execute(t.Context(), taskruntime.Job{BusinessID: q.OperationID.String()})
		require.NoError(t, err)
		require.Zero(t, sends.Load())
		var state string
		require.NoError(t, db.Raw("SELECT state FROM ai.request WHERE id=?", q.OperationID).Scan(&state).Error)
		require.Equal(t, "unknown", state)
		var count int64
		require.NoError(t, db.Raw("SELECT count(*) FROM ai.attempt WHERE request_id=? AND state='unknown'", q.OperationID).Scan(&count).Error)
		require.EqualValues(t, 1, count)
		var held int64
		require.NoError(t, db.Raw("SELECT held FROM ai.account WHERE scope_id=?", a.ScopeID).Scan(&held).Error)
		require.Positive(t, held)
	})
}
