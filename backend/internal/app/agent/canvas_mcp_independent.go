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
	if !ok || scope.ActorID != access.Actor.ID || scope.CanvasID == nil || *scope.CanvasID != access.DocumentID {
		return domain.Scope{}, domain.ErrGrant
	}
	scope.OrgID, scope.ScopeID, scope.ProjectID = access.Actor.OrgID, access.Actor.ScopeID, access.ProjectID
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
		receipt, err = readCanvasToolReceipt(tx, admitted, access, call)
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
		key := "canvas-mcp/" + in.Grant.RootRunID.String() + "/" + in.Grant.SubmissionID.String() + "/" + in.Call.CallID
		if err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?, 0))`, key).Error; err != nil {
			return err
		}
		old, err := readCanvasToolReceipt(tx, in.Grant, access, in.Call)
		if err == nil {
			if old.Name != name {
				return domain.ErrConflict
			}
			receipt = old
			return nil
		}
		if !errors.Is(err, domain.ErrNotFound) {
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
		return tx.Exec(`INSERT INTO canvas.mcp_call_receipt(run_id,submission_id,call_id,actor_id,document_id,input_sha256,receipt)
VALUES(?,?,?,?,?,?,?::jsonb)`, in.Grant.RootRunID, in.Grant.SubmissionID, in.Call.CallID, access.Actor.ID, access.DocumentID, in.Call.InputHash, string(body)).Error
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

func readCanvasToolReceipt(tx *gorm.DB, grant domain.Grant, access canvas.AccessAdmission, call domain.CallIdentity) (domain.CallReceipt, error) {
	var row struct {
		InputSHA256         string `gorm:"column:input_sha256"`
		Receipt             []byte
		ActorID, DocumentID uuid.UUID
	}
	result := tx.Raw(`SELECT input_sha256,receipt,actor_id,document_id FROM canvas.mcp_call_receipt WHERE run_id=? AND submission_id=? AND call_id=?`,
		grant.RootRunID, grant.SubmissionID, call.CallID).Scan(&row)
	if result.Error != nil {
		return domain.CallReceipt{}, result.Error
	}
	if result.RowsAffected == 0 {
		return domain.CallReceipt{}, domain.ErrNotFound
	}
	if row.ActorID != access.Actor.ID || row.DocumentID != access.DocumentID || row.InputSHA256 != call.InputHash {
		return domain.CallReceipt{}, domain.ErrConflict
	}
	var receipt domain.CallReceipt
	if err := json.Unmarshal(row.Receipt, &receipt); err != nil {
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
	return err
}
