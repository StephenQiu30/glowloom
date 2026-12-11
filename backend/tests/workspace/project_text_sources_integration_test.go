package workspace_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	agent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	agentwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/agent"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	workspacehttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/taskruntime"
)

type textSourceClient struct {
	t       *testing.T
	ctx     context.Context
	db      *gorm.DB
	actor   identity.Principal
	project uuid.UUID
}

// Each request has its own restricted-role transaction, including concurrent requests.
func (c textSourceClient) request(method, path, key string, input any) *httptest.ResponseRecorder {
	c.t.Helper()
	var raw []byte
	var err error
	if input != nil {
		raw, err = json.Marshal(input)
		require.NoError(c.t, err)
	}
	var response *httptest.ResponseRecorder
	err = c.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL ROLE glowloom_app").Error; err != nil {
			return err
		}
		response = projectHTTPRequest(c.ctx, knowledgeRouter(tx, c.actor), method, "/api/projects/"+c.project.String()+"/knowledge/"+path, key, raw)
		return nil
	})
	require.NoError(c.t, err)
	return response
}

func (c textSourceClient) read(path string, input any, out any) {
	c.t.Helper()
	method := http.MethodPost
	if input == nil {
		method = http.MethodGet
	}
	r := c.request(method, path, uuid.NewString(), input)
	require.Equal(c.t, http.StatusOK, r.Code, r.Body.String())
	require.Contains(c.t, r.Header().Get("Cache-Control"), "no-store")
	require.NoError(c.t, json.Unmarshal(r.Body.Bytes(), out))
}

func (c textSourceClient) register(asset uuid.UUID, revision int64, key string) evidence.TextSource {
	c.t.Helper()
	r := c.request(http.MethodPost, "sources", key, evidence.RegisterText{AssetID: asset, AssetRevision: revision})
	require.Equal(c.t, http.StatusOK, r.Code, r.Body.String())
	var source evidence.TextSource
	require.NoError(c.t, json.Unmarshal(r.Body.Bytes(), &source))
	require.Equal(c.t, asset, source.AssetID)
	require.NotEqual(c.t, uuid.Nil, source.CandidateVersionID)
	return source
}

func (c textSourceClient) current(id uuid.UUID) evidence.TextSource {
	c.t.Helper()
	var page evidence.TextPage
	c.read("sources?kind=project_text&view=maintenance", nil, &page)
	for _, item := range page.Items {
		if item.ID == id {
			return item
		}
	}
	c.t.Fatalf("source %s missing from maintenance list", id)
	return evidence.TextSource{}
}

func (c textSourceClient) change(s evidence.TextSource, action string) evidence.TextSource {
	c.t.Helper()
	var in any = workspacehttp.ProjectKnowledgeWithdrawal{ExpectedRevision: s.Revision}
	if action != "withdraw" {
		in = workspacehttp.ProjectKnowledgeCandidateChange{VersionID: s.CandidateVersionID, ExpectedRevision: s.Revision}
	}
	var out evidence.TextSource
	c.read("sources/"+s.ID.String()+"/"+action, in, &out)
	return out
}

func (c textSourceClient) resolve(ref evidence.Reference) evidence.Result {
	c.t.Helper()
	var result evidence.Result
	c.read("resolve-citation", ref, &result)
	return result
}

func (c textSourceClient) search(text string) evidence.Result {
	c.t.Helper()
	var result evidence.Result
	c.read("search", evidence.Query{Text: text, Kinds: []string{"project_text"}}, &result)
	return result
}

// Load the worker's original durable payload so the test can replay it after withdrawal.
func (c textSourceClient) job(version uuid.UUID) taskruntime.Job {
	c.t.Helper()
	var j taskruntime.Job
	err := c.db.Raw("SELECT kind,business_id,reference FROM infra.task_work WHERE kind=? AND reference->>'version_id'=? ORDER BY (reference->>'attempt')::int DESC LIMIT 1", evidencepg.TextIndexTask, version.String()).Row().Scan(&j.Kind, &j.BusinessID, &j.Reference)
	require.NoError(c.t, err)
	return j
}

