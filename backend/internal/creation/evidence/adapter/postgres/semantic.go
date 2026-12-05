package postgres

import (
	"encoding/json"
	"sort"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
)

// Profile identifies the pinned text representation, vector model, dimensions and instructions.
const Profile = "ark-251215-text-1024-asymmetric-v1"

// DeleteVectorTask retires one immutable external vector incarnation.
const DeleteVectorTask = "project.evidence_vector_delete"

// IndexTask is the durable provider queue task for one project policy generation.
const IndexTask = "project.evidence_embedding"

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
	ActiveProfile, ScanCursor                           string
	LimitCredits                                        int64
	Enabled                                             bool
	OrgID, ScopeID                                      uuid.UUID
}

// QueryReady reports whether this binary can encode queries in the active vector space.
func (p Policy) QueryReady() bool {
	return p.ActiveReleaseID != nil && *p.ActiveReleaseID == p.ReleaseID && p.ActiveProfile == Profile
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
 scan_cursor=CASE WHEN evidence_semantic_policy.enabled AND evidence_semantic_policy.actor_id=excluded.actor_id THEN evidence_semantic_policy.scan_cursor ELSE '' END,
 enabled=true,actor_id=excluded.actor_id,limit_credits=excluded.limit_credits`,
		project, actor, credits, uuid.New(), uuid.New()).Error
}

// DisablePolicy clears the active index and removes the project's derived vectors in the same transaction.
func DisablePolicy(tx *gorm.DB, project uuid.UUID) error {
	if err := tx.Exec("UPDATE workspace.evidence_semantic_policy SET enabled=false,active_release_id=NULL,active_profile='' WHERE project_id=?", project).Error; err != nil {
		return err
	}
	return deleteProjectVectors(tx, project)
}

// PrepareIndexSweep locks the project and its enabled generation together. An inactive project
// discards its index and remains scheduled. A missing or replaced generation terminates the sweep.
func PrepareIndexSweep(tx *gorm.DB, project, generation uuid.UUID) (policy Policy, inactive bool, err error) {
	var row struct {
		Policy        `gorm:"embedded"`
		ProjectActive bool
	}
	res := tx.Raw("SELECT "+policyColumns+",("+policyProjectActive+") AS project_active"+policySource+
		" AND s.generation=? FOR SHARE OF p,s", project, generation).Scan(&row)
	if res.Error != nil || res.RowsAffected == 0 {
		return Policy{}, false, res.Error
	}
	if row.ProjectActive {
		return row.Policy, false, nil
	}
	if err := tx.Exec("UPDATE workspace.evidence_semantic_policy SET active_release_id=NULL,active_profile='' WHERE project_id=? AND generation=?", project, generation).Error; err != nil {
		return Policy{}, false, err
	}
	return Policy{}, true, deleteProjectVectors(tx, project)
}

// ActivatePolicyIndex publishes the completed release and representation for the locked generation.
func ActivatePolicyIndex(tx *gorm.DB, p Policy) error {
	return tx.Exec("UPDATE workspace.evidence_semantic_policy SET active_release_id=?,active_profile=? WHERE project_id=? AND generation=?", p.ReleaseID, Profile, p.ProjectID, p.Generation).Error
}

// AdvancePolicyCursor records progress only while the same generation remains enabled.
func AdvancePolicyCursor(tx *gorm.DB, p Policy, cursor string) error {
	return tx.Exec("UPDATE workspace.evidence_semantic_policy SET scan_cursor=? WHERE project_id=? AND generation=? AND enabled", cursor, p.ProjectID, p.Generation).Error
}

func deleteProjectVectors(tx *gorm.DB, project uuid.UUID) error {
	return tx.Exec("DELETE FROM workspace.evidence_vector_manifest WHERE project_id=?", project).Error
}

// Passage contains the live evidence locator and the deterministic text to encode.
type Passage struct {
	evidence.Reference
	Text   string
	Cursor string
}

const passageText = "concat_ws(E'\\n',kind,nullif(title,''),nullif(aliases,''),nullif(excerpt,''))"

// New evidence kinds are lexical-only until their external embedding use is approved.
const eligible = `kind IN ?
 AND (title<>'' OR excerpt<>'') AND (kind<>'script_source' OR excerpt<>'')`
const currentJoin = "e.project_id=v.project_id AND e.kind=v.kind AND e.id=v.id AND e.part=v.part AND e.version=v.version"

// MissingPassages enumerates a bounded batch. Only source locators survive the worker step.
func MissingPassages(tx *gorm.DB, p Policy) ([]Passage, error) {
	var out []Passage
	const cursor = "e.kind||'/'||e.id::text||'/'||lpad(e.part::text,5,'0')"
	err := tx.Raw(`SELECT e.kind,e.id,e.part,e.version,`+cursor+` AS cursor,`+passageText+` AS text FROM workspace.current_project_evidence e
 WHERE project_id=? AND `+eligible+` AND NOT EXISTS(SELECT 1 FROM workspace.evidence_vector_manifest v WHERE `+currentJoin+` AND v.generation=? AND v.release_id=? AND v.profile=? AND v.indexed)
 ORDER BY ((`+cursor+`) <= ?),cursor LIMIT 16`, p.ProjectID, evidence.EmbeddingKinds(), p.Generation, p.ReleaseID, Profile, p.ScanCursor).Scan(&out).Error
	return out, err
}

// ListEmbeddingPassages enumerates the current eligible corpus independently of
// the legacy writer's cursor and manifest. Use a bounded limit in the caller.
func ListEmbeddingPassages(tx *gorm.DB, project uuid.UUID, after evidence.Reference, limit int) ([]Passage, error) {
	query := tx.Table("workspace.current_project_evidence").
		Select("kind,id,part,version,"+passageText+" AS text").
		Where("project_id=? AND "+eligible, project, evidence.EmbeddingKinds())
	if after.ID != uuid.Nil {
		query = query.Where("(kind,id,part) > (?,?,?)", after.Kind, after.ID, after.Part)
	}
	var passages []Passage
	err := query.Order("kind,id,part").Limit(limit).Scan(&passages).Error
	return passages, err
}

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

// VectorScope identifies the external collection subset for a current policy.
func (p Policy) VectorScope() evidence.VectorScope {
	return evidence.VectorScope{OrgID: p.OrgID, ProjectID: p.ProjectID, Generation: p.Generation, ReleaseID: p.ReleaseID, Profile: Profile}
}

// StageVector records a recoverable write before any external I/O. A retry keeps its original ID.
func StageVector(tx *gorm.DB, p Policy, ref evidence.Reference) (uuid.UUID, error) {
	var row struct{ VectorID uuid.UUID }
	args := []any{p.Generation, p.ReleaseID, Profile, p.ProjectID, ref.Kind, ref.ID, ref.Part, ref.Version, evidence.EmbeddingKinds()}
	err := tx.Exec(`INSERT INTO workspace.evidence_vector_manifest(project_id,generation,release_id,profile,kind,id,part,version)
 SELECT project_id,?,?,?,kind,id,part,version FROM workspace.current_project_evidence
 WHERE project_id=? AND kind=? AND id=? AND part=? AND version=? AND `+eligible+` ON CONFLICT DO NOTHING`, args...).Error
	if err != nil {
		return row.VectorID, err
	}
	err = tx.Raw(`SELECT vector_id FROM workspace.evidence_vector_manifest WHERE project_id=? AND generation=? AND release_id=? AND profile=? AND kind=? AND id=? AND part=? AND version=? AND NOT indexed`,
		p.ProjectID, p.Generation, p.ReleaseID, Profile, ref.Kind, ref.ID, ref.Part, ref.Version).Scan(&row).Error
	return row.VectorID, err
}

// CompleteVector serializes one bounded external write with the retirement of that
// incarnation. This transaction holds only the manifest row, never the worker fence or project lock.
func CompleteVector(tx *gorm.DB, id uuid.UUID, write func() error) error {
	var pending struct{ VectorID uuid.UUID }
	row := tx.Raw("SELECT vector_id FROM workspace.evidence_vector_manifest WHERE vector_id=? AND NOT indexed FOR UPDATE", id).Scan(&pending)
	if row.Error != nil || row.RowsAffected == 0 {
		return row.Error
	}
	if err := write(); err != nil {
		return err
	}
	return tx.Exec("UPDATE workspace.evidence_vector_manifest SET indexed=true WHERE vector_id=?", id).Error
}

// PruneVectors removes dropped sources and generations outside an active cutover.
func PruneVectors(tx *gorm.DB, p Policy) error {
	return tx.Exec(`DELETE FROM workspace.evidence_vector_manifest v WHERE project_id=? AND
 (generation<>? OR ((release_id,profile)<>(?,?) AND (release_id,profile) IS DISTINCT FROM (?,?)) OR NOT EXISTS(SELECT 1 FROM workspace.current_project_evidence e WHERE `+currentJoin+`))`,
		p.ProjectID, p.Generation, p.ReleaseID, Profile, p.ActiveReleaseID, p.ActiveProfile).Error
}

// HybridSearch returns current sources only. Exact names and ambiguity take precedence.
func HybridSearch(tx *gorm.DB, p Policy, q evidence.Query, ids []uuid.UUID) (evidence.Result, error) {
	q, err := q.Normalize()
	if err != nil {
		return evidence.Result{}, err
	}
	lexical, err := search(tx, p.ProjectID, q, 20)
	original := lexical
	original.Items = original.Items[:min(q.Limit, len(original.Items))]
	if err != nil || lexical.Exact || !p.QueryReady() || ids == nil {
		return original, err
	}
	if !q.AllowsEmbedding() {
		return original, nil
	}
	data, err := json.Marshal(ids)
	if err != nil {
		return original, err
	}
	// Candidate IDs alone confer no authority. Recheck scope, current source version,
	// embedding policy and the caller's requested kinds before returning any text.
	kinds := q.Kinds
	if len(kinds) == 0 {
		kinds = evidence.EmbeddingKinds()
	}
	var rows []row
	err = tx.Raw(`SELECT e.* FROM jsonb_array_elements_text(?::jsonb) WITH ORDINALITY AS hit(id,pos)
 JOIN workspace.evidence_vector_manifest v ON v.vector_id=hit.id::uuid
 JOIN workspace.current_project_evidence e ON `+currentJoin+`
 WHERE v.project_id=? AND v.generation=? AND v.release_id=? AND v.profile=? AND v.indexed AND e.kind IN ?
 ORDER BY hit.pos`, string(data), p.ProjectID, p.Generation, p.ReleaseID, Profile, kinds).Scan(&rows).Error
	if err == nil {
		original.RetrievalMode = "hybrid"
		lexical.RetrievalMode = "hybrid"
	}
	if err != nil || len(rows) == 0 {
		return original, err
	}
	scores := map[evidence.Reference]float64{}
	items := map[evidence.Reference]evidence.Item{}
	add := func(i int, item evidence.Item) {
		scores[item.Reference] += 1 / float64(61+i)
		items[item.Reference] = item
	}
	for i, item := range lexical.Items {
		add(i, item)
	}
	for i, r := range rows {
		add(i, r.item())
	}
	fused := make([]evidence.Item, 0, len(items))
	for _, item := range items {
		fused = append(fused, item)
	}
	sort.Slice(fused, func(i, j int) bool {
		a, b := fused[i], fused[j]
		if scores[a.Reference] != scores[b.Reference] {
			return scores[a.Reference] > scores[b.Reference]
		}
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		if a.ID != b.ID {
			return a.ID.String() < b.ID.String()
		}
		return a.Part < b.Part
	})
	lexical.Status = "ok"
	lexical.Items = fused[:min(q.Limit, len(fused))]
	return lexical, nil
}
