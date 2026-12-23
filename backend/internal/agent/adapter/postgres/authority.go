// Package postgres persists business authority independently of Pi Storage.
package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Store persists Go-owned Agent authority, grants and permanent business receipts.
type Store struct {
	db              *gorm.DB
	access          func(*gorm.DB) app.ControlAccess
	now             func() time.Time
	validator       func(*gorm.DB) app.DecisionValidator
	verifyReceipt   func(*gorm.DB, domain.Authority, domain.CallReceipt) error
	canvasGrants    bool
	goalSource      GoalSource
	flowSource      FlowSourceValidator
	turnaround      TurnaroundValidator
	brief           BriefValidator
	costSource      CostProjection
	walletAvailable func(*gorm.DB, domain.Admission) (int64, error)
}

var _ app.BusinessStore = (*Store)(nil)

// NewStore injects the database and current access owner for Agent business facts.
func NewStore(db *gorm.DB, access func(*gorm.DB) app.ControlAccess, now func() time.Time, cost CostProjection) *Store {
	return &Store{db: db, access: access, now: now, costSource: cost}
}

// WithWalletAvailability reads the Gateway balance without reserving it.
func (s *Store) WithWalletAvailability(read func(*gorm.DB, domain.Admission) (int64, error)) *Store {
	store := *s
	store.walletAvailable = read
	return &store
}

// ForCanvasGrants limits grant acceptance and issuance to the Canvas audience.
func (s *Store) ForCanvasGrants() *Store {
	store := *s
	store.canvasGrants = true
	return &store
}

// WithReceiptValidator injects the source owner's live checks for replayed tool output.
func (s *Store) WithReceiptValidator(v func(*gorm.DB, domain.Authority, domain.CallReceipt) error) *Store {
	s.verifyReceipt = v
	return s
}

// WithProposalValidator injects current business checks for proposed changes.
func (s *Store) WithProposalValidator(v func(*gorm.DB) app.DecisionValidator) *Store {
	s.validator = v
	return s
}

func (s *Store) request(tx *gorm.DB, actor identity.Principal, pid uuid.UUID, write bool) error {
	if s.access == nil || actor.ID == uuid.Nil || pid == uuid.Nil {
		return identity.ErrForbidden
	}
	return s.access(tx).AuthorizeRequest(tx.Statement.Context, actor, pid, write)
}

func (s *Store) worker(tx *gorm.DB, a domain.Authority) error {
	if s.access == nil {
		return identity.ErrForbidden
	}
	return s.access(tx).AuthorizeWorker(tx.Statement.Context, app.Principal(a.Scope), a.Scope.ProjectID)
}

// AuthorizeProject checks current request access to the project.
func (s *Store) AuthorizeProject(ctx context.Context, actor identity.Principal, pid uuid.UUID, write bool) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error { return s.request(tx, actor, pid, write) })
}

type authorityRow struct {
	GoalContract                                                    []byte
	RootRunID, SessionID, SubmissionID, RequestID                   uuid.UUID
	ContentHash                                                     string
	SkillPins                                                       []byte
	ModelSelection                                                  []byte
	Scope                                                           []byte
	BudgetMicros, ReservedMicros, AuthorizationRevision, OwnerEpoch int64
	Barrier, Terminal                                               bool
	CurrentDecisionID                                               *uuid.UUID
}

