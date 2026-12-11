package postgres

import (
	"context"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
)

// Profile identifies the pinned text representation, vector model, dimensions and instructions.
const Profile = "ark-251215-text-1024-asymmetric-v1"

// Each project generation has exactly one vector writer, or none after rollback.
const (
	WriterAgent   = "agent"
	WriterLexical = "lexical"
)

const (
	policyModelJoin     = "LEFT JOIN ai.available_model m ON m.capability='text.embed' AND m.name=p.default_models->>'text.embed'"
	policyProjectActive = "NOT p.is_delete AND p.status='active'"
	policyColumns       = "s.*,p.org_id,p.owner_scope_id AS scope_id,m.id AS release_id"
	policySource        = ` FROM workspace.project p JOIN workspace.evidence_semantic_policy s ON s.project_id=p.id
 ` + policyModelJoin + ` WHERE s.project_id=? AND s.enabled`
)

// Policy binds a project to its operator, cumulative allowance and embedding releases.
type Policy struct {
	ProjectID, BudgetID, Generation, ActorID, ReleaseID uuid.UUID
	ActiveReleaseID                                     *uuid.UUID
	ActiveProfile, IndexWriter                          string
	LimitCredits                                        int64
	Enabled                                             bool
	OrgID, ScopeID                                      uuid.UUID
}

// QueryReady reports whether this binary can encode queries in the active vector space.
func (p Policy) QueryReady() bool {
	return p.IndexWriter == WriterAgent && p.ReleaseID != uuid.Nil && p.ActiveReleaseID != nil && *p.ActiveReleaseID == p.ReleaseID && p.ActiveProfile == Profile
}

// ReadPolicy locks the active project policy until admission or publication commits.
func ReadPolicy(tx *gorm.DB, project uuid.UUID) (Policy, error) {
	var p Policy
	err := tx.Raw("SELECT "+policyColumns+policySource+" AND "+policyProjectActive+" FOR SHARE OF p,s", project).Scan(&p).Error
	return p, err
}

// EnablePolicy retains the budget identity and starts a new generation after disable or actor change.
func EnablePolicy(tx *gorm.DB, project, actor uuid.UUID, credits int64) error {
	return tx.Exec(`INSERT INTO workspace.evidence_semantic_policy(project_id,actor_id,limit_credits,generation,budget_id) VALUES(?,?,?,?,?)
 ON CONFLICT(project_id) DO UPDATE SET generation=CASE WHEN evidence_semantic_policy.enabled AND evidence_semantic_policy.actor_id=excluded.actor_id
 THEN evidence_semantic_policy.generation ELSE excluded.generation END,
 active_release_id=CASE WHEN evidence_semantic_policy.enabled AND evidence_semantic_policy.actor_id=excluded.actor_id THEN evidence_semantic_policy.active_release_id END,
 active_profile=CASE WHEN evidence_semantic_policy.enabled AND evidence_semantic_policy.actor_id=excluded.actor_id THEN evidence_semantic_policy.active_profile ELSE '' END,
 enabled=true,actor_id=excluded.actor_id,limit_credits=excluded.limit_credits`,
		project, actor, credits, uuid.New(), uuid.New()).Error
}

// DisablePolicy clears the active read pointer. The Agent cleanup task retires the derived vectors.
func DisablePolicy(tx *gorm.DB, project uuid.UUID) error {
	return tx.Exec("UPDATE workspace.evidence_semantic_policy SET enabled=false,active_release_id=NULL,active_profile='' WHERE project_id=?", project).Error
}

// ActivatePolicyIndex publishes the completed release and representation for the locked generation.
func ActivatePolicyIndex(tx *gorm.DB, p Policy) error {
	return tx.Exec("UPDATE workspace.evidence_semantic_policy SET active_release_id=?,active_profile=? WHERE project_id=? AND generation=?", p.ReleaseID, Profile, p.ProjectID, p.Generation).Error
}

// Passage contains the live evidence locator and the deterministic text to encode.
type Passage struct {
	evidence.Reference
	Text string
}

const passageText = "concat_ws(E'\\n',kind,nullif(title,''),nullif(aliases,''),nullif(excerpt,''))"

// New evidence kinds are lexical-only until their external embedding use is approved.
const eligible = `kind IN ?
 AND (title<>'' OR excerpt<>'') AND (kind<>'script_source' OR excerpt<>'')`
const currentJoin = "e.project_id=v.project_id AND e.kind=v.kind AND e.id=v.id AND e.part=v.part AND e.version=v.version"

// ReadEmbeddingPassage verifies an exact live passage and returns the only text
// an Agent project embedding plan may encode for the pinned source version.
func ReadEmbeddingPassage(tx *gorm.DB, project uuid.UUID, ref evidence.Reference) (Passage, error) {
	var out Passage
	normalized, err := ref.Normalize()
	if err != nil || normalized.Version == "" {
		return out, evidence.ErrInvalid
	}
	query := tx.Raw(`SELECT e.kind,e.id,e.part,e.version,`+passageText+` AS text
		FROM workspace.current_project_evidence e
		WHERE e.project_id=? AND e.kind=? AND e.id=? AND e.part=? AND e.version=? AND `+eligible,
		project, normalized.Kind, normalized.ID, normalized.Part, normalized.Version, evidence.EmbeddingKinds()).Scan(&out)
	if query.Error != nil {
		return out, query.Error
	}
	if query.RowsAffected != 1 {
		return out, ErrStale
	}
	return out, nil
}

// ReadPolicyOrg resolves the enabled policy organization before the ACL check.
func ReadPolicyOrg(tx *gorm.DB, project uuid.UUID) (org uuid.UUID, err error) {
	err = tx.Raw("SELECT p.org_id"+policySource, project).Row().Scan(&org)
	return org, err
}

// LockPolicyChange serializes changes for a project, including first-time setup
// before a policy row exists. The advisory lock ends with the caller's transaction.
func LockPolicyChange(ctx context.Context, tx *gorm.DB, project uuid.UUID) error {
	return tx.WithContext(ctx).Exec("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", "evidence/"+project.String()).Error
}