func (c textSourceClient) run(j taskruntime.Job) {
	c.t.Helper()
	err := c.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Exec("SET LOCAL ROLE glowloom_app").Error; err != nil {
			return err
		}
		_, err := agentwire.TextIndexHandler(tx)(c.ctx, j)
		return err
	})
	require.NoError(c.t, err)
}

func projectTextFixture(t *testing.T) (textSourceClient, uuid.UUID) {
	t.Helper()
	ctx, db := workspaceMigrationDBWithin(t, 2*time.Minute)
	org := insertWorkspaceOrganization(ctx, t, db)
	actor := workspaceTeamActor(t, db, insertWorkspaceActor(ctx, t, db, org))
	project := uuid.MustParse(insertWorkspaceProject(ctx, t, db, actor, "16:9", "realistic", nil))
	library := uuid.New()
	lifecycleFixtureSQL(t, db, "INSERT INTO media.library(id,kind,org_id,project_id) VALUES(?,'project',?,?)", library, actor.OrgID, project)
	return textSourceClient{t, ctx, db, actor, project}, library
}

func (c textSourceClient) asset(library uuid.UUID, title, plain string) uuid.UUID {
	c.t.Helper()
	id := uuid.New()
	lifecycleFixtureSQL(c.t, c.db, `INSERT INTO media.library_item(id,library_id,title,plain_text,category,position)
		VALUES(?,?,?,?,'other',0)`, id, library, title, plain)
	return id
}

func (c textSourceClient) admit(session uuid.UUID) agent.Admission {
	c.t.Helper()
	scope := agent.Scope{ActorID: c.actor.ID, OrgID: c.actor.OrgID, ScopeID: c.actor.ScopeID, ProjectID: c.project}
	run := agent.Admission{RootRunID: uuid.New(), SessionID: session, SubmissionID: uuid.New(), RequestID: uuid.New(), ContentHash: agent.Hash([]byte("project text")), Scope: scope}
	require.NoError(c.t, agentwire.NewBoundary(c.db, nil).Store.AdmitRun(c.ctx, run))
	return run
}

func (c textSourceClient) receipt(ref evidence.Reference) func() error {
	c.t.Helper()
	return c.readReceipt(c.admit(uuid.New()), ref)
}

// A real Agent receipt must become unusable as soon as the cited version changes.
func (c textSourceClient) readReceipt(run agent.Admission, ref evidence.Reference) func() error {
	c.t.Helper()
	b := agentwire.NewBoundary(c.db, nil)
	grant, err := b.Store.RegisterGrant(c.ctx, agent.GrantRequest{RootRunID: run.RootRunID, SubmissionID: run.SubmissionID, OwnerEpoch: 1, AuthorizationRevision: 1, LeaseUntil: time.Now().Add(time.Minute)})
	require.NoError(c.t, err)
	raw, err := json.Marshal(ref)
	require.NoError(c.t, err)
	call := agent.CallInput{Grant: grant, Call: agent.CallIdentity{TaskID: "project-text", CallID: uuid.NewString(), CheckpointID: "citation", Attempt: 1, ContractVersion: "v1", InputHash: agent.Hash(raw)}, Input: raw}
	receipt, err := b.AtomicTool(c.ctx, evidence.ReadTool, call)
	require.NoError(c.t, err)
	require.Equal(c.t, agent.CallStatusCompleted, receipt.Status)
	var result evidence.Result
	require.NoError(c.t, json.Unmarshal(receipt.Result, &result))
	require.Len(c.t, result.Items, 1)
	require.Equal(c.t, ref, result.Items[0].Reference)
	return func() error {
		return evidencepg.VerifyModelReceipts(c.db, c.actor.ID, c.actor.OrgID, c.actor.ScopeID, c.project, run.SessionID, []uuid.UUID{receipt.ReceiptID})
	}
}

