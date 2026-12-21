package agent

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	pgcanvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// CanvasGrantProjectClient resolves a Canvas grant through the Backend authority.
type CanvasGrantProjectClient interface {
	ResolveCanvasGrant(context.Context, uuid.UUID) (domain.Grant, error)
	AuthorizeGrantProject(context.Context, uuid.UUID, uuid.UUID, uuid.UUID) (domain.Grant, canvas.AccessAdmission, error)
}

// NewIndependentCanvasMCP shares the normal scene compiler and Yjs acceptance,
// while Canvas owns the graph and invocation receipts in its own database.
func NewIndependentCanvasMCP(db *gorm.DB, authority CanvasGrantProjectClient, runtime canvas.YjsCommandRuntime, notify func(uuid.UUID)) http.Handler {
	receipts := independentCanvasToolStore{db: db, authority: authority}
	runner := canvasToolRunner{
		store: receipts, db: db, graph: func(tx *gorm.DB) *pgcanvas.Store { return pgcanvas.NewIndependentStore(tx, nil) },
		target: independentCanvasTarget, runtime: runtime, notify: notify,
		verifyMedia: func(ctx context.Context, scope domain.Scope) mediaAssetVerifier {
			return func(id uuid.UUID, kind string) error {
				access, ok := canvas.ReadAccessAdmission(ctx)
				if !ok || access.ProjectID != scope.ProjectID || access.Actor.ID != scope.ActorID || access.MediaFacts == nil {
					return errors.New("素材授权服务不可用")
				}
				facts, err := access.MediaFacts(ctx, []uuid.UUID{id})
				if err != nil {
					return err
				}
				if fact, ok := facts[id]; !ok || fact.Kind != kind {
					return errors.New("素材不可引用或类型不匹配")
				}
				return nil
			}
		},
	}
	return agenthttp.NewCanvasServiceMCP(canvasMCPToolCatalog(), authority.ResolveCanvasGrant,
		func(ctx context.Context, name string, in domain.CallInput) (domain.CallReceipt, error) {
			current, err := receipts.admit(ctx, in.Grant)
			if err != nil {
				return domain.CallReceipt{}, mapCanvasGrantError(err)
			}
			return runner.execute(current, name, in)
		}, func(ctx context.Context, grant domain.Grant, call domain.CallIdentity) (domain.CallReceipt, error) {
			current, err := receipts.admit(ctx, grant)
			if err != nil {
				return domain.CallReceipt{}, mapCanvasGrantError(err)
			}
			return receipts.ReadCall(current, grant.RootRunID, grant.SubmissionID, call)
		})
}

type independentCanvasToolStore struct {
	db        *gorm.DB
	authority CanvasGrantProjectClient
}

type canvasGrantKey struct{}

func (s independentCanvasToolStore) admit(ctx context.Context, grant domain.Grant) (context.Context, error) {
	if grant.Scope.CanvasID == nil {
		return ctx, domain.ErrGrant
	}
	graph := pgcanvas.NewIndependentStore(s.db, nil)
	document := *grant.Scope.CanvasID
	project, err := graph.DocumentProject(ctx, document)
	if err != nil {
		return ctx, err
	}
	current, access, err := s.authority.AuthorizeGrantProject(ctx, grant.GrantID, document, project)
	if err != nil {
		return ctx, err
	}
	if !compareCanvasGrants(grant, current) {
		return ctx, domain.ErrGrant
	}
	return context.WithValue(canvas.WithAccessAdmission(ctx, access), canvasGrantKey{}, current), nil
}

func independentCanvasTarget(ctx context.Context, _ *gorm.DB, scope domain.Scope) (domain.Scope, error) {
	access, ok := canvas.ReadAccessAdmission(ctx)
	if !ok || !access.Writable || scope.ActorID != access.Actor.ID || scope.OrgID != access.Actor.OrgID || scope.ScopeID != access.Actor.ScopeID || scope.ProjectID != access.ProjectID || scope.CanvasID == nil || *scope.CanvasID != access.DocumentID {
		return domain.Scope{}, domain.ErrGrant
	}
	return scope, nil
}

func compareCanvasGrants(a, b domain.Grant) bool {
	return a.RootRunID == b.RootRunID && a.SubmissionID == b.SubmissionID && a.GrantID == b.GrantID &&
		a.OwnerEpoch == b.OwnerEpoch && a.AuthorizationRevision == b.AuthorizationRevision &&
		a.Scope.ActorID == b.Scope.ActorID && a.Scope.OrgID == b.Scope.OrgID && a.Scope.ScopeID == b.Scope.ScopeID &&
		a.Scope.ProjectID == b.Scope.ProjectID && a.Scope.CanvasID != nil && b.Scope.CanvasID != nil && *a.Scope.CanvasID == *b.Scope.CanvasID
}

func (s independentCanvasToolStore) ValidateGrant(ctx context.Context, grant domain.Grant) (domain.Grant, error) {
	admitted, ok := ctx.Value(canvasGrantKey{}).(domain.Grant)
	if !ok || !compareCanvasGrants(grant, admitted) {
		return domain.Grant{}, domain.ErrGrant
	}
	return admitted, nil
}

