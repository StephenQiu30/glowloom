package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// ErrYjsContention asks callers to re-read the durable fence.
var ErrYjsContention = errors.New("collaboration baseline changed")

// ErrYjsNotEnabled requires a revision-fenced document initialization.
var ErrYjsNotEnabled = errors.New("collaboration migration required")

// YjsBinding binds an isolated computation to a durable document baseline.
type YjsBinding struct {
	DocumentID uuid.UUID `json:"documentId"`
	Epoch      uuid.UUID `json:"epoch"`
	WriterTerm Revision  `json:"writerTerm"`
	CommitSeq  Revision  `json:"commitSeq"`
}

// YjsState is read atomically with its business projection.
type YjsState struct {
	CheckpointID   uuid.UUID      `json:"-"`
	PositionTail   [][]byte       `json:"-"`
	PositionAnchor PositionAnchor `json:"-"`
	// CommandDocument is the same transaction native view used for semantic validation.
	CommandDocument  domain.Document `json:"-"`
	RestorationNodes []NodeDTO       `json:"-"`
	YjsBinding
	State     []byte      `json:"state"`
	GraphHash string      `json:"graphHash"`
	Document  DocumentDTO `json:"document"`
}

// YjsUpdate is immutable once dispatched; its identity survives reconnects.
type YjsUpdate struct {
	StoryboardCommand bool           `json:"-"`
	RequireGuard      bool           `json:"-"`
	Epoch             uuid.UUID      `json:"epoch"`
	SessionID         uuid.UUID      `json:"sessionId"`
	UpdateID          uuid.UUID      `json:"updateId"`
	Update            []byte         `json:"update"`
	PayloadHash       string         `json:"payloadHash"`
	ReviewSeq         *Revision      `json:"reviewSeq,omitempty"`
	Guard             *YjsWriteGuard `json:"guard,omitempty"`
}

// YjsWriteGuard freezes the visible baseline and a local causal predecessor.
type YjsWriteGuard struct {
	BaseSeq       Revision   `json:"baseSeq"`
	AfterUpdateID *uuid.UUID `json:"afterUpdateId,omitempty"`
}

// YjsConflictGroups is derived by the isolated runtime from the actual Yjs update.
type YjsConflictGroups struct {
	Reads  []string `json:"reads"`
	Writes []string `json:"writes"`
}

// YjsRestoration is a runtime-decoded intent; the store must prove the original deletion.
type YjsRestoration struct {
	ID              uuid.UUID   `json:"id"`
	Epoch           uuid.UUID   `json:"epoch"`
	SourceCommitSeq Revision    `json:"sourceCommitSeq"`
	Nodes           []uuid.UUID `json:"nodes"`
	Connections     []uuid.UUID `json:"connections"`
}

// YjsCandidate is a trusted runtime result, never a browser-supplied projection.
type YjsCandidate struct {
	PositionCheckpointID *uuid.UUID         `json:"positionCheckpointId,omitempty"`
	CommandUpdate        []byte             `json:"commandUpdate,omitempty"`
	AppliedUpdate        []byte             `json:"appliedUpdate,omitempty"`
	Transition           *YjsRestoration    `json:"transition,omitempty"`
	ConflictGroups       *YjsConflictGroups `json:"conflictGroups,omitempty"`
	YjsBinding
	State       []byte      `json:"state"`
	StateHash   string      `json:"stateHash"`
	GraphHash   string      `json:"graphHash"`
	UpdateID    uuid.UUID   `json:"updateId,omitempty"`
	PayloadHash string      `json:"payloadHash,omitempty"`
	Effect      string      `json:"effect,omitempty"`
	Projection  DocumentDTO `json:"projection"`
}

// YjsReceiptStatus is the durable outcome of one Yjs update.
type YjsReceiptStatus string

// Yjs receipt states distinguish accepted commands from proven non-application.
const (
	YjsReceiptStatusAccepted YjsReceiptStatus = "accepted"
	YjsReceiptStatusRejected YjsReceiptStatus = "rejected"
)