func TestProjectTextPublishesLocatedEvidenceAndExpiresReceipts(t *testing.T) {
	c, lib := projectTextFixture(t)
	const needle = "熔银王冠由姐姐亲手交给弟弟"
	plain := strings.Repeat("镜头🎬", 650) + needle
	asset := c.asset(lib, "道具交接表", plain)
	key := uuid.NewString()
	queued := c.register(asset, 1, key)
	require.Equal(t, "queued", queued.Status)
	require.Equal(t, "no_match", c.search(needle).Status)
	c.run(c.job(queued.CandidateVersionID))
	c.run(c.job(queued.CandidateVersionID))
	replay := c.register(asset, 1, key)
	require.Equal(t, queued, replay)
	conflict := c.request(http.MethodPost, "sources", key, evidence.RegisterText{AssetID: asset, AssetRevision: 2})
	require.Equal(t, http.StatusConflict, conflict.Code, conflict.Body.String())
	ready := c.current(queued.ID)
	require.Equal(t, "ready", ready.Status)
	require.Equal(t, "no_match", c.search(needle).Status)
	published := c.change(ready, "publish")
	require.Equal(t, "published", published.Status)
	require.Equal(t, &queued.CandidateVersionID, published.PublishedVersionID)
	hits := c.search(needle)
	require.Equal(t, "lexical", hits.RetrievalMode)
	require.NotEmpty(t, hits.Items)
	item := hits.Items[0]
	require.Contains(t, item.Excerpt, needle)
	require.NotNil(t, item.Start)
	require.NotNil(t, item.End)
	require.Positive(t, *item.Start)
	require.Equal(t, "character", item.PositionUnit)
	require.Equal(t, item.Excerpt, string([]rune(plain)[*item.Start:*item.End]))
	require.Equal(t, []evidence.Item{item}, c.resolve(item.Reference).Items)
	verify := c.receipt(item.Reference)
	require.NoError(t, verify())
	passage, err := evidencepg.ReadEmbeddingPassage(c.db, c.project, item.Reference)
	require.NoError(t, err, "published project text is eligible for project semantic embedding")
	require.Contains(t, passage.Text, needle)
	require.True(t, evidence.Query{Text: "跨集交接", Kinds: []string{"project_text"}}.AllowsEmbedding())

	// A candidate whose library revision moved cannot replace the currently published text.
	lifecycleFixtureSQL(t, c.db, "UPDATE media.library_item SET plain_text='待查候选',revision=2 WHERE id=?", asset)
	bad := c.register(asset, 2, uuid.NewString())
	lifecycleFixtureSQL(t, c.db, "UPDATE media.library_item SET plain_text='最终版腰牌交接',revision=3 WHERE id=?", asset)
	c.run(c.job(bad.CandidateVersionID))
	failed := c.current(bad.ID)
	require.Equal(t, "failed", failed.Status)
	require.NotEmpty(t, failed.Failure)
	require.Equal(t, published.PublishedVersionID, failed.PublishedVersionID)
	require.Equal(t, "ok", c.resolve(item.Reference).Status)
	require.NoError(t, verify())
	var readerPage evidence.TextPage
	c.read("sources", nil, &readerPage)
	require.Len(t, readerPage.Items, 1)
	require.Empty(t, readerPage.Items[0].Failure)
	disallowed := c.request(http.MethodPost, "sources/"+bad.ID.String()+"/publish", uuid.NewString(), evidence.TextTransition{VersionID: bad.CandidateVersionID, ExpectedRevision: failed.Revision})
	require.Equal(t, http.StatusConflict, disallowed.Code, disallowed.Body.String())
	next := c.register(asset, 3, uuid.NewString())
	c.run(c.job(next.CandidateVersionID))
	c.change(c.current(next.ID), "publish")
	require.Empty(t, c.resolve(item.Reference).Items)
	require.ErrorIs(t, verify(), evidencepg.ErrStale)
	current := c.search("最终版腰牌交接")
	require.Len(t, current.Items, 1)
	verifyLatest := c.receipt(current.Items[0].Reference)
	require.NoError(t, verifyLatest())
	// Withdraw while a worker has already claimed the next candidate. Its
	// eventual completion must neither write chunks nor restore the old grant.
	lifecycleFixtureSQL(t, c.db, "UPDATE media.library_item SET plain_text='滞后候选原文',revision=4 WHERE id=?", asset)
	late := c.register(asset, 4, uuid.NewString())
	pending := c.job(late.CandidateVersionID)
	queue := taskruntime.NewStore(c.db).ForBusiness(pending.BusinessID)
	lease, err := queue.Claim(c.ctx, []string{evidencepg.TextIndexTask}, uuid.NewString(), time.Minute)
	require.NoError(t, err)
	require.NotNil(t, lease)
	processing := c.current(late.ID)
	require.Equal(t, "indexing", processing.Status)
	c.change(processing, "withdraw")
	c.run(*lease)
	require.NoError(t, queue.Complete(c.ctx, *lease))
	c.run(c.job(queued.CandidateVersionID))
	c.run(c.job(next.CandidateVersionID))
	require.Equal(t, "withdrawn", c.current(late.ID).Status)
	var count int64
	require.NoError(t, c.db.Table("workspace.project_text_chunk").Where("version_id=?", late.CandidateVersionID).Count(&count).Error)
	require.Zero(t, count)
	require.Equal(t, "unavailable", c.resolve(current.Items[0].Reference).Status)
	require.Empty(t, c.search("最终版腰牌交接").Items)
	require.ErrorIs(t, verifyLatest(), evidencepg.ErrStale)
}

