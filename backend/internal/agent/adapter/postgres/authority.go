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

func (s *Store) grantAudience() string {
	if s.canvasGrants {
		return "canvas"
	}
	return "agent-business"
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
	a := domain.Authority{Admission: domain.Admission{RootRunID: r.RootRunID, SessionID: r.SessionID, SubmissionID: r.SubmissionID, RequestID: r.RequestID, ContentHash: r.ContentHash, BudgetMicros: r.BudgetMicros}, ReservedMicros: r.ReservedMicros, AuthorizationRevision: r.AuthorizationRevision, OwnerEpoch: r.OwnerEpoch, Barrier: r.Barrier, Terminal: r.Terminal}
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
	projection, err := s.rootCostProjection(tx, a)
	switch {
	case errors.Is(err, domain.ErrUnavailable):
		// Preserve free original recovery while refusing any new charge when the
		// financial projection lacks coherent authoritative evidence.
		a.CostProjectionUnavailable = true
	case err != nil:
		return a, err
	default:
		a.ReservedMicros = projection.PendingCommitment + projection.SettledCharge
		if a.ReservedMicros != r.ReservedMicros {
			if err = tx.Exec(`UPDATE agent_business.run_authorization SET reserved_micros=? WHERE root_run_id=?`, a.ReservedMicros, a.RootRunID).Error; err != nil {
				return a, err
			}
		}
	}
	if a.UsesWallet() && s.walletAvailable != nil && !a.CostProjectionUnavailable {
		a.WalletAvailableMicros, err = s.walletAvailable(tx, a.Admission)
		if err != nil {
			return a, err
		}
	}
	return a, nil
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
func grantExpiry(now, lease time.Time) (time.Time, error) {
	if !lease.After(now) {
		return time.Time{}, domain.ErrGrant
	}
	expiry := now.Add(30 * time.Second)
	if lease.Before(expiry) {
		expiry = lease
	}
	return expiry, nil
}
func spendableMicros(a domain.Authority) int64 {
	if a.CostProjectionUnavailable {
		return 0
	}
	if a.UsesWallet() {
		// The wallet already excludes held and settled credits.
		return max(int64(0), a.WalletAvailableMicros)
	}
	return max(int64(0), a.BudgetMicros-a.ReservedMicros)
}

func (s *Store) issue(tx *gorm.DB, a domain.Authority, segment uuid.UUID, epoch int64, expiry time.Time) (domain.Grant, error) {
	g := domain.Grant{AvailableMicros: spendableMicros(a), RootRunID: a.RootRunID, SubmissionID: segment, OwnerEpoch: epoch, AuthorizationRevision: a.AuthorizationRevision, Scope: a.Scope}
	if s.canvasGrants {
		// The run row is locked by the caller. Reuse a live opaque ID within its
		// original lifetime and leave historical IDs expired for receipt FKs.
		var live struct {
			GrantID   uuid.UUID
			ExpiresAt time.Time
		}
		q := tx.Raw(`SELECT grant_id,expires_at FROM agent_business.execution_grant
WHERE root_run_id=? AND submission_id=? AND owner_epoch=? AND authorization_revision=? AND audience='canvas'
  AND expires_at>clock_timestamp() AND expires_at<=? ORDER BY expires_at DESC LIMIT 1`,
			a.RootRunID, segment, epoch, a.AuthorizationRevision, expiry).Scan(&live)
		if q.Error != nil {
			return domain.Grant{}, q.Error
		}
		if q.RowsAffected == 1 {
			g.GrantID, g.ExpiresAt = live.GrantID, live.ExpiresAt
			return g, nil
		}
		g.GrantID, g.ExpiresAt = uuid.New(), expiry
		err := tx.Exec(`INSERT INTO agent_business.execution_grant(grant_id,root_run_id,submission_id,owner_epoch,authorization_revision,expires_at,audience)
VALUES(?,?,?,?,?,?,'canvas')`, g.GrantID, a.RootRunID, segment, epoch, a.AuthorizationRevision, expiry).Error
		return g, err
	}
	var saved struct {
		GrantID   uuid.UUID
		ExpiresAt time.Time
	}
	q := tx.Raw(`INSERT INTO agent_business.execution_grant(grant_id,root_run_id,submission_id,owner_epoch,authorization_revision,expires_at,audience)
VALUES(?,?,?,?,?,?,'agent-business') ON CONFLICT(root_run_id,submission_id,owner_epoch,authorization_revision) WHERE audience='agent-business'
DO UPDATE SET expires_at=EXCLUDED.expires_at RETURNING grant_id,expires_at`, uuid.New(), a.RootRunID, segment, epoch, a.AuthorizationRevision, expiry).Scan(&saved)
	g.GrantID, g.ExpiresAt = saved.GrantID, saved.ExpiresAt
	return g, q.Error
}

// RegisterGrant issues a capability for the current runtime owner and authorization revision.
func (s *Store) RegisterGrant(ctx context.Context, in domain.GrantRequest) (domain.Grant, error) {
	if in.RootRunID == uuid.Nil || in.SubmissionID == uuid.Nil || in.OwnerEpoch < 1 || in.OwnerEpoch > 9007199254740991 {
		return domain.Grant{}, domain.ErrInvalid
	}
	expiry, err := grantExpiry(s.now(), in.LeaseUntil)
	if err != nil {
		return domain.Grant{}, err
	}
	var g domain.Grant
	blocked := false
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, in.RootRunID)
		if err != nil {
			return err
		}
		if err = s.worker(tx, a); err != nil {
			return err
		}
		if a.Terminal {
			return domain.ErrTerminal
		}
		if s.canvasGrants && a.Scope.CanvasID == nil {
			return domain.ErrGrant
		}
		if in.OwnerEpoch < a.OwnerEpoch || in.AuthorizationRevision != a.AuthorizationRevision {
			return domain.ErrGrant
		}
		if in.OwnerEpoch > a.OwnerEpoch {
			if err = tx.Exec(`UPDATE agent_business.run_authorization SET owner_epoch=? WHERE root_run_id=?`, in.OwnerEpoch, a.RootRunID).Error; err != nil {
				return err
			}
			a.OwnerEpoch = in.OwnerEpoch
		}
		if a.Barrier {
			blocked = true
			return nil
		}
		if in.SubmissionID != a.SubmissionID {
			return domain.ErrGrant
		}
		g, err = s.issue(tx, a, in.SubmissionID, in.OwnerEpoch, expiry)
		return err
	})
	if err == nil && blocked {
		err = domain.ErrBlocked
	}
	return g, err
}
func (s *Store) validate(tx *gorm.DB, a domain.Authority, in domain.Grant) (domain.Grant, error) {
	if a.Terminal {
		return domain.Grant{}, domain.ErrTerminal
	}
	if a.Barrier {
		return domain.Grant{}, domain.ErrBlocked
	}
	if in.GrantID == uuid.Nil || in.RootRunID != a.RootRunID || in.SubmissionID != a.SubmissionID || in.OwnerEpoch != a.OwnerEpoch || in.AuthorizationRevision != a.AuthorizationRevision {
		return domain.Grant{}, domain.ErrGrant
	}
	var row struct{ ExpiresAt time.Time }
	q := tx.Raw(`SELECT expires_at FROM agent_business.execution_grant WHERE grant_id=? AND root_run_id=? AND submission_id=? AND owner_epoch=? AND authorization_revision=? AND audience=?`, in.GrantID, in.RootRunID, in.SubmissionID, in.OwnerEpoch, in.AuthorizationRevision, s.grantAudience()).Scan(&row)
	if q.Error != nil {
		return domain.Grant{}, q.Error
	}
	if q.RowsAffected != 1 || !row.ExpiresAt.After(s.now()) {
		return domain.Grant{}, domain.ErrGrant
	}
	if err := s.worker(tx, a); err != nil {
		return domain.Grant{}, err
	}
	if err := validatePins(tx, a.Scope, a.SkillPins, false); err != nil {
		return domain.Grant{}, err
	}
	if err := s.validateCreativeBrief(tx, a.Admission); err != nil {
		return domain.Grant{}, err
	}
	in.AvailableMicros = spendableMicros(a)
	in.ExpiresAt = row.ExpiresAt
	in.Scope = a.Scope
	return in, nil
}

