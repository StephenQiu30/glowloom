package subject_test

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	gormpostgres "gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pgoperation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"

	"github.com/StephenQiu30/glowloom-server/backend/tests/schemafixture"
)

// This fresh legacy-shaped SQL fixture intentionally permits metadata IDs to
// differ from asset IDs. It never weakens an existing schema or reads real data.
func sourceCataloguePostgres(t *testing.T) *gorm.DB {
	t.Helper()
	dsn := os.Getenv("GLOWLOOM_TEST_SUBJECT_SOURCE_DB_DSN")
	if dsn == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("CI requires the isolated subject-source PostgreSQL database")
		}
		t.Skip("requires a fresh loopback subject-source fixture database")
	}
	u, err := url.Parse(dsn)
	if err != nil || (u.Scheme != "postgres" && u.Scheme != "postgresql") || !strings.HasPrefix(u.Path, "/glowloom_subject_source_") || strings.Contains(strings.TrimPrefix(u.Path, "/"), "/") {
		t.Fatal("requires an isolated subject-source database")
	}
	host := u.Hostname()
	ip := net.ParseIP(host)
	if host != "localhost" && (ip == nil || !ip.IsLoopback()) {
		t.Fatal("subject-source fixture requires loopback PostgreSQL")
	}
	for key := range u.Query() {
		if key != "sslmode" {
			t.Fatal("unexpected source fixture connection override")
		}
	}
	db, err := gorm.Open(gormpostgres.Open(dsn), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal("open isolated subject-source PostgreSQL")
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	fixtureName := "glowloom_subject_source_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := db.Exec(`CREATE DATABASE ` + fixtureName).Error; err != nil {
		t.Fatal("create owned source catalogue database", err)
	}
	t.Log("owned source catalogue fixture database", fixtureName)
	admin := db
	t.Cleanup(func() {
		if err := admin.Exec(`DROP DATABASE ` + fixtureName + ` WITH (FORCE)`).Error; err != nil {
			t.Error("drop owned source catalogue database", fixtureName, err)
		}
	})
	u.Path = "/" + fixtureName
	db, err = gorm.Open(gormpostgres.Open(u.String()), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		t.Fatal(err)
	}
	fixtureSQL, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = fixtureSQL.Close() })
	const ddl = `CREATE SCHEMA workspace;CREATE SCHEMA media;CREATE SCHEMA operation;CREATE SCHEMA ai;CREATE SCHEMA identity;
 CREATE TABLE identity."user"(id uuid PRIMARY KEY);
 CREATE TABLE workspace.creation_scope(id uuid PRIMARY KEY);
 CREATE TABLE workspace.project(id uuid PRIMARY KEY,org_id uuid,owner_scope_id uuid,status text DEFAULT 'active',is_delete boolean DEFAULT false);
 CREATE TABLE media.library(id uuid PRIMARY KEY,kind text,org_id uuid,project_id uuid,personal_actor_id uuid,revision bigint DEFAULT 0);
 CREATE TABLE media.library_item(id uuid PRIMARY KEY,library_id uuid,asset_id uuid,plain_text text,folder_id uuid,title text,category text DEFAULT 'material',tags jsonb DEFAULT '[]',source_label text DEFAULT '',note text DEFAULT '',favorite boolean DEFAULT false,catalog_state text DEFAULT 'active',trashed_at timestamptz,position bigint DEFAULT 0,revision bigint DEFAULT 1,create_time timestamptz DEFAULT now(),update_time timestamptz DEFAULT now(),purged_at timestamptz);
 CREATE TABLE media.media_asset(id uuid PRIMARY KEY,project_id uuid,personal_org_id uuid,personal_actor_id uuid,kind text,origin text,status text,object_key text,object_location_id uuid NOT NULL,file_name text,mime_type text,byte_size bigint,sha256 text,width int,height int,duration_ms int,source_operation_id uuid,source_ai_request_id uuid,provider_key text,model_key text,region text,moderation_status text,aigc_marked boolean DEFAULT false,contains_real_person boolean DEFAULT false,consent_record_id uuid,revision int DEFAULT 1,create_time timestamptz DEFAULT now(),update_time timestamptz DEFAULT now(),is_delete boolean DEFAULT false);
 CREATE TABLE media.purge_item(item_id uuid,status text);
 CREATE TABLE operation.operation(id uuid PRIMARY KEY,project_id uuid,capability text,mode text,status text,origin text DEFAULT 'canvas',confirmed_by uuid,is_delete boolean DEFAULT false);
 CREATE TABLE operation.operation_output(id uuid PRIMARY KEY,project_id uuid,operation_id uuid,media_asset_id uuid,kind text DEFAULT 'media',moderation_status text DEFAULT 'passed',create_time timestamptz DEFAULT now(),update_time timestamptz DEFAULT now(),is_delete boolean DEFAULT false);
 CREATE TABLE operation.operation_input(operation_id uuid,text_value text,seq_no int DEFAULT 0,is_delete boolean DEFAULT false);
 CREATE TABLE operation.prompt_submission(operation_id uuid,project_id uuid,actor_id uuid);
 CREATE TABLE operation.quote_request(org_id uuid,actor_id uuid,result jsonb);
 CREATE TABLE operation.personal_history_record(actor_id uuid,org_id uuid,scope_id uuid,operation_id uuid,deleted_at timestamptz);
 CREATE TABLE operation.personal_history_output(actor_id uuid,org_id uuid,scope_id uuid,operation_id uuid,output_id uuid,revision bigint DEFAULT 0,favorite boolean DEFAULT false,deleted_at timestamptz);`
	if err := db.Exec(ddl).Error; err != nil {
		t.Fatal(err)
	}
	schema, err := schemafixture.Read("../../db/schema.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"storage_profile", "object_location", "rendition"} {
		definition := regexp.MustCompile(`(?s)CREATE TABLE media\.` + table + ` \(.*?\n\);`).Find(schema)
		if len(definition) == 0 {
			t.Fatal("canonical storage fixture definition missing", table)
		}
		if err := db.Exec(string(definition)).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Exec(`ALTER TABLE media.` + table + ` ADD PRIMARY KEY(id)`).Error; err != nil {
			t.Fatal(err)
		}
	}
	// Include the new read-side dependencies from the canonical schema. The
	// legacy-shaped media tables above remain intentional metadata fixtures.
	for _, table := range []string{"account", "model", "request", "quote", "creation", "output", "history"} {
		definition := regexp.MustCompile(`(?s)CREATE TABLE ai\.` + table + ` \(.*?\n\);`).Find(schema)
		if len(definition) == 0 {
			t.Fatal("canonical AI fixture definition missing", table)
		}
		if err := db.Exec(string(definition)).Error; err != nil {
			t.Fatal(err)
		}
	}
	return db
}

