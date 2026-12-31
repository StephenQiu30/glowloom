package canvas

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"

	"github.com/google/uuid"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"gorm.io/gorm"

	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pb "github.com/StephenQiu30/glowloom-server/backend/internal/gen/canvas"
	identitypg "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	media "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

var errUnboundConversationCanvas = errors.New("independent creation has no canvas binding")

// productionAccess is invoked after the owning workflow has authorized its
// task. Recheck project membership and capture the current revocation fences.
func (c *LifecycleClient) productionAccess(ctx context.Context, db *gorm.DB, actor identity.Principal, project, id uuid.UUID, write bool) (app.AccessAdmission, error) {
	var a app.AccessAdmission
	if id != uuid.Nil {
		loc, err := c.ReadDocumentBinding(ctx, id)
		if err != nil {
			return a, err
		}
		if actor.ScopeID != uuid.Nil && actor.ScopeID != loc.ScopeID {
			return a, app.ErrNotFound
		}
		actor.ScopeID, project = loc.ScopeID, loc.ProjectID
	}
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		row, err := workspacepg.ReadProjectCanvasScope(ctx, tx, project)
		if err != nil {
			return err
		}
		if actor.ScopeID != row.OwnerScopeID || actor.OrgID != uuid.Nil && actor.OrgID != row.OrgID {
			return app.ErrNotFound
		}
		actor.OrgID = row.OrgID
		authority := scopewire.ProvideWorkerProjectContentAccess(tx)
		facts, err := authority.Authorize(ctx, actor, project, true)
		writable := err == nil
		if !write && err != nil {
			facts, err = authority.Authorize(ctx, actor, project, false)
		}
		if err != nil {
			return err
		}
		account, err := identitypg.NewStore(tx).ReadActiveAccountEpochs(ctx, actor.ID)
		if err != nil {
			return err
		}
		team, err := projectScopeVersions(ctx, tx, actor.ID, actor.ScopeID)
		if err != nil {
			return err
		}
		a = app.AccessAdmission{Actor: actor, ProjectID: project, DocumentID: id, Writable: writable, ExpiresAt: time.Now().Add(15 * time.Second)}
		a.Versions, err = app.OrderedAuthorityVersions(append(team, app.AuthorityVersion{Kind: "account", Subject: actor.ID, Revision: account.SessionEpoch}, app.AuthorityVersion{Kind: "platform_account", Subject: actor.ID, Revision: account.PlatformEpoch}, app.AuthorityVersion{Kind: "project", Subject: project, Revision: facts.Revision}))
		if err != nil {
			return err
		}
		// A new independent conversation has no Canvas inventory yet. Only
		// list reads can be empty, after the usual access checks have passed.
		if !write && id == uuid.Nil && row.IndependentMedia && row.InitialCanvasID == nil {
			return errUnboundConversationCanvas
		}
		return readProjectPresentation(ctx, tx, project, &a.Presentation)
	})
	return a, err
}

func (s *LifecycleServer) productionContext(ctx context.Context, data []byte) (context.Context, app.AccessAdmission, error) {
	var a app.AccessAdmission
	if err := authenticateInternalCanvas(ctx, s.token, lifecycleAudience); err != nil {
		return ctx, a, err
	}
	if s.mutations == nil {
		return ctx, a, status.Error(codes.Unavailable, "missing production owner")
	}
	if json.Unmarshal(data, &a) != nil || a.Actor.ID == uuid.Nil || a.ProjectID == uuid.Nil {
		return ctx, a, status.Error(codes.InvalidArgument, "invalid admission")
	}
	return app.WithAccessAdmission(ctx, a), a, nil
}