// ValidateGrantInTransaction holds the same execution authority through a caller's business admission.
func (s *Store) ValidateGrantInTransaction(tx *gorm.DB, in domain.Grant) (domain.Grant, error) {
	a, err := s.load(tx, in.RootRunID)
	if err != nil {
		return domain.Grant{}, err
	}
	return s.validate(tx, a, in)
}

// ValidateReferenceGrant reads the authorized selection at the same revision
// as the grant. Caller-supplied tool arguments never choose a different clip.
func (s *Store) ValidateReferenceGrant(ctx context.Context, in domain.Grant) (domain.Grant, *app.VideoSegment, error) {
	var g domain.Grant
	var segment *app.VideoSegment
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, in.RootRunID)
		if err != nil {
			return err
		}
		g, err = s.validate(tx, a, in)
		if err != nil {
			return err
		}
		segment, err = app.SelectedVideoSegment(a.ModelSelection)
		return err
	})
	return g, segment, err
}

// ValidateGrant checks the capability against current durable business authority.
func (s *Store) ValidateGrant(ctx context.Context, in domain.Grant) (domain.Grant, error) {
	var g domain.Grant
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var err error
		g, err = s.ValidateGrantInTransaction(tx, in)
		return err
	})
	return g, err
}

// ResolveCanvasGrant resolves an opaque bearer against current run authority.
func (s *Store) ResolveCanvasGrant(ctx context.Context, id uuid.UUID) (domain.Grant, error) {
	if id == uuid.Nil {
		return domain.Grant{}, domain.ErrGrant
	}
	var result domain.Grant
	store := s.ForCanvasGrants()
	err := store.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			GrantID, RootRunID, SubmissionID  uuid.UUID
			OwnerEpoch, AuthorizationRevision int64
		}
		r := tx.Raw(`SELECT grant_id,root_run_id,submission_id,owner_epoch,authorization_revision FROM agent_business.execution_grant WHERE grant_id=? AND audience='canvas'`, id).Scan(&row)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return domain.ErrGrant
		}
		var err error
		result, err = store.ValidateGrantInTransaction(tx, domain.Grant{
			GrantID: row.GrantID, RootRunID: row.RootRunID, SubmissionID: row.SubmissionID,
			OwnerEpoch: row.OwnerEpoch, AuthorizationRevision: row.AuthorizationRevision,
		})
		if err == nil && (result.Scope.CanvasID == nil || *result.Scope.CanvasID == uuid.Nil) {
			return domain.ErrGrant
		}
		return err
	})
	return result, err
}