func TestProjectTextRestrictsLibraryScopeAndRevokedMemberJobs(t *testing.T) {
	c, lib := projectTextFixture(t)
	member := c
	member.actor = insertWorkspaceActor(c.ctx, t, c.db, c.actor.OrgID.String())
	member.actor.ScopeID = c.actor.ScopeID
	var team uuid.UUID
	require.NoError(t, c.db.Raw("SELECT team_id FROM workspace.creation_scope WHERE id=?", c.actor.ScopeID).Row().Scan(&team))
	lifecycleFixtureSQL(t, c.db, "INSERT INTO workspace.team_member(team_id,user_id,role,status,joined_at,source) VALUES(?,?,'member','active',now(),'invited')", team, member.actor.ID)
	other := c
	other.project = uuid.MustParse(insertWorkspaceProject(c.ctx, t, c.db, c.actor, "16:9", "realistic", nil))
	foreignLib, personalLib := uuid.New(), uuid.New()
	lifecycleFixtureSQL(t, c.db, "INSERT INTO media.library(id,kind,org_id,project_id) VALUES(?,'project',?,?)", foreignLib, c.actor.OrgID, other.project)
	lifecycleFixtureSQL(t, c.db, "INSERT INTO media.library(id,kind,org_id,personal_actor_id) VALUES(?,'personal',?,?)", personalLib, c.actor.OrgID, c.actor.ID)
	foreign := other.asset(foreignLib, "他项目资料", "PRIVATE_OTHER_PROJECT")
	private := c.asset(personalLib, "个人草稿", "PRIVATE_PERSONAL_TEXT")
	other.register(foreign, 1, uuid.NewString())
	for _, id := range []uuid.UUID{foreign, private} {
		r := c.request(http.MethodPost, "sources", uuid.NewString(), evidence.RegisterText{AssetID: id, AssetRevision: 1})
		require.Equal(t, http.StatusNotFound, r.Code, r.Body.String())
		require.NotContains(t, r.Body.String(), "PRIVATE_")
	}
	missing := c.request(http.MethodPost, "sources/"+foreign.String()+"/withdraw", uuid.NewString(), workspacehttp.ProjectKnowledgeWithdrawal{ExpectedRevision: 1})
	require.Equal(t, http.StatusNotFound, missing.Code, missing.Body.String())
	badArgs := c.request(http.MethodGet, "sources?cursor=invalid", "", nil)
	require.Equal(t, http.StatusUnprocessableEntity, badArgs.Code)
	invalid := c.request(http.MethodPost, "sources", uuid.NewString(), evidence.RegisterText{AssetID: foreign, AssetRevision: 0})
	require.Equal(t, http.StatusUnprocessableEntity, invalid.Code)

	item := c.asset(lib, "片中道具", "红色烟火束")
	key := uuid.NewString()
	registered := member.register(item, 1, key)
	j := member.job(registered.CandidateVersionID)
	// The project remains active while the user who registered the candidate loses access.
	lifecycleFixtureSQL(t, c.db, "UPDATE workspace.team_member SET status='removed' WHERE team_id=? AND user_id=?", team, member.actor.ID)
	c.run(j)
	require.Empty(t, c.search("红色烟火束").Items)
	failed := c.current(registered.ID)
	require.Nil(t, failed.PublishedVersionID)
	require.Equal(t, "failed", failed.Status)
	require.Equal(t, "access_revoked", failed.Failure)
	revoked := member.request(http.MethodPost, "sources", key, evidence.RegisterText{AssetID: item, AssetRevision: 1})
	require.Equal(t, http.StatusNotFound, revoked.Code, revoked.Body.String())
	require.Equal(t, http.StatusNotFound, member.request(http.MethodGet, "sources", "", nil).Code)

	retry := c.change(failed, "retry")
	require.Equal(t, registered.CandidateVersionID, retry.CandidateVersionID)
	retryJob := c.job(retry.CandidateVersionID)
	require.NotEqual(t, j.BusinessID, retryJob.BusinessID)
	c.run(j)
	c.run(retryJob)
	require.Equal(t, "ready", c.current(retry.ID).Status)
	c.change(c.current(retry.ID), "publish")
	shared := c.search("红色烟火束")
	require.Len(t, shared.Items, 1)
	require.Equal(t, http.StatusNotFound, member.request(http.MethodPost, "resolve-citation", uuid.NewString(), shared.Items[0].Reference).Code)
	require.Equal(t, "unavailable", other.resolve(shared.Items[0].Reference).Status)
	// Two active sources in one project can be paged without exposing the other library.
	another := c.asset(lib, "场记备忘", "夜间场次")
	c.register(another, 1, uuid.NewString())
	var first, second evidence.TextPage
	c.read("sources?limit=1", nil, &first)
	require.Len(t, first.Items, 1)
	require.NotNil(t, first.Next)
	c.read("sources?limit=1&cursor="+first.Next.String(), nil, &second)
	require.Len(t, second.Items, 1)
	require.Nil(t, second.Next)
	require.ElementsMatch(t, []uuid.UUID{registered.ID, another}, []uuid.UUID{first.Items[0].ID, second.Items[0].ID})
	empty := c.asset(lib, "空白候选", "  　  ")
	candidate := c.register(empty, 1, uuid.NewString())
	c.run(c.job(candidate.CandidateVersionID))
	emptyFailed := c.current(candidate.ID)
	require.Equal(t, "failed", emptyFailed.Status)
	require.Equal(t, "empty_text", emptyFailed.Failure)
	rejected := c.request(http.MethodPost, "sources/"+candidate.ID.String()+"/retry", uuid.NewString(), evidence.TextTransition{VersionID: candidate.CandidateVersionID, ExpectedRevision: emptyFailed.Revision})
	require.Equal(t, http.StatusConflict, rejected.Code, rejected.Body.String())
}

