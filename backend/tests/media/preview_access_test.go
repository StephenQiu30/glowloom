package media_test

import (
	"context"
	"path"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

type previewAssetReader struct {
	readStore
	rends []domain.Rendition
}

func (r previewAssetReader) FindRenditions(context.Context, media.Actor, uuid.UUID, uuid.UUID) ([]domain.Rendition, error) {
	return r.rends, nil
}

func TestReadOnlyPreviewNeverFallsBackToOriginal(t *testing.T) {
	ctx := t.Context()
	a := routedReadImage()
	a.ObjectLocation = readLocation("cos-first", a.ObjectKey)
	viewer := media.Actor{ID: uuid.New(), ScopeID: uuid.New(), SessionID: uuid.New()}
	only := func(context.Context, media.Actor) (bool, error) { return true, nil }
	scope := domain.LibraryScope{Kind: domain.LibraryProject, ProjectID: &a.ProjectID}
	child := func(kind domain.RenditionKind) domain.Rendition {
		key := strings.TrimSuffix(a.ObjectKey, path.Ext(a.ObjectKey)) + "/" + string(kind) + ".png"
		now := time.Now()
		location := readLocation("cos-main", key)
		size, mime, hash := int64(324), "image/png", strings.Repeat("a", 64)
		location.MIMEType, location.ByteSize, location.SHA256 = &mime, &size, &hash
		return domain.Rendition{ID: uuid.New(), MediaAssetID: a.ID, Kind: kind, ObjectKey: key, ObjectLocation: location, ByteSize: &size, CreateTime: now, UpdateTime: now}
	}
	thumb := child(domain.RenditionThumb640)
	bad := child(domain.RenditionThumb256)
	bad.ObjectLocation.ID = a.ObjectLocation.ID
	foreign := child(domain.RenditionThumb640)
	foreign.MediaAssetID = uuid.New()
	aliased := child(domain.RenditionThumb256)
	aliased.ObjectKey, aliased.ObjectLocation = a.ObjectKey, a.ObjectLocation
	unverified := child(domain.RenditionThumb256)
	unverified.ObjectLocation.SHA256 = nil
	noType := child(domain.RenditionThumb256)
	noType.ObjectLocation.MIMEType = nil
	empty := child(domain.RenditionThumb256)
	*empty.ByteSize = 0
	identical := child(domain.RenditionThumb256)
	identical.ObjectLocation.SHA256 = a.SHA256
	nested := child(domain.RenditionThumb640)
	nested.ObjectKey = strings.Replace(nested.ObjectKey, "/thumb_640.png", "/other/thumb_640.png", 1)
	nested.ObjectLocation.Ref.Key = nested.ObjectKey
	objects := &routedReadObjects{grants: map[domain.ObjectRef]media.AccessGrant{
		thumb.ObjectLocation.Ref: {URL: "https://example.invalid/preview", ExpiresAt: time.Now().Add(time.Minute)},
	}}
	library := func(rends []domain.Rendition) *media.LibraryMediaQuery {
		return media.NewRoutedLibraryMediaQuery(routedLibraryReader{file: media.LibraryMediaFile{Asset: a, Renditions: rends}}, objects, objects, time.Minute).WithPreviewAccess(only)
	}
	for _, rends := range [][]domain.Rendition{nil, {bad}, {foreign}, {nested}, {aliased}, {unverified}, {noType}, {empty}, {identical}, {child(domain.RenditionPoster)}} {
		reader := previewAssetReader{readStore{asset: a}, rends}
		_, err := media.NewRoutedAssetQuery(reader, objects, time.Minute).WithPreviewAccess(only).Preview(ctx, viewer, a.ProjectID, a.ID)
		require.ErrorIs(t, err, media.ErrPreviewUnavailable)
		_, err = library(rends).Preview(ctx, viewer, scope, a.ID)
		require.ErrorIs(t, err, media.ErrPreviewUnavailable)
	}
	_, _, err := library(nil).Download(ctx, viewer, scope, a.ID)
	require.ErrorIs(t, err, media.ErrForbidden)
	_, err = media.NewAssetDownloads(readStore{asset: a}, objects).WithPreviewAccess(only).Open(ctx, viewer, a.ProjectID, a.ID)
	require.ErrorIs(t, err, media.ErrForbidden)
	require.Zero(t, objects.calls)
	result, err := library([]domain.Rendition{thumb, bad, child(domain.RenditionPoster)}).Preview(ctx, viewer, scope, a.ID)
	require.NoError(t, err)
	require.Len(t, result.Renditions, 1)
	require.Equal(t, 1, objects.calls)
	require.Equal(t, result.URL, result.Renditions[0].URL)
	require.Equal(t, "https://example.invalid/preview", result.URL)
}

func TestPreviewRechecksDowngradeBeforeReturningGrant(t *testing.T) {
	ctx := t.Context()
	a := routedReadImage()
	a.ObjectLocation = readLocation("cos-first", a.ObjectKey)
	actor := media.Actor{ID: uuid.New(), ScopeID: uuid.New(), SessionID: uuid.New()}
	restricted := false
	access := func(context.Context, media.Actor) (bool, error) { return restricted, nil }
	objects := &routedReadObjects{onSign: func() { restricted = true }, grants: map[domain.ObjectRef]media.AccessGrant{
		a.ObjectLocation.Ref: {URL: "https://example.invalid/private", ExpiresAt: time.Now().Add(time.Minute)},
	}}
	query := media.NewRoutedAssetQuery(previewAssetReader{readStore{asset: a}, nil}, objects, time.Minute).WithPreviewAccess(access)
	result, err := query.Preview(ctx, actor, a.ProjectID, a.ID)
	require.ErrorIs(t, err, media.ErrPreviewUnavailable)
	require.Empty(t, result.URL)
	restricted = false
	library := media.NewRoutedLibraryMediaQuery(routedLibraryReader{file: media.LibraryMediaFile{Asset: a}}, objects, objects, time.Minute).WithPreviewAccess(access)
	page, err := library.Preview(ctx, actor, domain.LibraryScope{Kind: domain.LibraryProject, ProjectID: &a.ProjectID}, a.ID)
	require.Error(t, err)
	require.Empty(t, page.URL)
}
