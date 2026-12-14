package application

import (
	"context"

	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"

	"github.com/google/uuid"

	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

// MediaFactsResolver loads live, versioned project facts outside Canvas locks.
type MediaFactsResolver func(context.Context, []uuid.UUID) (map[uuid.UUID]media.AssetSummary, error)

// SubjectResolver resolves only fixed subject versions outside the commit lock.
type SubjectResolver func(context.Context, string, string) (promptdomain.ReferenceSource, error)
type preparedMediaKey struct{}
type preparedSources struct {
	media    map[uuid.UUID]media.AssetSummary
	subjects []promptdomain.ReferenceSource
}

// PreparedSubjects returns versioned source facts for the current candidate.
func PreparedSubjects(ctx context.Context) []promptdomain.ReferenceSource {
	sources, _ := ctx.Value(preparedMediaKey{}).(preparedSources)
	return sources.subjects
}

type mediaPreparation interface {
	PrepareYjsMedia(context.Context, DocumentDTO) (map[uuid.UUID]media.AssetSummary, error)
}

// ReadPreparedMedia returns a previously resolved media fact from the request context.
func ReadPreparedMedia(ctx context.Context, id uuid.UUID) (media.AssetSummary, bool) {
	facts, _ := ctx.Value(preparedMediaKey{}).(preparedSources)
	fact, ok := facts.media[id]
	return fact, ok
}

func (s *YjsService) prepareMedia(ctx context.Context, before, document DocumentDTO) (preparedSources, error) {
	var facts preparedSources
	var err error
	if reader, ok := s.store.(mediaPreparation); ok {
		facts.media, err = reader.PrepareYjsMedia(ctx, ReferenceProjection(before, document))
		if err != nil {
			return facts, err
		}
	}
	if access, ok := ReadAccessAdmission(ctx); ok && access.SubjectFacts != nil {
		facts.subjects, err = ResolveDocumentSubjects(ctx, document, access.SubjectFacts)
	}
	return facts, err
}

// ResolveDocumentSubjects deduplicates version pins from nodes and prompt references.
func ResolveDocumentSubjects(ctx context.Context, d DocumentDTO, resolve SubjectResolver) ([]promptdomain.ReferenceSource, error) {
	seen := map[[2]string]bool{}
	var out []promptdomain.ReferenceSource
	add := func(id, v string) error {
		k := [2]string{id, v}
		if seen[k] {
			return nil
		}
		source, err := resolve(ctx, id, v)
		if err != nil {
			return err
		}
		if source.SourceID != id || source.SourceVersion != v || source.Kind != "subject" {
			return promptdomain.ErrReferenceUnavailable
		}
		seen[k] = true
		out = append(out, source)
		return nil
	}
	for _, n := range d.Nodes {
		if p := n.Config.Subject; p != nil && p.SubjectID != nil && p.VersionID != nil {
			if err := add(p.SubjectID.String(), p.VersionID.String()); err != nil {
				return nil, err
			}
		}
		drafts := []*promptdomain.Draft{n.Config.Composer}
		if n.Config.Draft != nil {
			drafts = append(drafts, n.Config.Draft.Composer)
		}
		for _, draft := range drafts {
			if draft == nil {
				continue
			}
			for _, ref := range draft.References {
				if ref.Source.Kind == "subject" {
					if err := add(ref.Source.SourceID, ref.Source.SourceVersion); err != nil {
						return nil, err
					}
				}
			}
		}
	}
	return out, nil
}

// ReferenceProjection includes the previous media binding because a compound
// edit can change editor files before replacing the node's media identity.
// These intermediate references are checked by the projection transaction.
func ReferenceProjection(before, after DocumentDTO) DocumentDTO {
	nodes := make([]NodeDTO, 0, len(before.Nodes)+len(after.Nodes))
	nodes = append(nodes, before.Nodes...)
	after.Nodes = append(nodes, after.Nodes...)
	return after
}
