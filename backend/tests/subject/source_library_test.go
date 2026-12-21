package subject_test

import (
	"context"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	subjecthttp "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

type sourceActorFake struct {
	personal identity.Principal
	err      error
	last     media.Actor
	write    bool
}

func (s *sourceActorFake) PersonalSourceActor(_ context.Context, actor media.Actor, write bool) (media.Actor, error) {
	s.last = actor
	s.write = write
	return mediaBoundaryActor(s.personal), s.err
}

func (s *sourceActorFake) TeamUploadProject(context.Context, media.Actor) (uuid.UUID, error) {
	return uuid.New(), s.err
}

type sourceLibraryFake struct {
	actor       media.Actor
	calls       int
	input       media.SubjectCatalogueQuery
	detail      *media.SubjectSourceItem
	detailCalls int
	disappear   bool
}

func (s *sourceLibraryFake) List(_ context.Context, actor media.Actor, q media.SubjectCatalogueQuery) (media.SubjectSourcePage, error) {
	s.calls++
	s.actor = actor
	s.input = q
	return media.SubjectSourcePage{CurrentActorID: actor.ID, CurrentScopeID: actor.ScopeID, Items: []media.SubjectSourceItem{}, Page: q.Page, PageSize: q.PageSize, Capabilities: media.SubjectSourceCapabilities{UpscaledFilter: true}}, nil
}
func (s *sourceLibraryFake) Detail(_ context.Context, actor media.Actor, id uuid.UUID) (media.SubjectSourceItem, error) {
	s.calls++
	s.actor = actor
	s.detailCalls++
	if s.disappear && s.detailCalls > 1 {
		return media.SubjectSourceItem{}, media.ErrNotFound
	}
	if s.detail != nil {
		return *s.detail, nil
	}
	return media.SubjectSourceItem{ID: id, Source: "personal_asset", Kind: "image", Title: "参考.png", CreatedAt: time.Now(), UpdatedAt: time.Now(), Media: media.SubjectSourceMedia{LibraryAssetSummary: media.LibraryAssetSummary{ID: id, Kind: "image", Revision: 1, ByteSize: 20, MIMEType: "image/png", FileName: "参考.png"}, Origin: "upload"}}, nil
}

type sourcePreviewFake struct {
	target media.Actor
	actor  media.Actor
	scope  mediadomain.LibraryScope
	id     uuid.UUID
	media  media.LibraryAssetSummary
	onRead func()
}

func (s *sourcePreviewFake) PreviewSource(_ context.Context, target, actor media.Actor, scope mediadomain.LibraryScope, id uuid.UUID) (media.LibraryMediaPreview, error) {
	s.target, s.actor, s.scope, s.id = target, actor, scope, id
	if s.onRead != nil {
		s.onRead()
	}
	return media.LibraryMediaPreview{Asset: s.media, URL: "https://example.test/private-source", ExpiresAt: time.Now().Add(time.Minute)}, nil
}

func TestSubjectSourcePreviewResolvesOwnerAndRechecksAfterSigning(t *testing.T) {
	target := identity.Principal{ID: uuid.New(), SessionID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New()}
	personal := target
	personal.OrgID = uuid.New()
	personal.ScopeID = uuid.New()
	actor := &sourceActorFake{personal: personal}
	repo := &sourceLibraryFake{}
	item, _ := repo.Detail(t.Context(), mediaBoundaryActor(target), uuid.New())
	repo.detail = &item
	repo.detailCalls = 0
	files := &sourcePreviewFake{media: item.Media.LibraryAssetSummary}
	service := media.NewSubjectLibrary(actor, repo, files)
	if _, err := service.Preview(t.Context(), mediaBoundaryActor(target), item.ID); err != nil || files.target != mediaBoundaryActor(target) || files.actor != mediaBoundaryActor(personal) || files.scope.Kind != mediadomain.LibraryPersonal || files.id != item.Media.ID {
		t.Fatal("personal source owner resolution", err)
	}
	project := uuid.New()
	item.ID = uuid.New()
	item.Source = "generated_output"
	item.ProjectID = &project
	item.Media.Origin = "generated"
	if _, err := service.Preview(t.Context(), mediaBoundaryActor(target), item.ID); err != nil || files.actor != mediaBoundaryActor(target) || files.scope.ProjectID == nil || *files.scope.ProjectID != project || files.id != item.Media.ID || files.id == item.ID {
		t.Fatal("generated output preview trusted source id as asset/owner", err)
	}
	repo.detailCalls = 0
	files.onRead = func() { repo.disappear = true }
	if _, err := service.Preview(t.Context(), mediaBoundaryActor(target), item.ID); !errors.Is(err, media.ErrNotFound) {
		t.Fatal("source deleted during signing leaked lease", err)
	}
}

func TestSubjectSourcesKeepTargetAuthoritySeparateFromPersonalOwner(t *testing.T) {
	target := identity.Principal{ID: uuid.New(), SessionID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New()}
	personal := target
	personal.ScopeID = uuid.New()
	personal.OrgID = uuid.New()
	actor := &sourceActorFake{personal: personal}
	repo := &sourceLibraryFake{}
	service := media.NewSubjectLibrary(actor, repo, nil)
	page, err := service.List(t.Context(), mediaBoundaryActor(target), media.SubjectCatalogueQuery{Kind: "image", Page: 2, PageSize: 12, FavoriteOnly: true, Quality: "upscaled"})
	if err != nil || page.CurrentScopeID != target.ScopeID || page.CurrentActorID != target.ID || repo.actor != mediaBoundaryActor(target) || actor.last != mediaBoundaryActor(target) || !repo.input.FavoriteOnly || repo.input.Page != 2 || repo.input.Quality != "upscaled" {
		t.Fatalf("source authority/query: %#v, %v", page, err)
	}
	if !page.Capabilities.UpscaledFilter {
		t.Fatal("real operation-based upscale filter unavailable")
	}
	actor.err = identity.ErrForbidden
	if _, err := service.List(t.Context(), mediaBoundaryActor(target), repo.input); !errors.Is(err, identity.ErrForbidden) || repo.calls != 1 {
		t.Fatal("revoked target reached source owner")
	}
	actor.err = nil
	actor.personal.ID = uuid.New()
	if _, err := service.SourceActor(t.Context(), mediaBoundaryActor(target), true); !errors.Is(err, media.ErrNotFound) {
		t.Fatal("server resolver changed actor identity")
	}
}

type sourceUploaderFake struct {
	project uuid.UUID
	calls   int
	actor   media.Actor
}

func (s *sourceUploaderFake) UploadSourceFor(c *gin.Context, a media.Actor, project uuid.UUID) {
	s.calls++
	s.actor = a
	s.project = project
	c.Status(201)
}

func TestSubjectSourceHTTPRejectsOwnerSelectionAndChecksUploadBeforeBody(t *testing.T) {
	gin.SetMode(gin.TestMode)
	target := identity.Principal{ID: uuid.New(), SessionID: uuid.New(), OrgID: uuid.New(), ScopeID: uuid.New()}
	personal := target
	personal.OrgID = uuid.New()
	personal.ScopeID = uuid.New()
	actor := &sourceActorFake{personal: personal}
	repo := &sourceLibraryFake{}
	upload := &sourceUploaderFake{}
	router := gin.New()
	router.Use(func(c *gin.Context) { c.Set("principal", target) })
	subjecthttp.NewSourceHandler(media.NewSubjectLibrary(actor, repo, nil), upload).Register(router.Group("/api"))
	for _, query := range []string{"kind=image&scope=personal", "kind=image&actor_id=other", "kind=image&kind=video", "kind=text", "kind=image&page_size=121", "kind=image&quality=8k", "kind=audio&quality=upscaled"} {
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequestWithContext(t.Context(), "GET", "/api/subjects/sources?"+query, nil))
		if recorder.Code != 422 {
			t.Fatalf("unbounded %s: %d", query, recorder.Code)
		}
	}
	if repo.calls != 0 {
		t.Fatal("invalid query reached library")
	}
	filtered := httptest.NewRecorder()
	router.ServeHTTP(filtered, httptest.NewRequestWithContext(t.Context(), "GET", "/api/subjects/sources?kind=image&quality=upscaled&favorite_only=true", nil))
	if filtered.Code != 200 || repo.input.Quality != "upscaled" || !repo.input.FavoriteOnly {
		t.Fatal("real source filters lost", filtered.Code)
	}
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequestWithContext(t.Context(), "POST", "/api/subjects/sources/uploads", nil))
	if recorder.Code != 201 || upload.actor != mediaBoundaryActor(target) || upload.project == uuid.Nil || !actor.write {
		t.Fatal("upload did not retain authorized target")
	}
	actor.err = identity.ErrForbidden
	recorder = httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequestWithContext(t.Context(), "POST", "/api/subjects/sources/uploads", nil))
	if recorder.Code != 403 || upload.calls != 1 {
		t.Fatal("revoked target allowed multipart body handling")
	}
}
