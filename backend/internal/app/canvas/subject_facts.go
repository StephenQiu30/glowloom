package canvas

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"gorm.io/gorm"

	subjectwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/subject"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	prompt "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/application"
	domain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type subjectFactReader func(context.Context, identity.Principal, uuid.UUID, string, string) (domain.ReferenceSource, error)

func subjectReader(db *gorm.DB) subjectFactReader {
	return func(ctx context.Context, actor identity.Principal, project uuid.UUID, id, version string) (domain.ReferenceSource, error) {
		var out domain.ReferenceSource
		err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			reader := subjectwire.NewPromptSources(tx)
			a := prompt.Actor{ID: actor.ID, OrgID: actor.OrgID, ScopeID: actor.ScopeID, SessionID: actor.SessionID, CredentialEpoch: actor.CredentialEpoch}
			source, found, err := reader.ResolveSubject(ctx, a, project, id, version)
			if err != nil {
				return err
			}
			if !found {
				return domain.ErrReferenceUnavailable
			}
			for _, m := range source.Media {
				if err := reader.ValidateBinding(ctx, a, project, m, false); err != nil {
					return err
				}
			}
			out = source
			return nil
		})
		return out, err
	}
}
func (c *AuthorityClient) subjectResolver(grant *pb.ResolveMediaFactsRequest_Grant, socket *pb.AuthorizeSocketRequest) app.SubjectResolver {
	return func(ctx context.Context, id, version string) (domain.ReferenceSource, error) {
		var source domain.ReferenceSource
		req := &pb.ResolveMediaFactsRequest{SubjectId: id, SubjectVersion: version}
		if grant != nil {
			req.Caller = grant
		} else {
			req.Caller = &pb.ResolveMediaFactsRequest_Socket{Socket: socket}
		}
		call, cancel := c.credentials(ctx)
		defer cancel()
		reply, err := c.client.ResolveMediaFacts(call, req)
		if err != nil {
			return source, err
		}
		err = json.Unmarshal(reply.SubjectJson, &source)
		return source, err
	}
}