// ReadProductionCanvas returns the committed projection without the private Yjs binary.
func (s *LifecycleServer) ReadProductionCanvas(ctx context.Context, r *pb.ReadProductionCanvasRequest) (*pb.ReadProductionCanvasResponse, error) {
	ctx, a, err := s.productionContext(ctx, r.AdmissionJson)
	if err != nil {
		return nil, err
	}
	store := s.mutations.owner
	out := &pb.ReadProductionCanvasResponse{}
	if r.ListProject {
		docs, err := app.NewService(store).List(ctx, a.Actor, a.ProjectID)
		if err != nil {
			return nil, lifecycleError(err)
		}
		out.DocumentJson, err = json.Marshal(docs)
		return out, err
	}
	if r.CommandId != "" {
		var session, command uuid.UUID
		if !readUUIDs([]string{r.SessionId, r.CommandId}, []*uuid.UUID{&session, &command}) {
			return nil, status.Error(codes.InvalidArgument, "invalid receipt key")
		}
		// Check today's document binding and revocation fences without
		// loading a large graph and its Yjs checkpoint for a receipt probe.
		if _, err := store.ReadYjsHead(ctx, a.Actor, a.DocumentID); err != nil {
			return nil, lifecycleError(err)
		}
		out.Accepted, err = store.HasAcceptedYjsCommand(ctx, a.Actor.ID, a.DocumentID, session, command)
		if err != nil {
			return nil, lifecycleError(err)
		}
		return out, nil
	}
	state, err := store.LoadYjs(ctx, a.Actor, a.DocumentID)
	if err != nil {
		return nil, lifecycleError(err)
	}
	out.DocumentJson, err = json.Marshal(state.CommandDocument)
	out.Epoch, out.CommitSeq, out.Writable = state.Epoch.String(), int64(state.CommitSeq), state.CommandDocument.Writable
	return out, err
}

func (c *LifecycleClient) readProduction(ctx context.Context, a app.AccessAdmission, r *pb.ReadProductionCanvasRequest) (*pb.ReadProductionCanvasResponse, error) {
	proof, err := json.Marshal(a)
	if err != nil {
		return nil, err
	}
	r.AdmissionJson = proof
	return c.Client.ReadProductionCanvas(ctx, r, grpc.MaxCallRecvMsgSize(16<<20))
}

// ProductionDocuments lists current Canvas summaries for an authorized project.
func (c *LifecycleClient) ProductionDocuments(ctx context.Context, db *gorm.DB, actor identity.Principal, project uuid.UUID) ([]graph.Document, error) {
	a, err := c.productionAccess(ctx, db, actor, project, uuid.Nil, false)
	if errors.Is(err, errUnboundConversationCanvas) {
		return []graph.Document{}, nil
	}
	if err != nil {
		return nil, err
	}
	out, err := c.readProduction(ctx, a, &pb.ReadProductionCanvasRequest{ListProject: true})
	if err != nil {
		return nil, err
	}
	var docs []graph.Document
	if json.Unmarshal(out.DocumentJson, &docs) != nil {
		return nil, app.ErrServiceConflict
	}
	for _, doc := range docs {
		if doc.ProjectID != project {
			return nil, app.ErrServiceConflict
		}
	}
	return docs, nil
}

// ProductionState resolves the source for shot fields, drafts and timeline commands.
func (c *LifecycleClient) ProductionState(ctx context.Context, db *gorm.DB, actor identity.Principal, id uuid.UUID) (app.YjsState, error) {
	var state app.YjsState
	a, err := c.productionAccess(ctx, db, actor, uuid.Nil, id, false)
	if err != nil {
		return state, err
	}
	return c.stateFor(ctx, a)
}

func (c *LifecycleClient) stateFor(ctx context.Context, a app.AccessAdmission) (app.YjsState, error) {
	var state app.YjsState
	out, err := c.readProduction(ctx, a, &pb.ReadProductionCanvasRequest{})
	if err != nil {
		return state, err
	}
	doc := &state.CommandDocument
	if json.Unmarshal(out.DocumentJson, doc) != nil || doc.ID != a.DocumentID || doc.ProjectID != a.ProjectID || out.CommitSeq < 0 {
		return state, app.ErrServiceConflict
	}
	doc.Writable = out.Writable
	state.Document = app.Snapshot(*doc)
	state.DocumentID = doc.ID
	state.CommitSeq = app.Revision(out.CommitSeq)
	state.Epoch, err = uuid.Parse(out.Epoch)
	return state, err
}

// ProductionAccepted resolves a command identity across collaboration epochs.
func (c *LifecycleClient) ProductionAccepted(ctx context.Context, db *gorm.DB, actor, id, session, command uuid.UUID) (bool, error) {
	a, err := c.productionAccess(ctx, db, identity.Principal{ID: actor}, uuid.Nil, id, false)
	if err != nil {
		return false, err
	}
	out, err := c.readProduction(ctx, a, &pb.ReadProductionCanvasRequest{CommandId: command.String(), SessionId: session.String()})
	if err != nil {
		return false, err
	}
	return out.Accepted, nil
}