// Decide records an authorized control decision with its permanent request identity.
func (s *Store) Decide(ctx context.Context, actor identity.Principal, pid, rid uuid.UUID, in domain.DecisionInput) (domain.Decision, error) {
	if err := in.Validate(); err != nil {
		return domain.Decision{}, err
	}
	var d domain.Decision
	hash := domain.ContentHash(in)
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, rid)
		if err != nil {
			return err
		}
		if a.Scope.ActorID != actor.ID || a.Scope.ProjectID != pid || a.Scope.ScopeID != actor.ScopeID || a.Scope.OrgID != actor.OrgID {
			return domain.ErrNotFound
		}
		if err = s.request(tx, actor, pid, in.Action == "approve" || in.Action == "resume"); err != nil {
			return err
		}
		var old struct {
			InputHash string
			Body      []byte
		}
		q := tx.Raw(`SELECT input_hash,body FROM agent_business.control_decision WHERE root_run_id=? AND request_id=?`, rid, in.RequestID).Scan(&old)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 1 {
			if old.InputHash != hash {
				return domain.ErrConflict
			}
			return json.Unmarshal(old.Body, &d)
		}
		d, err = a.Decide(in, uuid.New())
		if err != nil {
			return err
		}
		if in.Action == "approve" {
			if err = s.approve(tx, a, in); err != nil {
				return err
			}
		}
		body, err := json.Marshal(d)
		if err != nil {
			return err
		}
		if err = tx.Exec(`INSERT INTO agent_business.control_decision(decision_id,root_run_id,request_id,input_hash,authorization_revision,action,body) VALUES(?,?,?,?,?,?,?::jsonb)`, d.DecisionID, rid, in.RequestID, hash, d.AuthorizationRevision, in.Action, string(body)).Error; err != nil {
			return err
		}
		return tx.Exec(`UPDATE agent_business.run_authorization SET authorization_revision=?,barrier=true,terminal=?,current_decision_id=? WHERE root_run_id=?`, d.AuthorizationRevision, in.Action == "stop", d.DecisionID, rid).Error
	})
	return d, err
}
func (s *Store) approve(tx *gorm.DB, a domain.Authority, in domain.DecisionInput) error {
	if in.ProposalID == uuid.Nil || in.CandidateHash == "" || s.validator == nil {
		return domain.ErrUnavailable
	}
	var row struct {
		Body          []byte
		CandidateHash string
	}
	q := tx.Raw(`SELECT body,candidate_hash FROM agent_business.proposal WHERE proposal_id=? AND root_run_id=? AND proposal_id=(SELECT current_proposal_id FROM agent_business.run_authorization WHERE root_run_id=?)`, in.ProposalID, a.RootRunID, a.RootRunID).Scan(&row)
	if q.Error != nil {
		return q.Error
	}
	if q.RowsAffected != 1 || row.CandidateHash != in.CandidateHash {
		return domain.ErrConflict
	}
	var p domain.ProposalInput
	if json.Unmarshal(row.Body, &p) != nil {
		return domain.ErrInvalid
	}
	return s.validator(tx).ValidateProposal(tx.Statement.Context, a.Scope, p)
}