func TestProjectTextConcurrentPublicationAndRecycleRequireFreshGrant(t *testing.T) {
	c, lib := projectTextFixture(t)
	asset := c.asset(lib, "演员通告", "云杉山口的钟声")
	queue := c.register(asset, 1, uuid.NewString())
	job := c.job(queue.CandidateVersionID)
	c.run(job)
	ready := c.current(queue.ID)
	key := uuid.NewString()
	target := "sources/" + queue.ID.String() + "/publish"
	in := evidence.TextTransition{ExpectedRevision: ready.Revision, VersionID: ready.CandidateVersionID}
	var wg sync.WaitGroup
	var responses [2]*httptest.ResponseRecorder
	for i := range responses {
		wg.Go(func() { responses[i] = c.request(http.MethodPost, target, key, in) })
	}
	wg.Wait()
	for _, r := range responses {
		require.Equal(t, http.StatusOK, r.Code, r.Body.String())
	}
	require.JSONEq(t, responses[0].Body.String(), responses[1].Body.String())
	published := c.current(queue.ID)
	require.Equal(t, ready.Revision+1, published.Revision)
	stale := c.request(http.MethodPost, "sources/"+queue.ID.String()+"/withdraw", uuid.NewString(), workspacehttp.ProjectKnowledgeWithdrawal{ExpectedRevision: ready.Revision})
	require.Equal(t, http.StatusConflict, stale.Code, stale.Body.String())
	hits := c.search("云杉山口")
	require.Len(t, hits.Items, 1)
	ref := hits.Items[0].Reference
	lifecycleFixtureSQL(t, c.db, "UPDATE media.library_item SET catalog_state='trashed',trashed_at=now(),revision=revision+1 WHERE id=?", asset)
	require.Empty(t, c.resolve(ref).Items)
	lifecycleFixtureSQL(t, c.db, "UPDATE media.library_item SET catalog_state='active',trashed_at=NULL,revision=revision+1 WHERE id=?", asset)
	c.run(job)
	require.Empty(t, c.resolve(ref).Items)
	restored := c.register(asset, 3, uuid.NewString())
	require.NotEqual(t, queue.CandidateVersionID, restored.CandidateVersionID)
	c.run(c.job(restored.CandidateVersionID))
	c.change(c.current(restored.ID), "publish")
	replacement := c.search("云杉山口")
	require.Len(t, replacement.Items, 1)
	require.NotEqual(t, ref.Version, replacement.Items[0].Version)
	require.Empty(t, c.resolve(ref).Items)
}