func (s *Store) load(tx *gorm.DB, rid uuid.UUID) (domain.Authority, error) {
	var r authorityRow
	q := tx.Raw(`SELECT * FROM agent_business.run_authorization WHERE root_run_id=? FOR UPDATE`, rid).Scan(&r)
	if q.Error != nil {
		return domain.Authority{}, q.Error
	}
	if q.RowsAffected != 1 {
		return domain.Authority{}, domain.ErrNotFound
	}
	a := domain.Authority{
		Admission: domain.Admission{
			RootRunID:    r.RootRunID,
			SessionID:    r.SessionID,
			SubmissionID: r.SubmissionID,
			RequestID:    r.RequestID,
			ContentHash:  r.ContentHash,
			BudgetMicros: r.BudgetMicros,
		},
		ReservedMicros:        r.ReservedMicros,
		AuthorizationRevision: r.AuthorizationRevision,
		OwnerEpoch:            r.OwnerEpoch,
		Barrier:               r.Barrier,
		Terminal:              r.Terminal,
	}
	if json.Unmarshal(r.Scope, &a.Scope) != nil {
		return a, domain.ErrInvalid
	}
	if json.Unmarshal(r.GoalContract, &a.GoalContract) != nil {
		return a, domain.ErrInvalid
	}
	goal, err := domain.NormalizeGoalContract(a.GoalContract, a.Scope)
	if err != nil {
		return a, err
	}
	a.GoalContract = goal
	a.ModelSelection = append(json.RawMessage(nil), r.ModelSelection...)
	if len(r.SkillPins) > 0 && json.Unmarshal(r.SkillPins, &a.SkillPins) != nil {
		return a, domain.ErrInvalid
	}
	if r.CurrentDecisionID != nil {
		var row struct{ Body []byte }
		q = tx.Raw(`SELECT body FROM agent_business.control_decision WHERE decision_id=?`, *r.CurrentDecisionID).Scan(&row)
		if q.Error != nil {
			return a, q.Error
		}
		if q.RowsAffected != 1 {
			return a, domain.ErrInvalid
		}
		var d domain.Decision
		if json.Unmarshal(row.Body, &d) != nil {
			return a, domain.ErrInvalid
		}
		a.Current = &d
	}
	if err := s.syncAuthorityCostState(tx, &a, r.ReservedMicros); err != nil {
		return a, err
	}
	return a, nil
}

func (s *Store) syncAuthorityCostState(tx *gorm.DB, a *domain.Authority, persistedReserved int64) error {
	projection, err := s.rootCostProjection(tx, *a)
	switch {
	case errors.Is(err, domain.ErrUnavailable):
		// Preserve free original recovery while refusing any new charge when the
		// financial projection lacks coherent authoritative evidence.
		a.CostProjectionUnavailable = true
	case err != nil:
		return err
	default:
		a.ReservedMicros = projection.PendingCommitment + projection.SettledCharge
		if a.ReservedMicros != persistedReserved {
			if err = tx.Exec(`UPDATE agent_business.run_authorization SET reserved_micros=? WHERE root_run_id=?`, a.ReservedMicros, a.RootRunID).Error; err != nil {
				return err
			}
		}
	}
	if a.UsesWallet() && s.walletAvailable != nil && !a.CostProjectionUnavailable {
		a.WalletAvailableMicros, err = s.walletAvailable(tx, a.Admission)
		if err != nil {
			return err
		}
	}
	return nil
}