// Quiesce records stopped execution before admitting an authorized continuation.
func (s *Store) Quiesce(ctx context.Context, rid uuid.UUID, in domain.QuiescedReceipt) (domain.Grant, error) {
	if in.ReceiptID == uuid.Nil || in.DecisionID == uuid.Nil || in.OwnerEpoch < 1 || in.OwnerEpoch > 9007199254740991 || in.ContinuationID != domain.ContinuationID(rid, in.DecisionID) {
		return domain.Grant{}, domain.ErrInvalid
	}
	expiry, err := grantExpiry(s.now(), in.LeaseUntil)
	if err != nil {
		return domain.Grant{}, err
	}
	var g domain.Grant
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, rid)
		if err != nil {
			return err
		}
		if err = s.worker(tx, a); err != nil {
			return err
		}
		if a.Terminal {
			return domain.ErrTerminal
		}
		if a.Current == nil || a.Current.DecisionID != in.DecisionID || a.AuthorizationRevision != in.AuthorizationRevision || a.OwnerEpoch != in.OwnerEpoch || (a.Current.Action != "approve" && a.Current.Action != "resume") {
			return domain.ErrConflict
		}
		var old struct {
			ReceiptID, ContinuationID, GrantID uuid.UUID
			OwnerEpoch, AuthorizationRevision  int64
		}
		q := tx.Raw(`SELECT receipt_id,continuation_id,grant_id,owner_epoch,authorization_revision FROM agent_business.quiesced_receipt WHERE decision_id=?`, in.DecisionID).Scan(&old)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 1 {
			if old.ReceiptID != in.ReceiptID || old.ContinuationID != in.ContinuationID || old.AuthorizationRevision != in.AuthorizationRevision || old.OwnerEpoch > in.OwnerEpoch {
				return domain.ErrConflict
			}
			if a.Barrier || a.SubmissionID != in.ContinuationID {
				return domain.ErrConflict
			}
			// The original durable proof already opened this one continuation. A new
			// registered owner recovers that grant after a lost response; it cannot
			// invent another proof, segment or approval. Earlier owners stay fenced.
			g, err = s.issue(tx, a, in.ContinuationID, in.OwnerEpoch, expiry)
			if err != nil {
				return err
			}
			if old.OwnerEpoch < in.OwnerEpoch {
				updated := tx.Exec(`UPDATE agent_business.quiesced_receipt SET owner_epoch=?,grant_id=? WHERE decision_id=? AND receipt_id=? AND continuation_id=? AND owner_epoch=? AND authorization_revision=?`, in.OwnerEpoch, g.GrantID, in.DecisionID, in.ReceiptID, in.ContinuationID, old.OwnerEpoch, in.AuthorizationRevision)
				if updated.Error != nil {
					return updated.Error
				}
				if updated.RowsAffected != 1 {
					return domain.ErrConflict
				}
			}
			return nil
		}
		var active int64
		if err = tx.Raw(`SELECT count(*) FROM agent_business.call_receipt WHERE root_run_id=? AND status=?`, rid, domain.CallStatusInFlight).Scan(&active).Error; err != nil {
			return err
		}
		if active > 0 {
			return domain.ErrBlocked
		}
		if !a.UsesWallet() && a.ReservedMicros > a.BudgetMicros {
			return domain.ErrBudget
		}
		g, err = s.issue(tx, a, in.ContinuationID, in.OwnerEpoch, expiry)
		if err != nil {
			return err
		}
		if err = tx.Exec(`INSERT INTO agent_business.quiesced_receipt(decision_id,receipt_id,root_run_id,continuation_id,owner_epoch,authorization_revision,grant_id) VALUES(?,?,?,?,?,?,?)`, in.DecisionID, in.ReceiptID, rid, in.ContinuationID, in.OwnerEpoch, in.AuthorizationRevision, g.GrantID).Error; err != nil {
			return err
		}
		return tx.Exec(`UPDATE agent_business.run_authorization SET submission_id=?,barrier=false WHERE root_run_id=?`, in.ContinuationID, rid).Error
	})
	return g, err
}

