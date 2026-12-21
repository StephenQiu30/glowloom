package application

import (
	"context"
	"errors"
	"path"
	"strings"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

// ErrPreviewUnavailable is a visible item with no safe preview object.
var ErrPreviewUnavailable = errors.New("media preview unavailable")

// PreviewAccess checks the current request's scope, including read-only membership
// and archive status. The composition root supplies it for user-facing handlers.
type PreviewAccess func(context.Context, Actor) (previewOnly bool, err error)

func (p PreviewAccess) restricted(ctx context.Context, actor Actor) (bool, error) {
	if p == nil {
		// Non-request consumers can use the standalone reader without a session.
		if actor.SessionID != uuid.Nil && actor.ScopeID != uuid.Nil {
			return true, ErrUnavailable
		}
		return false, nil
	}
	return p(ctx, actor)
}

func (p PreviewAccess) requireOriginal(ctx context.Context, actor Actor) error {
	restricted, err := p.restricted(ctx, actor)
	if err != nil {
		return err
	}
	if restricted {
		return ErrForbidden
	}
	return nil
}

// WithPreviewAccess binds the exact session and creation scope for each preview.
func (q *AssetQuery) WithPreviewAccess(p PreviewAccess) *AssetQuery {
	q.access = p
	return q
}

// WithPreviewAccess also enforces the original-download boundary on library items.
func (q *LibraryMediaQuery) WithPreviewAccess(p PreviewAccess) *LibraryMediaQuery {
	q.access = p
	return q
}

// WithPreviewAccess checks current permission on both sides of the object read.
func (s *AssetDownloads) WithPreviewAccess(p PreviewAccess) *AssetDownloads {
	s.access = p
	return s
}

// WithPreviewAccess protects user-facing document downloads.
func (s *DocumentSources) WithPreviewAccess(p PreviewAccess) *DocumentSources {
	s.access = p
	return s
}

type previewReader interface {
	FindRenditions(context.Context, Actor, uuid.UUID, uuid.UUID) ([]domain.Rendition, error)
}

func (q *AssetQuery) previewObject(ctx context.Context, actor Actor, asset domain.MediaAsset) (*domain.ObjectLocation, string, error) {
	only, err := q.access.restricted(ctx, actor)
	if err != nil {
		return nil, "", err
	}
	if !only {
		return asset.ObjectLocation, asset.ObjectKey, nil
	}
	reader, ok := q.store.(previewReader)
	if !ok {
		return nil, "", ErrPreviewUnavailable
	}
	rends, err := reader.FindRenditions(ctx, actor, asset.ProjectID, asset.ID)
	if err != nil {
		return nil, "", err
	}
	selected, err := selectPreview(asset, rends)
	if err != nil {
		return nil, "", err
	}
	return selected.ObjectLocation, selected.ObjectKey, nil
}

func previewMIME(kind domain.RenditionKind) string {
	switch kind {
	case domain.RenditionThumb256, domain.RenditionThumb640, domain.RenditionPoster, domain.RenditionWaveform:
		return "image/png"
	case domain.RenditionProxy720p:
		return "video/mp4"
	case domain.RenditionAudioPreview:
		return "audio/mpeg"
	default:
		return ""
	}
}

// No original location, even if renamed or returned as an auxiliary rendition,
// may enter the response. Use only verified child objects of this asset.
func safeRendition(a domain.MediaAsset, r domain.Rendition) bool {
	l := r.ObjectLocation
	if r.MediaAssetID != a.ID || r.IsDelete || r.Validate() != nil || !l.Readable(r.ObjectKey) ||
		r.ObjectKey == a.ObjectKey || a.ObjectLocation == nil || l.ID == a.ObjectLocation.ID ||
		l.SHA256 == nil || !copySHA(l.SHA256) || a.SHA256 == nil || !copySHA(a.SHA256) ||
		*l.SHA256 == *a.SHA256 || l.ByteSize == nil || *l.ByteSize < 1 {
		return false
	}
	switch a.Kind {
	case domain.KindImage:
		if r.Kind != domain.RenditionThumb256 && r.Kind != domain.RenditionThumb640 {
			return false
		}
	case domain.KindVideo:
		if r.Kind != domain.RenditionPoster && r.Kind != domain.RenditionProxy720p {
			return false
		}
	case domain.KindAudio:
		if r.Kind != domain.RenditionWaveform && r.Kind != domain.RenditionAudioPreview {
			return false
		}
	default:
		return false
	}
	ext := path.Ext(r.ObjectKey)
	mime := previewMIME(r.Kind)
	prefix := strings.TrimSuffix(a.ObjectKey, path.Ext(a.ObjectKey)) + "/"
	return r.ObjectKey == prefix+string(r.Kind)+ext && renditionCopyMIME(ext) == mime &&
		l.MIMEType != nil && *l.MIMEType == mime
}

func selectPreview(asset domain.MediaAsset, renditions []domain.Rendition) (domain.Rendition, error) {
	var preferred []domain.RenditionKind
	switch asset.Kind {
	case domain.KindImage:
		preferred = []domain.RenditionKind{domain.RenditionThumb640, domain.RenditionThumb256}
	case domain.KindVideo:
		preferred = []domain.RenditionKind{domain.RenditionProxy720p}
	case domain.KindAudio:
		preferred = []domain.RenditionKind{domain.RenditionAudioPreview}
	}
	for _, kind := range preferred {
		for _, r := range renditions {
			if r.Kind == kind && safeRendition(asset, r) {
				return r, nil
			}
		}
	}
	return domain.Rendition{}, ErrPreviewUnavailable
}