// CommitProductionCommand computes the native candidate on the Canvas owner.
// Only semantic operations cross the service boundary.
func (s *LifecycleServer) CommitProductionCommand(ctx context.Context, r *pb.CommitProductionCommandRequest) (*pb.CommitProductionCommandResponse, error) {
	ctx, a, err := s.productionContext(ctx, r.AdmissionJson)
	if err != nil {
		return nil, err
	}
	var input app.YjsCommandInput
	var facts map[uuid.UUID]media.AssetSummary
	if !a.Writable || json.Unmarshal(r.OperationsJson, &input) != nil || !readUUIDs([]string{r.CommandId, r.SessionId}, []*uuid.UUID{&input.CommandID, &input.SessionID}) || json.Unmarshal(r.MediaJson, &facts) != nil {
		return nil, status.Error(codes.InvalidArgument, "invalid production command")
	}
	var subjects []promptdomain.ReferenceSource
	if len(r.SubjectsJson) > 0 && json.Unmarshal(r.SubjectsJson, &subjects) != nil {
		return nil, status.Error(codes.InvalidArgument, "invalid subject facts")
	}
	a.SubjectFacts = func(_ context.Context, id, version string) (promptdomain.ReferenceSource, error) {
		for _, source := range subjects {
			if source.SourceID == id && source.SourceVersion == version {
				return source, nil
			}
		}
		return promptdomain.ReferenceSource{}, promptdomain.ErrReferenceUnavailable
	}
	a.MediaFacts = func(_ context.Context, ids []uuid.UUID) (map[uuid.UUID]media.AssetSummary, error) {
		for _, id := range ids {
			fact, ok := facts[id]
			if !ok || fact.ID != id || fact.ProjectID != a.ProjectID {
				return nil, media.ErrNotFound
			}
		}
		return facts, nil
	}
	ctx = app.WithAccessAdmission(ctx, a)
	result, err := s.mutations.owner.AcceptProduction(ctx, a, s.mutations.runtime, input, r.OperationsJson)
	if errors.Is(err, app.ErrYjsContention) {
		return nil, status.Error(codes.Aborted, "canvas revision changed")
	}
	if err != nil {
		return nil, lifecycleError(err)
	}
	if s.mutations.notify != nil {
		s.mutations.notify(a.DocumentID)
	}
	result.Update = nil
	data, err := json.Marshal(result)
	return &pb.CommitProductionCommandResponse{ReceiptJson: data}, err
}

// CommitProduction revalidates the exact source and media under current business authority.
func (c *LifecycleClient) CommitProduction(ctx context.Context, db *gorm.DB, actor identity.Principal, id uuid.UUID, input app.YjsCommandInput) (app.YjsReceipt, error) {
	var result app.YjsReceipt
	a, err := c.productionAccess(ctx, db, actor, uuid.Nil, id, true)
	if err != nil {
		return result, err
	}
	state, err := c.stateFor(ctx, a)
	if err != nil {
		return result, err
	}
	if input.ExpectedRevision != state.CommandDocument.Revision || input.ExpectedCommitSeq != nil && *input.ExpectedCommitSeq != state.CommitSeq {
		return c.dispatchProduction(ctx, a, input, []byte("null"), nil)
	}
	evaluated, err := graph.ApplyOperations(state.CommandDocument, input.Operations)
	if err != nil {
		return result, err
	}
	ids, err := pg.RetainedMediaIDs(app.ReferenceProjection(state.Document, app.Snapshot(evaluated.Document)))
	if err != nil {
		return result, err
	}
	facts := map[uuid.UUID]media.AssetSummary{}
	reader := media.NewAssetQuery(pgmedia.NewScopedStore(db, mediawire.NewMediaWorkerScopeAccess))
	for _, asset := range ids {
		fact, err := reader.Reference(ctx, mediawire.Actor(a.Actor), a.ProjectID, asset)
		if err != nil {
			return result, err
		}
		facts[asset] = fact
	}
	evidence, err := json.Marshal(facts)
	if err != nil {
		return result, err
	}
	read := subjectReader(db)
	subjects, err := app.ResolveDocumentSubjects(ctx, app.Snapshot(evaluated.Document), func(ctx context.Context, id, version string) (promptdomain.ReferenceSource, error) {
		return read(ctx, a.Actor, a.ProjectID, id, version)
	})
	if err != nil {
		return result, err
	}
	pins, err := json.Marshal(subjects)
	if err != nil {
		return result, err
	}
	return c.dispatchProduction(ctx, a, input, evidence, pins)
}
func (c *LifecycleClient) dispatchProduction(ctx context.Context, a app.AccessAdmission, input app.YjsCommandInput, evidence, pins []byte) (app.YjsReceipt, error) {
	var result app.YjsReceipt
	proof, err := json.Marshal(a)
	if err != nil {
		return result, err
	}
	data, err := json.Marshal(input)
	if err != nil {
		return result, err
	}
	reply, err := c.Client.CommitProductionCommand(ctx, &pb.CommitProductionCommandRequest{AdmissionJson: proof, OperationsJson: data, SubjectsJson: pins, MediaJson: evidence, SessionId: input.SessionID.String(), CommandId: input.CommandID.String()})
	if status.Code(err) == codes.Aborted {
		return result, app.ErrYjsContention
	}
	if err != nil {
		return result, err
	}
	if json.Unmarshal(reply.ReceiptJson, &result) != nil || result.UpdateID != input.CommandID {
		return result, app.ErrServiceConflict
	}
	return result, nil
}