// YjsReceipt is committed with the binary state, graph, and publication event.
type YjsReceipt struct {
	// Populated only on a fresh, committed checkpoint. Never serialize a
	// process-local cache entry into receipts, replay records or outbox events.
	PreparedLayout  *PositionBase    `json:"-"`
	Epoch           uuid.UUID        `json:"epoch"`
	CommitSeq       Revision         `json:"commitSeq"`
	ContentRevision Revision         `json:"contentRevision"`
	GraphHash       string           `json:"graphHash"`
	UpdateID        uuid.UUID        `json:"updateId"`
	PayloadHash     string           `json:"payloadHash"`
	Effect          string           `json:"effect,omitempty"`
	Code            string           `json:"code,omitempty"`
	Status          YjsReceiptStatus `json:"status"`
	Update          []byte           `json:"update,omitempty"`
}

// YjsRuntime computes isolated candidates without database access.
type YjsRuntime interface {
	Initialize(context.Context, YjsState) (YjsCandidate, error)
	Prepare(context.Context, YjsState, YjsUpdate) (YjsCandidate, error)
}

// YjsStore owns authoritative permission checks and atomic acceptance.
type YjsStore interface {
	ReadYjsHead(context.Context, identity.Principal, uuid.UUID) (YjsHead, error)
	ReadYjsDeltas(context.Context, identity.Principal, uuid.UUID, YjsDeltaRange) ([]YjsDelta, error)
	LoadYjs(context.Context, identity.Principal, uuid.UUID) (YjsState, error)
	InitializeYjs(context.Context, identity.Principal, YjsState, YjsCandidate) (YjsState, error)
	CommitYjs(context.Context, identity.Principal, YjsState, YjsUpdate, *YjsCandidate, string) (YjsReceipt, error)
	ResolveYjs(context.Context, identity.Principal, uuid.UUID, YjsUpdate) (*YjsReceipt, error)
}

// YjsRejection may be persisted only after rechecking the candidate baseline.
type YjsRejection struct{ Code string }

func (e *YjsRejection) Error() string { return e.Code }

// YjsService coordinates prepare outside locks and commit under the durable fence.
type YjsService struct {
	positions positionHeads
	store     YjsStore
	runtime   YjsRuntime
}

// NewYjsService injects authority and isolated computation.
func NewYjsService(store YjsStore, runtime YjsRuntime) *YjsService {
	return &YjsService{store: store, runtime: runtime}
}

// YjsHead identifies changes without materializing the graph or binary document.
type YjsHead struct {
	Epoch               uuid.UUID
	CommitSeq, Revision Revision
	Writable            bool
}

// Head reads the authorized collaboration version.
func (s *YjsService) Head(ctx context.Context, a identity.Principal, id uuid.UUID) (YjsHead, error) {
	return s.store.ReadYjsHead(ctx, a, id)
}

// YjsDeltaRange binds the caller's projection and wire capabilities to the
// exact head already observed by this connection.
type YjsDeltaRange struct {
	// Only identify commits made by the current authenticated actor in this
	// editor session. Other sessions receive ordinary document changes.
	SessionID             uuid.UUID
	Epoch                 uuid.UUID
	FromSeq, FromRevision Revision
	Head                  YjsHead
	Positions             bool
}

// YjsProjectionDelta carries the persisted graph changes for one accepted update.
type YjsProjectionDelta struct {
	Positions    []domain.PositionChange `json:"positions,omitempty"`
	FromRevision Revision                `json:"fromRevision"`
	Document     DocumentDTO             `json:"document"`
	RemovedNodes []uuid.UUID             `json:"removedNodes,omitempty"`
	RemovedEdges []uuid.UUID             `json:"removedEdges,omitempty"`
}

// YjsDelta pairs the accepted causal update and its authoritative projection changes.
type YjsDelta struct {
	OwnUpdateID *uuid.UUID `json:"ownUpdateId,omitempty"`
	CommitSeq   Revision   `json:"commitSeq"`
	GraphHash   string     `json:"graphHash"`
	Update      []byte     `json:"update"`
	YjsProjectionDelta
}

// Deltas returns an authorized contiguous range, or nil when a snapshot is required.
func (s *YjsService) Deltas(ctx context.Context, a identity.Principal, id uuid.UUID, span YjsDeltaRange) ([]YjsDelta, error) {
	return s.store.ReadYjsDeltas(ctx, a, id, span)
}