func TestProjectTextFiltersTaskStateAndRetriesOnlyCurrentAttempt(t *testing.T) {
	c, library := projectTextFixture(t)
	asset := c.asset(library, "分镜检查", "转场使用水面倒影")
	registered := c.register(asset, 1, uuid.NewString())
	original := c.job(registered.CandidateVersionID)
	lifecycleFixtureSQL(t, c.db, `INSERT INTO infra.task_work(service_owner,kind,business_id,next_run_at,failed_at)
		VALUES('execution',?,?,statement_timestamp(),statement_timestamp())`, original.Kind, original.BusinessID)

	var page evidence.TextPage
	c.read("sources?kind=project_text&view=maintenance&status=failed&limit=1", nil, &page)
	require.Empty(t, page.Items)
	require.Equal(t, "queued", c.current(asset).Status)

	lifecycleFixtureSQL(t, c.db, `UPDATE infra.task_work SET failed_at=statement_timestamp()
		WHERE service_owner='legacy' AND kind=? AND business_id=?`, original.Kind, original.BusinessID)
	c.read("sources?kind=project_text&view=maintenance&status=failed&limit=1", nil, &page)
	require.Len(t, page.Items, 1)
	require.Equal(t, asset, page.Items[0].ID)
	require.Equal(t, "temporarily_unavailable", page.Items[0].Failure)
	var readerPage evidence.TextPage
	c.read("sources?kind=project_text&status=failed", nil, &readerPage)
	require.Len(t, readerPage.Items, 1)
	require.Empty(t, readerPage.Items[0].Failure)

	retried := c.change(c.current(asset), "retry")
	require.Equal(t, "queued", retried.Status)
	require.Equal(t, registered.CandidateVersionID, retried.CandidateVersionID)
	current := c.job(retried.CandidateVersionID)
	require.Equal(t, retried.CandidateVersionID.String()+"/2", current.BusinessID)
	c.run(original)
	require.Equal(t, "queued", c.current(asset).Status)
	c.run(current)
	require.Equal(t, "ready", c.current(asset).Status)
}