// ChangeProductionDocument uses the same project admission and document service as the editor.
func (s *LifecycleServer) ChangeProductionDocument(ctx context.Context, r *pb.ChangeProductionDocumentRequest) (*pb.ChangeProductionDocumentResponse, error) {
	ctx, a, err := s.productionContext(ctx, r.AdmissionJson)
	if err != nil {
		return nil, err
	}
	key, err := uuid.Parse(r.OperationId)
	invalid := status.Error(codes.InvalidArgument, "invalid document change")
	if !a.Writable || err != nil || key == uuid.Nil {
		return nil, invalid
	}
	service := app.NewService(s.mutations.owner)
	var doc graph.Document
	switch change := r.Action.(type) {
	case *pb.ChangeProductionDocumentRequest_CreateJson:
		var input app.CreateInput
		if a.DocumentID != uuid.Nil || json.Unmarshal(change.CreateJson, &input) != nil {
			return nil, invalid
		}
		doc, err = service.Create(ctx, a.Actor, a.ProjectID, key.String(), input)
	case *pb.ChangeProductionDocumentRequest_RenameJson:
		var input app.RenameInput
		if a.DocumentID == uuid.Nil || json.Unmarshal(change.RenameJson, &input) != nil {
			return nil, invalid
		}
		doc, err = service.Rename(ctx, a.Actor, a.DocumentID, key.String(), input)
	default:
		return nil, invalid
	}
	if err != nil {
		return nil, lifecycleError(err)
	}
	if s.mutations.notify != nil {
		s.mutations.notify(doc.ID)
	}
	data, err := json.Marshal(doc)
	return &pb.ChangeProductionDocumentResponse{DocumentJson: data}, err
}

// ChangeDocument rechecks production access before dispatching an Agent document command.
func (c *LifecycleClient) ChangeDocument(ctx context.Context, db *gorm.DB, actor identity.Principal, project, id uuid.UUID, key string, create *app.CreateInput, rename *app.RenameInput) (graph.Document, error) {
	var doc graph.Document
	a, err := c.productionAccess(ctx, db, actor, project, id, true)
	if err != nil {
		return doc, err
	}
	data, err := json.Marshal(a)
	if err != nil {
		return doc, err
	}
	r := &pb.ChangeProductionDocumentRequest{AdmissionJson: data, OperationId: key}
	if create != nil {
		// An omitted RawMessage would arrive as the literal null, which the
		// Canvas service correctly rejects. Match the local Create default.
		input := *create
		if len(input.Scope) == 0 {
			input.Scope = json.RawMessage(`{}`)
		}
		raw, err := json.Marshal(input)
		if err != nil {
			return doc, err
		}
		r.Action = &pb.ChangeProductionDocumentRequest_CreateJson{CreateJson: raw}
	} else {
		raw, err := json.Marshal(rename)
		if err != nil {
			return doc, err
		}
		r.Action = &pb.ChangeProductionDocumentRequest_RenameJson{RenameJson: raw}
	}
	reply, err := c.Client.ChangeProductionDocument(ctx, r, grpc.MaxCallRecvMsgSize(16<<20))
	if err != nil {
		return doc, err
	}
	if json.Unmarshal(reply.DocumentJson, &doc) != nil || doc.ProjectID != a.ProjectID || doc.ID == uuid.Nil || id != uuid.Nil && doc.ID != id {
		return doc, app.ErrServiceConflict
	}
	return doc, nil
}
