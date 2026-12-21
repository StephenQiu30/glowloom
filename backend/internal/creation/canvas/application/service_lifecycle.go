package application

import (
	"context"
	"crypto/sha256"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

var (
	// ErrServiceConflict marks an incompatible retry or invalid service state.
	ErrServiceConflict = errors.New("canvas service command conflicts with its original input")
)

// AssetSeed binds a system template to its original authorized creation request.
type AssetSeed struct {
	ActorID, Key                   uuid.UUID
	RequestHash, Kind, TemplateKey string
}

// MediaContainerRootID identifies the technical primary required to register
// a standalone media project. User-created conversation canvases have their own IDs.
func MediaContainerRootID(project uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(project, []byte("independent-media/root"))
}

// ProjectRegistration binds one Backend creation operation to one Canvas document.
type ProjectRegistration struct {
	Seed        *AssetSeed `gorm:"-"`
	OperationID uuid.UUID
	ProjectID   uuid.UUID
	CanvasID    uuid.UUID
	OrgID       uuid.UUID
	ScopeID     uuid.UUID
	Name        string
}

// Valid reports whether the registration IDs and display name can be accepted.
func (p ProjectRegistration) Valid() bool {
	return p.OperationID != uuid.Nil && p.ProjectID != uuid.Nil && p.CanvasID != uuid.Nil &&
		p.OrgID != uuid.Nil && p.ScopeID != uuid.Nil && strings.TrimSpace(p.Name) == p.Name &&
		p.Name != "" && utf8.ValidString(p.Name) && utf8.RuneCountInString(p.Name) <= 128 && !strings.ContainsRune(p.Name, 0)
}

// ProjectRegistrationState describes the persisted outcome of a project registration.
type ProjectRegistrationState string

const (
	// ProjectRegistered identifies an active registration. ProjectAborted identifies a cancelled one.
	ProjectRegistered ProjectRegistrationState = "created"
	// ProjectAborted identifies a cancelled project registration.
	ProjectAborted ProjectRegistrationState = "aborted"
)

// AuthorityVersion pairs a Backend fact with the version later fenced by Canvas.
type AuthorityVersion struct {
	Kind     string    `json:"kind"`
	Subject  uuid.UUID `json:"subject_id"`
	Revision int64     `json:"revision"`
}

// AccessAdmission is established by the service boundary from Backend authority,
// in advance of taking any Canvas transaction locks.
type AccessAdmission struct {
	Actor        identity.Principal
	ProjectID    uuid.UUID
	DocumentID   uuid.UUID
	Writable     bool
	ExpiresAt    time.Time
	Versions     []AuthorityVersion
	Presentation ProjectPresentation
	SubjectFacts SubjectResolver    `json:"-"`
	MediaFacts   MediaFactsResolver `json:"-"`
}

type accessAdmissionKey struct{}

// WithAccessAdmission makes Backend authority available to the Canvas operation.
func WithAccessAdmission(ctx context.Context, admission AccessAdmission) context.Context {
	return context.WithValue(ctx, accessAdmissionKey{}, admission)
}

// ReadAccessAdmission returns the Backend authority attached to the operation.
func ReadAccessAdmission(ctx context.Context) (AccessAdmission, bool) {
	admission, ok := ctx.Value(accessAdmissionKey{}).(AccessAdmission)
	return admission, ok
}

type recheckAccessKey struct{}

// WithCommitAdmission refreshes the admission after Yjs computation and prior
// to entering the Canvas write transaction.
func WithCommitAdmission(ctx context.Context, recheck func(context.Context) (AccessAdmission, error)) context.Context {
	return context.WithValue(ctx, recheckAccessKey{}, recheck)
}

func commitAdmission(ctx context.Context, actor identity.Principal, document uuid.UUID) (context.Context, error) {
	recheck, ok := ctx.Value(recheckAccessKey{}).(func(context.Context) (AccessAdmission, error))
	if !ok {
		return ctx, nil
	}
	access, err := recheck(ctx)
	if err != nil {
		return ctx, err
	}
	if access.Actor != actor || access.DocumentID != document || !access.Writable {
		return ctx, identity.ErrForbidden
	}
	return WithAccessAdmission(ctx, access), nil
}

func (v AuthorityVersion) key() string {
	return v.Kind + "/" + v.Subject.String()
}

// OrderedAuthorityVersions fixes the lock order and rejects ambiguous facts.
func OrderedAuthorityVersions(versions []AuthorityVersion) ([]AuthorityVersion, error) {
	if len(versions) == 0 || len(versions) > 64 {
		return nil, ErrServiceConflict
	}
	out := slices.Clone(versions)
	slices.SortFunc(out, func(a, b AuthorityVersion) int { return strings.Compare(a.key(), b.key()) })
	for i, v := range out {
		switch v.Kind {
		case "account", "platform_account", "session", "membership", "scope", "project", "canvas", "agent_run", "agent_owner":
		default:
			return nil, ErrServiceConflict
		}
		if v.Subject == uuid.Nil || v.Revision < 1 || i > 0 && out[i-1].key() == v.key() {
			return nil, ErrServiceConflict
		}
	}
	return out, nil
}

// MembershipAuthoritySubject identifies the same membership in both databases.
func MembershipAuthoritySubject(scope, actor uuid.UUID) uuid.UUID {
	var pair [32]byte
	copy(pair[:16], scope[:])
	copy(pair[16:], actor[:])
	digest := sha256.Sum256(pair[:])
	return uuid.UUID(digest[:16])
}