type catalogueAccess struct {
	tx               *gorm.DB
	target, personal identity.Principal
}

func (a catalogueAccess) CheckActor(_ context.Context, actor media.Actor) error {
	if actor != mediaBoundaryActor(a.target) && actor != mediaBoundaryActor(a.personal) {
		return identity.ErrForbidden
	}
	return nil
}
func (a catalogueAccess) AuthorizePersonal(_ context.Context, actor media.Actor, _ bool) error {
	if actor != mediaBoundaryActor(a.personal) {
		return identity.ErrForbidden
	}
	return nil
}
func (a catalogueAccess) AuthorizeProject(_ context.Context, actor media.Actor, id uuid.UUID, write bool) error {
	if actor != mediaBoundaryActor(a.target) {
		return identity.ErrForbidden
	}
	var found int64
	err := a.tx.Raw(`SELECT count(*) FROM workspace.project WHERE id=? AND org_id=? AND owner_scope_id=? AND NOT is_delete AND (status='active' OR status='archived' AND NOT ?)`, id, actor.OrgID, actor.ScopeID, write).Scan(&found).Error
	if err != nil {
		return err
	}
	if found != 1 {
		return media.ErrNotFound
	}
	return nil
}
func (a catalogueAccess) AuthorizeCopyTarget(ctx context.Context, actor media.Actor, id uuid.UUID) error {
	return a.AuthorizeProject(ctx, actor, id, true)
}
func (a catalogueAccess) Authorize(ctx context.Context, actor media.Actor, id uuid.UUID, write bool) (media.LibraryProjectFacts, error) {
	err := a.AuthorizeProject(ctx, actor, id, write)
	return media.LibraryProjectFacts{ProjectID: id, OrgID: actor.OrgID, Revision: 1}, err
}
func (catalogueAccess) TouchContent(context.Context, media.Actor, uuid.UUID, int64) (int64, error) {
	return 0, media.ErrUnavailable
}