// Acknowledge records the runtime's application of a durable control decision.
func (s *Store) Acknowledge(ctx context.Context, rid uuid.UUID, in domain.AppliedReceipt) error {
	if err := in.Validate(); err != nil {
		return err
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, rid)
		if err != nil {
			return err
		}
		var row struct {
			AuthorizationRevision int64
			Action, DeliveryState string
			AppliedReceipt        []byte
		}
		q := tx.Raw(`SELECT authorization_revision,action,delivery_state,applied_receipt FROM agent_business.control_decision WHERE root_run_id=? AND decision_id=? FOR UPDATE`, rid, in.DecisionID).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected != 1 || row.AuthorizationRevision != in.AuthorizationRevision {
			return domain.ErrConflict
		}
		if len(row.AppliedReceipt) > 0 {
			var old domain.AppliedReceipt
			if json.Unmarshal(row.AppliedReceipt, &old) != nil {
				return domain.ErrInvalid
			}
			if old != in {
				return domain.ErrConflict
			}
			return nil
		}
		if err = in.CheckRevision(a.AuthorizationRevision); err != nil {
			return err
		}
		if in.Status == "applied" && (row.Action == "approve" || row.Action == "resume") {
			var count int64
			if err = tx.Raw(`SELECT count(*) FROM agent_business.quiesced_receipt WHERE decision_id=?`, in.DecisionID).Scan(&count).Error; err != nil {
				return err
			}
			if count != 1 {
				return domain.ErrBlocked
			}
		}
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		return tx.Exec(`UPDATE agent_business.control_decision SET delivery_state=?,applied_receipt=?::jsonb,lease_until=NULL WHERE decision_id=?`, in.Status, string(raw), in.DecisionID).Error
	})
}

// ClaimDecision claims one due control decision for delivery.
func (s *Store) ClaimDecision(ctx context.Context, now time.Time) (app.DecisionClaim, bool, error) {
	var d app.DecisionClaim
	found := false
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct {
			DecisionID uuid.UUID
			RootRunID  uuid.UUID
			Attempts   int
			Body       []byte
		}
		q := tx.Raw(`SELECT decision_id,root_run_id,attempts,body FROM agent_business.control_decision WHERE (delivery_state='pending' AND next_attempt_at<=?) OR (delivery_state='leased' AND lease_until<=?) ORDER BY next_attempt_at,decision_id LIMIT 1 FOR UPDATE SKIP LOCKED`, now, now).Scan(&row)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 0 {
			return nil
		}
		if json.Unmarshal(row.Body, &d.Decision) != nil || d.DecisionID != row.DecisionID || d.RootRunID != row.RootRunID {
			return domain.ErrInvalid
		}
		if err := tx.Exec(`UPDATE agent_business.control_decision SET delivery_state='leased',lease_until=?,attempts=attempts+1 WHERE decision_id=?`, now.Add(30*time.Second), row.DecisionID).Error; err != nil {
			return err
		}
		d.Attempt = row.Attempts + 1
		found = true
		return nil
	})
	return d, found, err
}

// RetryDecision schedules another delivery of the same durable decision.
func (s *Store) RetryDecision(ctx context.Context, claim app.DecisionClaim, next time.Time) error {
	return s.db.WithContext(ctx).Exec(`UPDATE agent_business.control_decision SET delivery_state='pending',next_attempt_at=?,lease_until=NULL WHERE decision_id=? AND root_run_id=? AND attempts=? AND delivery_state='leased'`, next, claim.DecisionID, claim.RootRunID, claim.Attempt).Error
}

