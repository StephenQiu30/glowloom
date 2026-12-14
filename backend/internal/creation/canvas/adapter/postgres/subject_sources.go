package postgres

import (
	"context"
	"strconv"

	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// DraftSourcesFactory keeps all pinned source checks in the canvas transaction.
type DraftSourcesFactory func(*gorm.DB) prompt.DraftSources

// WithDraftSources binds draft and subject reference owners through composition.
func (s *Store) WithDraftSources(factory DraftSourcesFactory) *Store {
	s.draftSources = factory
	return s
}

func (s *Store) validateComposerReferences(ctx context.Context, tx *gorm.DB, actor identity.Principal, project uuid.UUID, nodes []domain.Node) error {
	var sources prompt.DraftSources
	if s.draftSources != nil {
		sources = s.draftSources(tx)
	} else if s.independent {
		sources.Media = preparedMediaReader{}
		sources.Subjects = preparedSubjects{tx: tx, facts: application.PreparedSubjects(ctx)}
	}
	if err := application.ValidateSubjectNodes(ctx, actor, project, nodes, sources.Subjects); err != nil {
		return err
	}
	promptActor := canvasPromptReference(actor)
	for _, node := range nodes {
		if node.Config.Composer != nil {
			if err := sources.Validate(ctx, promptActor, project, *node.Config.Composer, false); err != nil {
				return err
			}
		}
		if domain.IsDraft(node) && node.Config.Draft.Composer != nil {
			if err := sources.Validate(ctx, promptActor, project, *node.Config.Draft.Composer, false); err != nil {
				return err
			}
		}
	}
	return nil
}

// CopySubjectSourcesFactory authorizes fixed pins against one unpublished copy target.
type CopySubjectSourcesFactory func(*gorm.DB, application.ProjectCopyBinding) prompt.SubjectSources

// WithSubjectSources supplies the copy owner; missing proofs fail closed for pinned nodes.
func (s *ProjectCopyStore) WithSubjectSources(factory CopySubjectSourcesFactory) *ProjectCopyStore {
	s.subjects = factory
	return s
}
func (s *ProjectCopyStore) copySubjectSources(tx *gorm.DB, binding application.ProjectCopyBinding) prompt.SubjectSources {
	if s.subjects == nil {
		return nil
	}
	return s.subjects(tx, binding)
}

type preparedSubjects struct {
	tx    *gorm.DB
	facts []promptdomain.ReferenceSource
}

func (s preparedSubjects) ResolveCanvasSubject(ctx context.Context, _ prompt.Actor, project uuid.UUID, id, v string) (promptdomain.ReferenceSource, error) {
	nodeID, e1 := uuid.Parse(id)
	revision, e2 := strconv.ParseInt(v, 10, 64)
	if e1 != nil || e2 != nil || nodeID.String() != id || revision < 1 || strconv.FormatInt(revision, 10) != v {
		return promptdomain.ReferenceSource{}, promptdomain.ErrReferenceUnavailable
	}
	node, err := ReadSubjectInput(ctx, s.tx, project, nodeID, revision)
	if err != nil {
		return promptdomain.ReferenceSource{}, err
	}
	return application.LocalReference(node)
}

func (s preparedSubjects) ResolveSubject(_ context.Context, _ prompt.Actor, _ uuid.UUID, id, v string) (promptdomain.ReferenceSource, bool, error) {
	for _, source := range s.facts {
		if source.SourceID == id && source.SourceVersion == v {
			return source, true, nil
		}
	}
	return promptdomain.ReferenceSource{}, false, nil
}
func (s preparedSubjects) ValidateBinding(_ context.Context, _ prompt.Actor, _ uuid.UUID, m promptdomain.SourceMedia, _ bool) error {
	for _, source := range s.facts {
		for _, binding := range source.Media {
			if m == binding && m.BindingID != "" {
				return nil
			}
		}
	}
	return promptdomain.ErrReferenceUnavailable
}