func (s independentCanvasToolStore) ReadCall(ctx context.Context, run, submission uuid.UUID, call domain.CallIdentity) (domain.CallReceipt, error) {
	admitted, ok := ctx.Value(canvasGrantKey{}).(domain.Grant)
	if !ok || admitted.RootRunID != run || admitted.SubmissionID != submission {
		return domain.CallReceipt{}, domain.ErrGrant
	}
	access, ok := canvas.ReadAccessAdmission(ctx)
	if !ok || !validCanvasCall(run, submission, call) {
		return domain.CallReceipt{}, domain.ErrInvalid
	}
	var receipt domain.CallReceipt
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := pgcanvas.FenceAuthority(tx, access.ExpiresAt, access.Versions); err != nil {
			return err
		}
		var err error
		key := pgcanvas.MCPCallKey{RunID: run, SubmissionID: submission, CallID: call.CallID}
		receipt, err = readCanvasToolReceipt(ctx, tx, key, access, call.InputHash)
		return err
	})
	return receipt, mapCanvasGrantError(err)
}

func (s independentCanvasToolStore) ExecuteAtomicTool(ctx context.Context, name string, in domain.CallInput, execute func(*gorm.DB, domain.Scope, uuid.UUID) (domain.CallResult, error)) (domain.CallReceipt, error) {
	if in.MaxMicros != 0 || !validCanvasCall(in.Grant.RootRunID, in.Grant.SubmissionID, in.Call) {
		return domain.CallReceipt{}, domain.ErrInvalid
	}
	// Recheck Backend after computing a candidate and before the write lock.
	current, err := s.admit(ctx, in.Grant)
	if err != nil {
		return domain.CallReceipt{}, mapCanvasGrantError(err)
	}
	access, _ := canvas.ReadAccessAdmission(current)
	if !access.Writable {
		return domain.CallReceipt{}, domain.ErrGrant
	}
	var receipt domain.CallReceipt
	err = s.db.WithContext(current).Transaction(func(tx *gorm.DB) error {
		if err := pgcanvas.FenceAuthority(tx, access.ExpiresAt, access.Versions); err != nil {
			return err
		}
		key := pgcanvas.MCPCallKey{RunID: in.Grant.RootRunID, SubmissionID: in.Grant.SubmissionID, CallID: in.Call.CallID}
		if err := pgcanvas.LockMCPCall(current, tx, key); err != nil {
			return err
		}
		old, err := readCanvasToolReceipt(current, tx, key, access, in.Call.InputHash)
		if err == nil {
			if old.Name != name {
				return domain.ErrConflict
			}
			receipt = old
			return nil
		}
		if !errors.Is(err, canvas.ErrNotFound) {
			return err
		}
		id := uuid.New()
		result, err := execute(tx, in.Grant.Scope, id)
		if err != nil {
			return err
		}
		if result.Status != domain.CallStatusCompleted || result.CostMicros != 0 || !json.Valid(result.Result) {
			return domain.ErrInvalid
		}
		receipt = domain.CallReceipt{Kind: "tool", Name: name, ReceiptID: id, RootRunID: in.Grant.RootRunID, SubmissionID: in.Grant.SubmissionID, Call: in.Call, CallResult: result}
		body, err := json.Marshal(receipt)
		if err != nil {
			return err
		}
		return pgcanvas.SaveMCPReceipt(current, tx, key, access.Actor.ID, access.DocumentID, in.Call.InputHash, body)
	})
	if err != nil {
		return domain.CallReceipt{}, mapCanvasGrantError(err)
	}
	return receipt, nil
}

func validCanvasCall(run, submission uuid.UUID, call domain.CallIdentity) bool {
	id, err := uuid.Parse(call.CallID)
	return err == nil && id != uuid.Nil && call.TaskID == run.String() && call.CheckpointID == submission.String() &&
		call.Attempt == 1 && call.ContractVersion == "v1" && len(call.InputHash) == 64
}

func readCanvasToolReceipt(ctx context.Context, tx *gorm.DB, key pgcanvas.MCPCallKey, access canvas.AccessAdmission, inputHash string) (domain.CallReceipt, error) {
	raw, err := pgcanvas.ReadMCPReceipt(ctx, tx, key, access.Actor.ID, access.DocumentID, inputHash)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	var receipt domain.CallReceipt
	if err := json.Unmarshal(raw, &receipt); err != nil {
		return domain.CallReceipt{}, err
	}
	return receipt, nil
}

func mapCanvasGrantError(err error) error {
	if errors.Is(err, identity.ErrForbidden) {
		return domain.ErrGrant
	}
	if errors.Is(err, canvas.ErrNotFound) {
		return domain.ErrNotFound
	}
	if errors.Is(err, canvas.ErrServiceConflict) {
		return domain.ErrConflict
	}
	return err
}