func TestSubjectCatalogueRealPostgresMixedPagingProvenanceAndLegacyMetadata(t *testing.T) {
	database := sourceCataloguePostgres(t)
	target := identity.Principal{ID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New(), SessionID: uuid.New(), CredentialEpoch: 1}
	personal := target
	personal.OrgID = uuid.New()
	personal.ScopeID = uuid.New()
	access := func(tx *gorm.DB) catalogueAccess { return catalogueAccess{tx: tx, target: target, personal: personal} }
	library := pgmedia.NewScopedLibraryStore(database, func(tx *gorm.DB) media.LibraryProjectAccess { return access(tx) }, time.Now, func(tx *gorm.DB) media.ScopeAccess { return access(tx) })
	store := pgmedia.NewSubjectCatalogueStore(database, library, func(*gorm.DB) media.SubjectSourceActor { return &sourceActorFake{personal: personal} }, pgworkspace.ReadableProjectsForScope, pgoperation.SubjectSourceOutputs)
	personalID, _ := (mediadomain.LibraryScope{Kind: mediadomain.LibraryPersonal}).Identity(personal.OrgID, personal.ID)
	project, otherReadableProject, foreignProject := uuid.New(), uuid.New(), uuid.New()
	if err := database.Exec(`INSERT INTO workspace.project(id,org_id,owner_scope_id) VALUES(?,?,?),(?,?,?),(?,?,?)`,
		project, target.OrgID, target.ScopeID, otherReadableProject, target.OrgID, target.ScopeID, foreignProject, target.OrgID, uuid.New()).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`INSERT INTO media.library(id,kind,org_id,personal_actor_id) VALUES(?,'personal',?,?)`, personalID, personal.OrgID, personal.ID).Error; err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 10, 28, 0, 0, 0, 0, time.UTC)
	upload, metadata := uuid.New(), uuid.New()
	key := fmt.Sprintf("personal/%s/%s/image/2026/10/%s.png", personal.OrgID, personal.ID, upload)
	locationID := seedSubjectLocation(t, database, key, "test-main", "subject-fixture")
	if err := database.Exec(`INSERT INTO media.media_asset(id,personal_org_id,personal_actor_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,sha256,width,height,moderation_status,create_time,update_time) VALUES(?,?,?,'image','upload','ready',?,?,'原生8K.png','image/png',20,?,8192,8192,'passed',?,?)`, upload, personal.OrgID, personal.ID, key, locationID, strings.Repeat("a", 64), base.Add(10*time.Minute), base.Add(10*time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`INSERT INTO media.library_item(id,library_id,asset_id,title,favorite,create_time,update_time) VALUES(?,?,?,'旧元数据标题',true,?,?)`, metadata, personalID, upload, base.Add(10*time.Minute), base.Add(10*time.Minute)).Error; err != nil {
		t.Fatal(err)
	}
	type output struct{ id, operation, asset uuid.UUID }
	seed := func(p, initiator uuid.UUID, channel, capability, mode, kind string, minute int) output {
		t.Helper()
		result := output{id: uuid.New(), operation: uuid.New(), asset: uuid.New()}
		if err := database.Exec(`INSERT INTO operation.operation(id,project_id,capability,mode,status,confirmed_by) VALUES(?,?,?,?,'completed',?)`, result.operation, p, capability, mode, target.ID).Error; err != nil {
			t.Fatal(err)
		}
		var receipt string
		switch channel {
		case "prompt":
			if err := database.Exec(`INSERT INTO operation.prompt_submission(operation_id,project_id,actor_id) VALUES(?,?,?)`, result.operation, p, initiator).Error; err != nil {
				t.Fatal(err)
			}
		case "batch":
			receipt = `{"items":[{"operation_id":"` + result.operation.String() + `"}]}`
		default:
			receipt = `{"operation_id":"` + result.operation.String() + `"}`
		}
		if receipt != "" {
			if err := database.Exec(`INSERT INTO operation.quote_request(org_id,actor_id,result)VALUES(?,?,?::jsonb)`, target.OrgID, initiator, receipt).Error; err != nil {
				t.Fatal(err)
			}
		}
		file := result.asset.String() + ".png"
		mime := "image/png"
		if kind == "video" {
			file = result.asset.String() + ".mp4"
			mime = "video/mp4"
		}
		key := fmt.Sprintf("projects/%s/%s/2026/10/%s", p, kind, file)
		at := base.Add(time.Duration(minute) * time.Minute)
		locationID := seedSubjectLocation(t, database, key, "test-main", "subject-fixture")
		if err := database.Exec(`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,sha256,width,height,source_operation_id,provider_key,model_key,region,moderation_status,aigc_marked,create_time,update_time) VALUES(?,?,?,'generated','ready',?,?,?,?,20,?,2,2,?,'fixture','fixture','domestic','passed',true,?,?)`, result.asset, p, kind, key, locationID, file, mime, strings.Repeat("b", 64), result.operation, at, at).Error; err != nil {
			t.Fatal(err)
		}
		if err := database.Exec(`INSERT INTO operation.operation_output(id,project_id,operation_id,media_asset_id,create_time,update_time) VALUES(?,?,?,?,?,?)`, result.id, p, result.operation, result.asset, at, at).Error; err != nil {
			t.Fatal(err)
		}
		return result
	}
	normal := seed(project, target.ID, "prompt", "image.generate", "text2image", "image", 3)
	upscale := seed(project, target.ID, "single", "image.upscale", "upscale", "image", 8)
	modeUpscale := seed(project, target.ID, "batch", "image.generate", "super_resolution", "image", 6)
	video := seed(project, target.ID, "single", "video.super_resolution", "text2video", "video", 7)
	other := seed(project, uuid.New(), "single", "image.generate", "text2image", "image", 11)
	foreign := seed(foreignProject, target.ID, "single", "image.generate", "text2image", "image", 12)
	deleted := seed(project, target.ID, "single", "image.generate", "text2image", "image", 13)
	trashed := seed(project, target.ID, "single", "image.generate", "text2image", "image", 14)
	wrongProjectReceipt := seed(project, target.ID, "prompt", "image.generate", "text2image", "image", 15)
	wrongOrgReceipt := seed(project, target.ID, "single", "image.generate", "text2image", "image", 16)
	unreviewed := seed(project, target.ID, "single", "image.generate", "text2image", "image", 17)
	if err := database.Exec(`UPDATE operation.prompt_submission SET project_id=? WHERE operation_id=?`, otherReadableProject, wrongProjectReceipt.operation).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`UPDATE operation.quote_request SET org_id=? WHERE result->>'operation_id'=?`, uuid.New(), wrongOrgReceipt.operation.String()).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`UPDATE operation.operation_output SET moderation_status='pending' WHERE id=?`, unreviewed.id).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`INSERT INTO operation.quote_request(org_id,actor_id,result) VALUES(?,?,jsonb_build_object('operation_id',?::text))`, target.OrgID, target.ID, normal.operation.String()).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`INSERT INTO operation.operation_input(operation_id,text_value,seq_no,is_delete) VALUES(?,?,2,false),(?,?,1,false),(?,?,0,true)`,
		normal.operation, "%_花朵", normal.operation, "前缀", normal.operation, "已删除的提示文本").Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`INSERT INTO operation.personal_history_output(actor_id,org_id,scope_id,operation_id,output_id,favorite) VALUES(?,?,?,?,?,true)`, target.ID, target.OrgID, target.ScopeID, upscale.operation, upscale.id).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`INSERT INTO operation.personal_history_record(actor_id,org_id,scope_id,operation_id,deleted_at) VALUES(?,?,?,?,now())`, target.ID, target.OrgID, target.ScopeID, deleted.operation).Error; err != nil {
		t.Fatal(err)
	}
	projectLibrary, _ := (mediadomain.LibraryScope{Kind: mediadomain.LibraryProject, ProjectID: &project}).Identity(target.OrgID, target.ID)
	if err := database.Exec(`INSERT INTO media.library(id,kind,org_id,project_id) VALUES(?,'project',?,?)`, projectLibrary, target.OrgID, project).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`INSERT INTO media.library_item(id,library_id,asset_id,title,catalog_state,trashed_at) VALUES(?,?,?,'回收站素材','trashed',now())`, trashed.asset, projectLibrary, trashed.asset).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`INSERT INTO operation.quote_request(org_id,actor_id,result) VALUES(?,?,?::jsonb)`, target.OrgID, target.ID, `{"operation_id":"not-a-uuid","items":false}`).Error; err != nil {
		t.Fatal(err)
	}
	query := media.SubjectCatalogueQuery{Kind: "image", Page: 1, PageSize: 2}
	page, err := store.List(t.Context(), mediaBoundaryActor(target), query)
	if err != nil || page.Total != 4 || len(page.Items) != 2 || page.Items[0].ID != upload || page.Items[1].ID != upscale.id || page.Items[0].Revision != 1 || page.Items[0].Title != "旧元数据标题" || !page.Items[0].Favorite {
		t.Fatal("mixed global first page/legacy metadata", page, err)
	}
	query.Page = 2
	page, err = store.List(t.Context(), mediaBoundaryActor(target), query)
	if err != nil || page.Total != 4 || len(page.Items) != 2 || page.Items[0].ID != modeUpscale.id || page.Items[1].ID != normal.id {
		t.Fatal("mixed global second page", page, err)
	}
	query.Page = 1
	query.Quality = "upscaled"
	page, err = store.List(t.Context(), mediaBoundaryActor(target), query)
	if err != nil || page.Total != 2 || len(page.Items) != 2 || !page.Items[0].Upscaled || page.Items[0].ID == upload {
		t.Fatal("native resolution was mistaken for processed upscale", page, err)
	}
	query.Quality = ""
	query.FavoriteOnly = true
	page, err = store.List(t.Context(), mediaBoundaryActor(target), query)
	if err != nil || page.Total != 2 || len(page.Items) != 2 {
		t.Fatal("mixed favorites were not filtered before paging", page, err)
	}
	query.FavoriteOnly = false
	query.Kind = "video"
	query.Quality = "upscaled"
	page, err = store.List(t.Context(), mediaBoundaryActor(target), query)
	if err != nil || page.Total != 1 || page.Items[0].ID != video.id {
		t.Fatal("real video upscale source", page, err)
	}
	query.Kind, query.Quality, query.Search = "image", "", "前缀 %_花朵"
	page, err = store.List(t.Context(), mediaBoundaryActor(target), query)
	if err != nil || page.Total != 1 || len(page.Items) != 1 || page.Items[0].ID != normal.id {
		t.Fatal("search did not match literal text in input order", page, err)
	}
	query.Search = "已删除的提示文本"
	page, err = store.List(t.Context(), mediaBoundaryActor(target), query)
	if err != nil || page.Total != 0 || len(page.Items) != 0 {
		t.Fatal("deleted input text was searchable", page, err)
	}
	for _, hidden := range []output{other, foreign, deleted, trashed, wrongProjectReceipt, wrongOrgReceipt, unreviewed} {
		if _, err := store.Detail(t.Context(), mediaBoundaryActor(target), hidden.id); !errors.Is(err, media.ErrNotFound) {
			t.Fatal("ineligible legacy output exposed", hidden, err)
		}
	}
	item, err := store.Detail(t.Context(), mediaBoundaryActor(target), upload)
	if err != nil || item.ID != upload || item.ID == metadata || item.Media.ID != upload || item.Source != "personal_asset" {
		t.Fatal("personal source identity used metadata id", item, err)
	}
	file, err := store.FindLibraryMedia(t.Context(), mediaBoundaryActor(personal), mediadomain.LibraryScope{Kind: mediadomain.LibraryPersonal}, upload)
	if err != nil || file.Asset.ID != upload || file.Asset.Personal == nil || file.Asset.Personal.ActorID != target.ID || len(file.Renditions) != 0 {
		t.Fatal("legacy metadata preview could not resolve original by asset", err)
	}
	if err := database.Transaction(func(tx *gorm.DB) error {
		selected, err := pgmedia.NewSubjectSourceStore(tx, library).FindSubjectSource(t.Context(), mediaBoundaryActor(personal), mediadomain.LibraryScope{Kind: mediadomain.LibraryPersonal}, upload)
		if err == nil && selected.Asset.ID != upload {
			return errors.New("selection loaded metadata identity")
		}
		return err
	}); err != nil {
		t.Fatal("legacy metadata original adoption failed", err)
	}
	if _, err := store.Detail(t.Context(), mediaBoundaryActor(target), metadata); !errors.Is(err, media.ErrNotFound) {
		t.Fatal("metadata id became public source identity", err)
	}
	if err := database.Exec(`UPDATE workspace.project SET status='archived' WHERE id=?`, project).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := store.Detail(t.Context(), mediaBoundaryActor(target), normal.id); err != nil {
		t.Fatal("archived read/source eligibility drifted", err)
	}
	if _, err := store.FindLibraryMedia(t.Context(), mediaBoundaryActor(target), mediadomain.LibraryScope{Kind: mediadomain.LibraryProject, ProjectID: &project}, normal.asset); err != nil {
		t.Fatal("archived original read failed", err)
	}
	request, gatewayAsset, model := uuid.New(), uuid.New(), uuid.New()
	gatewayKey := fmt.Sprintf("projects/%s/image/2026/10/%s.png", project, gatewayAsset)
	gatewayLocation := seedSubjectLocation(t, database, gatewayKey, "test-main", "subject-fixture")
	digest := strings.Repeat("c", 64)
	for _, step := range []struct {
		query string
		args  []any
	}{
		{`INSERT INTO workspace.creation_scope(id) VALUES(?)`, []any{target.ScopeID}},
		{`INSERT INTO ai.account(scope_id) VALUES(?)`, []any{target.ScopeID}},
		{`INSERT INTO ai.model(id,name,document) VALUES(?,'fixture','{}')`, []any{model}},
		{`INSERT INTO ai.quote(id,scope_id,actor_id,idempotency_key,input_hash,contract,expires_at) VALUES(?,?,?,'gateway-source',?,'{}',now())`, []any{request, target.ScopeID, target.ID, digest}},
		{`INSERT INTO ai.request(id,scope_id,actor_id,project_id,origin,idempotency_key,input_hash,model_id,contract,stream,deadline,state) VALUES(?,?,?,?,'workbench','gateway-source',?,?,'{}',false,now(),'settled')`, []any{request, target.ScopeID, target.ID, project, digest, model}},
		{`INSERT INTO ai.creation(id,scope_id,actor_id,project_id,presentation,input_hash,actor,confirm_key,state) VALUES(?,?,?,?,'{"final_prompt":"gateway source fixture"}',?,'{}',?,'accepted')`, []any{request, target.ScopeID, target.ID, project, digest, uuid.New()}},
		{`INSERT INTO media.media_asset(id,project_id,kind,origin,status,object_key,object_location_id,file_name,mime_type,byte_size,sha256,width,height,moderation_status,aigc_marked,source_ai_request_id,provider_key,model_key,region) VALUES(?,?,'image','generated','ready',?,?,'gateway.png','image/png',20,?,2,2,'passed',true,?,'fixture','fixture','domestic')`, []any{gatewayAsset, project, gatewayKey, gatewayLocation, digest, request}},
		{`INSERT INTO ai.output(request_id,asset_id,receipt_sha256,sha256,manifest_sha256,manifest,kind,state,summary) VALUES(?,?,?,?,?,'{}','image','ready','{}')`, []any{request, gatewayAsset, digest, digest, digest}},
	} {
		if err := database.Exec(step.query, step.args...).Error; err != nil {
			t.Fatal(err)
		}
	}
	item, err = store.Detail(t.Context(), mediaBoundaryActor(target), gatewayAsset)
	if err != nil || item.ID != gatewayAsset || item.ProjectID == nil || *item.ProjectID != project {
		t.Fatal("archived gateway output missing from source catalogue", item, err)
	}
	for _, state := range []struct {
		status  string
		deleted bool
	}{{"copying", false}, {"archived", true}} {
		if err := database.Exec(`UPDATE workspace.project SET status=?,is_delete=? WHERE id=?`, state.status, state.deleted, project).Error; err != nil {
			t.Fatal(err)
		}
		for _, id := range []uuid.UUID{normal.id, gatewayAsset} {
			if _, err := store.Detail(t.Context(), mediaBoundaryActor(target), id); !errors.Is(err, media.ErrNotFound) {
				t.Fatal("unreadable project output exposed", state, id, err)
			}
		}
		page, err = store.List(t.Context(), mediaBoundaryActor(target), media.SubjectCatalogueQuery{Kind: "image", Page: 1, PageSize: 2})
		if err != nil || page.Total != 1 || len(page.Items) != 1 || page.Items[0].ID != upload {
			t.Fatal("unreadable project affected personal source count or page", state, page, err)
		}
	}
	if err := database.Exec(`UPDATE workspace.project SET status='archived',is_delete=false WHERE id=?`, project).Error; err != nil {
		t.Fatal(err)
	}
	if err := database.Exec(`UPDATE operation.operation_output SET id=? WHERE id=?`, upload, normal.id).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := store.Detail(t.Context(), mediaBoundaryActor(target), upload); !errors.Is(err, media.ErrUnavailable) {
		t.Fatal("colliding source id selected arbitrary owner", err)
	}
}