// Changes reads a fresh authorized head and any contiguous updates after the
// client's cursor. A zero epoch requests the head alone. A cursor cannot
// supply its own head or permissions.
func (s *YjsService) Changes(ctx context.Context, a identity.Principal, id uuid.UUID, cursor YjsDeltaRange) (YjsHead, []YjsDelta, error) {
	cursor.Head = YjsHead{}
	if reader, ok := s.store.(interface {
		ReadYjsChanges(context.Context, identity.Principal, uuid.UUID, YjsDeltaRange) (YjsHead, []YjsDelta, error)
	}); ok {
		return reader.ReadYjsChanges(ctx, a, id, cursor)
	}
	head, err := s.Head(ctx, a, id)
	if err != nil || cursor.Epoch == uuid.Nil || cursor.Epoch != head.Epoch || cursor.FromSeq >= head.CommitSeq {
		return head, nil, err
	}
	cursor.Head = head
	deltas, err := s.Deltas(ctx, a, id, cursor)
	return head, deltas, err
}

// Load returns an authorized atomic state and projection.
func (s *YjsService) Load(ctx context.Context, a identity.Principal, id uuid.UUID) (YjsState, error) {
	return s.loadSnapshot(ctx, a, id, true)
}

func (s *YjsService) loadSnapshot(ctx context.Context, a identity.Principal, id uuid.UUID, warm bool) (YjsState, error) {
	raw, err := s.store.LoadYjs(ctx, a, id)
	if err != nil {
		return YjsState{}, err
	}
	return s.prepareSnapshot(ctx, raw, warm)
}

// Initialize converts a revision-fenced document exactly once.
func (s *YjsService) Initialize(ctx context.Context, a identity.Principal, id uuid.UUID, revision Revision) (YjsState, error) {
	// Two editors can observe the same empty checkpoint on first join. Let
	// only one convert it locally. Each waiter still loads its own authorized
	// state, and the transactional revision fence covers other instances.
	release, err := s.positions.acquire(ctx, id)
	if err != nil {
		return YjsState{}, err
	}
	defer release()
	base, err := s.Load(ctx, a, id)
	if err != nil {
		return YjsState{}, err
	}
	if len(base.State) > 0 {
		return base, nil
	}
	if base.Document.Revision != revision {
		return YjsState{}, ErrYjsContention
	}
	if !base.Document.Permissions.Write {
		return YjsState{}, domain.ErrGraphReadOnly
	}
	body, err := json.Marshal(base.Document)
	if err != nil {
		return YjsState{}, err
	}
	if len(body) > domain.MaxDocumentBytes {
		return YjsState{}, &domain.OperationError{Code: "canvas_capacity_exceeded"}
	}
	base.Epoch = uuid.New()
	base.WriterTerm = 1
	candidate, err := s.runtime.Initialize(ctx, base)
	if err != nil {
		return YjsState{}, err
	}
	if err = validateYjsCandidate(base, candidate); err != nil {
		return YjsState{}, err
	}
	commitCtx, err := commitAdmission(ctx, a, id)
	if err != nil {
		return YjsState{}, err
	}
	initialized, err := s.store.InitializeYjs(commitCtx, a, base, candidate)
	if !errors.Is(err, ErrYjsContention) {
		if err != nil {
			return YjsState{}, err
		}
		return s.prepareSnapshot(ctx, initialized, true)
	}
	current, err := s.Load(ctx, a, id)
	if err != nil {
		return YjsState{}, err
	}
	if len(current.State) == 0 {
		return YjsState{}, ErrYjsContention
	}
	return current, nil
}
func validYjsUpdate(update YjsUpdate) error {
	digest := sha256.Sum256(update.Update)
	if update.Guard != nil && (update.Guard.BaseSeq < 0 || (update.Guard.AfterUpdateID != nil && (*update.Guard.AfterUpdateID == uuid.Nil || *update.Guard.AfterUpdateID == update.UpdateID))) {
		return domain.ErrInvalidCommand
	}
	if update.Epoch == uuid.Nil || update.SessionID == uuid.Nil || update.UpdateID == uuid.Nil || (update.ReviewSeq != nil && *update.ReviewSeq < 0) || len(update.Update) == 0 || len(update.Update) > 768<<10 || hex.EncodeToString(digest[:]) != update.PayloadHash {
		return domain.ErrInvalidCommand
	}
	return nil
}
func validateYjsCandidate(base YjsState, candidate YjsCandidate) error {
	digest := sha256.Sum256(candidate.State)
	if candidate.YjsBinding != base.YjsBinding || len(candidate.State) == 0 || len(candidate.State) > 8<<20 || hex.EncodeToString(digest[:]) != candidate.StateHash || len(candidate.GraphHash) != 64 {
		return fmt.Errorf("invalid runtime candidate binding")
	}
	return nil
}