// Propose records a candidate under the current grant and business validator.
func (s *Store) Propose(ctx context.Context, in domain.ProposalInput) (domain.Proposal, error) {
	if in.RequestID == uuid.Nil || !json.Valid(in.Candidate) || in.CandidateHash != domain.Hash(in.Candidate) || in.BudgetMicros < 0 {
		return domain.Proposal{}, domain.ErrInvalid
	}
	hash := domain.ContentHash(struct {
		RunID, SubmissionID, RequestID uuid.UUID
		CandidateHash                  string
		CanvasRevision                 int64
		PriceVersion                   string
		BudgetMicros                   int64
		Candidate                      json.RawMessage
	}{in.Grant.RootRunID, in.Grant.SubmissionID, in.RequestID, in.CandidateHash, in.CanvasRevision, in.PriceVersion, in.BudgetMicros, in.Candidate})
	var p domain.Proposal
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		a, err := s.load(tx, in.Grant.RootRunID)
		if err != nil {
			return err
		}
		if err = s.worker(tx, a); err != nil {
			return err
		}
		var old struct {
			Body                  []byte
			ProposalID            uuid.UUID
			InputHash             string
			AuthorizationRevision int64
		}
		q := tx.Raw(`SELECT * FROM agent_business.proposal WHERE root_run_id=? AND request_id=?`, a.RootRunID, in.RequestID).Scan(&old)
		if q.Error != nil {
			return q.Error
		}
		if q.RowsAffected == 1 {
			if old.InputHash != hash {
				return domain.ErrConflict
			}
			p = domain.Proposal{ProposalID: old.ProposalID, RootRunID: a.RootRunID, AuthorizationRevision: old.AuthorizationRevision}
			if json.Unmarshal(old.Body, &p.ProposalInput) != nil {
				return domain.ErrInvalid
			}
			p.Control.Terminate = true
			return nil
		}
		if _, err = s.validate(tx, a, in.Grant); err != nil {
			return err
		}
		segment, err := app.SelectedVideoSegment(a.ModelSelection)
		if err != nil {
			return err
		}
		if segment != nil {
			return domain.ErrBlocked
		}
		if in.BudgetMicros > spendableMicros(a) {
			return domain.ErrBudget
		}
		p = domain.Proposal{ProposalID: uuid.New(), RootRunID: a.RootRunID, AuthorizationRevision: a.AuthorizationRevision + 1, ProposalInput: in}
		p.Control.Terminate = true
		body, err := json.Marshal(in)
		if err != nil {
			return err
		}
		if err = tx.Exec(`INSERT INTO agent_business.proposal(proposal_id,root_run_id,request_id,input_hash,candidate_hash,body,authorization_revision) VALUES(?,?,?,?,?,?::jsonb,?)`, p.ProposalID, a.RootRunID, in.RequestID, hash, in.CandidateHash, string(body), p.AuthorizationRevision).Error; err != nil {
			return err
		}
		return tx.Exec(`UPDATE agent_business.run_authorization SET authorization_revision=?,barrier=true,current_proposal_id=? WHERE root_run_id=?`, p.AuthorizationRevision, p.ProposalID, a.RootRunID).Error
	})
	return p, err
}

var _ app.BusinessStore = (*Store)(nil)

// ApprovedProposalInTransaction proves that the current candidate was explicitly
// approved. It is consumed by a formally bound paid command, never by the model.
func (s *Store) ApprovedProposalInTransaction(tx *gorm.DB, g domain.Grant) (domain.ProposalInput, error) {
	a, err := s.load(tx, g.RootRunID)
	if err != nil {
		return domain.ProposalInput{}, err
	}
	if _, err = s.validate(tx, a, g); err != nil {
		return domain.ProposalInput{}, err
	}
	var row struct {
		Body       []byte
		ProposalID uuid.UUID
	}
	q := tx.Raw(`SELECT p.proposal_id,p.body FROM agent_business.proposal p JOIN agent_business.run_authorization a ON a.current_proposal_id=p.proposal_id WHERE a.root_run_id=? AND EXISTS(SELECT 1 FROM agent_business.control_decision d WHERE d.root_run_id=a.root_run_id AND d.action='approve' AND d.body->>'proposal_id'=p.proposal_id::text AND d.authorization_revision<=a.authorization_revision)`, a.RootRunID).Scan(&row)
	if q.Error != nil {
		return domain.ProposalInput{}, q.Error
	}
	if q.RowsAffected != 1 {
		return domain.ProposalInput{}, domain.ErrBlocked
	}
	var p domain.ProposalInput
	if json.Unmarshal(row.Body, &p) != nil {
		return p, domain.ErrInvalid
	}
	return p, nil
}

// ProposeInTransaction joins a formal tool command and its approval barrier in
// the caller's transaction. Nested GORM transactions are savepoints, not RPCs.
func (s *Store) ProposeInTransaction(tx *gorm.DB, in domain.ProposalInput) (domain.Proposal, error) {
	bound := *s
	bound.db = tx
	return bound.Propose(tx.Statement.Context, in)
}