// AdmitRun records accepted creative intent and its business authorization.
func (s *Store) AdmitRun(ctx context.Context, in domain.Admission) error {
	goal, err := domain.NormalizeGoalContract(in.GoalContract, in.Scope)
	if err != nil {
		return err
	}
	in.GoalContract = goal
	if len(in.ModelSelection) == 0 {
		in.ModelSelection = json.RawMessage(`{}`)
	}
	if len(in.ModelSelection) > 65536 || !json.Valid(in.ModelSelection) {
		return domain.ErrInvalid
	}
	if len(in.SkillPins) > 64 {
		return domain.ErrInvalid
	}
	if !in.Scope.Valid() || in.RootRunID == uuid.Nil || in.SessionID == uuid.Nil || in.SubmissionID == uuid.Nil || in.RequestID == uuid.Nil || len(in.ContentHash) != 64 || in.BudgetMicros < 0 {
		return domain.ErrInvalid
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.worker(tx, domain.Authority{Admission: in}); err != nil {
			return err
		}
		// Serialize new admissions for this private session. Replays of the
		// original admission must remain readable while its call is unresolved.
		if err := tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended(?::text,0))`, in.SessionID.String()).Error; err != nil {
			return err
		}
		var existing int64
		if err := tx.Raw(`SELECT count(*) FROM agent_business.run_authorization WHERE root_run_id=? OR (session_id=? AND request_id=?)`, in.RootRunID, in.SessionID, in.RequestID).Scan(&existing).Error; err != nil {
			return err
		}
		if existing == 0 {
			// Source availability gates new intent, not recovery of an already
			// accepted request. Replays still compare all frozen input below.
			if err := s.validateCreativeBrief(tx, in); err != nil {
				return err
			}
			if err := s.checkTurnaround(tx, in); err != nil {
				return err
			}
			if err := s.validateFlowSource(tx, in); err != nil {
				return err
			}
			if err := s.validateGoalSource(tx, in); err != nil {
				return err
			}
			var unresolved int64
			if err := tx.Raw(`SELECT count(*) FROM agent_business.call_receipt c JOIN agent_business.run_authorization a ON a.root_run_id=c.root_run_id WHERE a.session_id=? AND c.status IN (?,?)`, in.SessionID, domain.CallStatusInFlight, domain.CallStatusUnknown).Scan(&unresolved).Error; err != nil {
				return err
			}
			if unresolved > 0 {
				return domain.ErrBlocked
			}
		}
		if err := validatePins(tx, in.Scope, in.SkillPins, existing == 0); err != nil {
			if errors.Is(err, domain.ErrBlocked) {
				return domain.ErrNotFound
			}
			return err
		}
		pins, err := json.Marshal(in.SkillPins)
		if err != nil {
			return err
		}
		if string(pins) == "null" {
			pins = []byte(`[]`)
		}
		goalJSON, err := json.Marshal(in.GoalContract)
		if err != nil {
			return err
		}
		raw, err := json.Marshal(in.Scope)
		if err != nil {
			return err
		}
		if err = tx.Exec(`INSERT INTO agent_business.run_authorization(root_run_id,session_id,submission_id,request_id,content_hash,scope,budget_micros,skill_pins,model_selection,goal_contract) VALUES(?,?,?,?,?,?::jsonb,?,?::jsonb,?::jsonb,?::jsonb) ON CONFLICT DO NOTHING`, in.RootRunID, in.SessionID, in.SubmissionID, in.RequestID, in.ContentHash, string(raw), in.BudgetMicros, string(pins), string(in.ModelSelection), string(goalJSON)).Error; err != nil {
			return err
		}
		a, err := s.load(tx, in.RootRunID)
		if errors.Is(err, domain.ErrNotFound) {
			return domain.ErrConflict
		}
		if err != nil {
			return err
		}
		// SubmissionID is the current execution segment and changes at
		// Quiesce. It is not part of the immutable accepted input.
		if domain.ContentHash(a.GoalContract) != domain.ContentHash(in.GoalContract) || a.ContentHash != in.ContentHash || a.SessionID != in.SessionID || a.RequestID != in.RequestID || domain.ContentHash(a.Scope) != domain.ContentHash(in.Scope) || a.BudgetMicros != in.BudgetMicros || domain.Hash(a.ModelSelection) != domain.Hash(in.ModelSelection) || domain.ContentHash(a.SkillPins) != domain.ContentHash(in.SkillPins) && (len(a.SkillPins) > 0 || len(in.SkillPins) > 0) {
			return domain.ErrConflict
		}
		return nil
	})
}

// ReadAuthority returns run authorization under the caller's current project access.
func (s *Store) ReadAuthority(ctx context.Context, actor identity.Principal, pid, rid uuid.UUID) (domain.Authority, error) {
	var a domain.Authority
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		a, err = s.load(tx, rid)
		if err != nil {
			return err
		}
		if a.Scope.ActorID != actor.ID || a.Scope.ProjectID != pid || a.Scope.ScopeID != actor.ScopeID || a.Scope.OrgID != actor.OrgID {
			return domain.ErrNotFound
		}
		return s.request(tx, actor, pid, false)
	})
	return a, err
}

// CurrentAuthority returns the durable business authorization for an admitted run.
func (s *Store) CurrentAuthority(ctx context.Context, rid uuid.UUID) (domain.Authority, error) {
	var a domain.Authority
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		a, err = s.load(tx, rid)
		if err != nil {
			return err
		}
		return s.worker(tx, a)
	})
	return a, err
}