// Resolve checks the immutable original identity under current read authority.
func (s *YjsService) Resolve(ctx context.Context, a identity.Principal, id uuid.UUID, update YjsUpdate) (*YjsReceipt, error) {
	if err := validYjsUpdate(update); err != nil {
		return nil, err
	}
	return s.store.ResolveYjs(ctx, a, id, update)
}

// Submit prepares outside the database lock and atomically accepts or rejects.
func (s *YjsService) Submit(ctx context.Context, a identity.Principal, id uuid.UUID, update YjsUpdate) (YjsReceipt, error) {
	if err := validYjsUpdate(update); err != nil {
		return YjsReceipt{}, err
	}
	for attempt := 0; attempt < 4; attempt++ {
		if err := ctx.Err(); err != nil {
			return YjsReceipt{}, err
		}
		receipt, err := s.store.ResolveYjs(ctx, a, id, update)
		if err != nil {
			return YjsReceipt{}, err
		}
		if receipt != nil {
			return *receipt, nil
		}
		move := mayMove(update)
		var before uuid.UUID
		// Non-layout edits only use a warm head. Never rebuild an index to
		// discover whether an arbitrary rich-text update can be projected.
		if move || (smallGuardedEdit(update) && s.positions.get(id).CheckpointID != uuid.Nil) {
			if result, handled, e := s.tryPositions(ctx, a, id, update); handled || e != nil {
				return result, e
			}
			// A miss may have retired this exact checkpoint. Remember the
			// surviving identity to avoid preparing an unsupported edit twice.
			before = s.positions.get(id).CheckpointID
		}
		base, err := s.loadSnapshot(ctx, a, id, move)
		if err != nil {
			return YjsReceipt{}, err
		}
		if len(base.State) == 0 {
			return YjsReceipt{}, ErrYjsNotEnabled
		}
		if move && base.CheckpointID != before {
			if result, handled, e := s.tryPositions(ctx, a, id, update); handled || e != nil {
				return result, e
			}
		}
		code := ""
		var candidate *YjsCandidate
		switch {
		case base.Epoch != update.Epoch:
			code = "EPOCH_CHANGED"
		case update.RequireGuard && update.Guard == nil:
			code = "WRITE_BASE_REQUIRED"
		case update.Guard != nil && update.Guard.BaseSeq > base.CommitSeq:
			code = "INVALID_WRITE_BASE"
		case update.ReviewSeq != nil && *update.ReviewSeq != base.CommitSeq:
			code = "REVIEW_STALE"
		default:
			prepared, prepareErr := s.runtime.Prepare(ctx, base, update)
			var rejected *YjsRejection
			switch {
			case errors.As(prepareErr, &rejected):
				code = rejected.Code
			case prepareErr != nil:
				return YjsReceipt{}, prepareErr
			default:
				if err := validateYjsCandidate(base, prepared); err != nil {
					return YjsReceipt{}, err
				}
				if prepared.UpdateID != update.UpdateID || prepared.PayloadHash != update.PayloadHash {
					return YjsReceipt{}, fmt.Errorf("runtime changed request identity")
				}
				candidate = &prepared
			}
		}
		commitCtx, err := commitAdmission(ctx, a, id)
		if err != nil {
			return YjsReceipt{}, err
		}
		if candidate != nil {
			facts, err := s.prepareMedia(commitCtx, base.Document, candidate.Projection)
			if err != nil {
				return YjsReceipt{}, err
			}
			commitCtx = context.WithValue(commitCtx, preparedMediaKey{}, facts)
		}
		result, err := s.store.CommitYjs(commitCtx, a, base, update, candidate, code)
		if errors.Is(err, ErrYjsContention) {
			continue
		}
		if err == nil && result.PreparedLayout != nil && result.Status == YjsReceiptStatusAccepted {
			s.positions.put(*result.PreparedLayout)
			result.PreparedLayout = nil
		}
		return result, err
	}
	return YjsReceipt{}, ErrYjsContention
}
