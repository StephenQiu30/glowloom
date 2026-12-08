package agent

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

type episodeHead struct {
	VersionID, CanvasID uuid.UUID
	Title               string
	Start, End          int
	StructureID         *uuid.UUID
	Spans               []byte
}

func readEpisodeHead(ctx context.Context, db *gorm.DB, scope domain.Scope, id uuid.UUID, lock bool) (episodeHead, error) {
	var h episodeHead
	q := `SELECT e.script_version_id,p.initial_canvas_id,e.title,e.span_start,e.span_end,e.confirmed_structure_id,v.source_spans
 FROM script.episode e JOIN workspace.project p ON p.id=e.project_id AND p.org_id=e.org_id
 JOIN canvas.document d ON d.id=p.initial_canvas_id AND d.project_id=p.id AND NOT d.is_delete
 JOIN script.project_state s ON s.project_id=p.id
 JOIN script.version_head vh ON vh.version_id=COALESCE(s.adopted_version_id,s.draft_version_id) AND vh.confirmed_split_set_id IS NOT NULL
 JOIN script.script_version v ON v.id=e.script_version_id AND v.project_id=p.id
 WHERE e.id=? AND e.project_id=? AND e.org_id=? AND NOT e.is_delete AND NOT p.is_delete AND p.initial_canvas_id IS NOT NULL
 AND ((e.script_version_id=vh.version_id AND vh.confirmed_split_set_id=e.split_set_id) OR
 (SELECT sc.episodes FROM script.split_confirmation sc WHERE sc.org_id=e.org_id AND sc.project_id=e.project_id AND sc.version_id=vh.version_id AND sc.formal_set_id=vh.confirmed_split_set_id ORDER BY sc.revision DESC LIMIT 1) @> jsonb_build_array(jsonb_build_object('id',e.id)))`
	if lock {
		q += " FOR SHARE OF e,p,s,vh,d"
	}
	err := db.WithContext(ctx).Raw(q, id, scope.ProjectID, scope.OrgID).Row().Scan(&h.VersionID, &h.CanvasID, &h.Title, &h.Start, &h.End, &h.StructureID, &h.Spans)
	if errors.Is(err, sql.ErrNoRows) {
		return h, domain.ErrNotFound
	}
	return h, err
}

func savedEpisode(ctx context.Context, db *gorm.DB, id uuid.UUID, h episodeHead) (app.EpisodeProduction, error) {
	out := app.EpisodeProduction{EpisodeID: id, CanvasID: h.CanvasID, Title: h.Title, Definitions: []app.EpisodeDefinition{}}
	var definitions, scenes []byte
	var structure *uuid.UUID
	err := db.WithContext(ctx).Raw("SELECT revision,structure_id,continuity,definitions,scenes FROM agent_business.episode_production WHERE episode_id=?", id).Row().Scan(&out.Revision, &structure, &out.Continuity, &definitions, &scenes)
	if errors.Is(err, sql.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if structure != nil && h.StructureID != nil && *structure == *h.StructureID || structure == nil && h.StructureID == nil {
		if err = json.Unmarshal(definitions, &out.Definitions); err != nil {
			return out, err
		}
		err = json.Unmarshal(scenes, &out.Scenes)
		for i := range out.Scenes {
			out.Scenes[i].Source.EpisodeID = &id
			out.Scenes[i].Source.Continuity = out.Continuity
		}
	} else {
		out.Continuity = ""
	}
	return out, err
}

func (b *Boundary) readOutline(ctx context.Context, scope domain.Scope, h episodeHead) ([]app.EpisodeScene, error) {
	if b.sourceOwner == nil {
		return nil, domain.ErrUnavailable
	}
	text, err := b.sourceOwner.VersionText(ctx, scriptwire.Actor(app.Principal(scope)), scope.ProjectID, h.VersionID)
	if err != nil {
		return nil, businessError(err)
	}
	var spans []script.SourceSpan
	if err = json.Unmarshal(h.Spans, &spans); err != nil {
		return nil, err
	}
	body := []rune(text)
	// ComposeSources attaches its two separator scalars to the previous nonempty source.
	hasNext := false
	for i := len(spans) - 1; i >= 0; i-- {
		if spans[i].End <= spans[i].Start {
			continue
		}
		if hasNext {
			spans[i].End -= 2
		}
		hasNext = true
	}
	var structure script.StructureDocument
	if h.StructureID != nil {
		var raw []byte
		if err = b.db.WithContext(ctx).Raw("SELECT document FROM script.episode_structure WHERE id=? AND project_id=?", h.StructureID, scope.ProjectID).Row().Scan(&raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &structure); err != nil {
			return nil, err
		}
	}
	return episodeOutline(h.VersionID, body, h.Start, h.End, spans, structure.Scenes)
}

func freezeDefinitions(ctx context.Context, db *gorm.DB, scope domain.Scope, refs []app.EpisodeReference) ([]app.EpisodeDefinition, error) {
	definitions := make([]app.EpisodeDefinition, 0, len(refs))
	used := map[uuid.UUID]bool{}
	refs = slices.Clone(refs)
	slices.SortFunc(refs, func(a, b app.EpisodeReference) int { return strings.Compare(a.EntryID.String(), b.EntryID.String()) })
	for _, ref := range refs {
		if ref.EntryID == uuid.Nil || ref.VersionID == uuid.Nil || used[ref.EntryID] {
			return nil, domain.ErrInvalid
		}
		used[ref.EntryID] = true
		var table string
		switch ref.Kind {
		case "character":
			table = "character"
		case "prop":
			table = "prop"
		case "location":
			table = "location"
		default:
			return nil, domain.ErrInvalid
		}
		q := `SELECT v.content FROM bible."` + table + `" e JOIN bible.` + table + `_version v ON v.id=e.confirmed_version_id AND v.entry_id=e.id
 WHERE e.id=? AND v.id=? AND e.project_id=? AND e.org_id=? AND NOT e.is_delete`
		if ref.Kind == "character" {
			q += " AND e.redirect_id IS NULL"
		}
		var raw []byte
		err := db.WithContext(ctx).Raw(q+" FOR SHARE OF e", ref.EntryID, ref.VersionID, scope.ProjectID, scope.OrgID).Row().Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, domain.ErrConflict
		}
		if err != nil {
			return nil, err
		}
		d := app.EpisodeDefinition{EpisodeReference: ref}
		sha, err := episodeImage(ctx, db, scope, ref, true)
		if err != nil {
			return nil, err
		}
		d.ImageSHA256 = sha
		if ref.Kind == "character" {
			var c bible.CharacterContent
			if err = json.Unmarshal(raw, &c); err != nil {
				return nil, err
			}
			description := []string{c.Description, c.Definition.Appearance, c.Definition.Physique, c.Definition.Clothing, c.Definition.Props, c.Definition.ConsistencyPrompt}
			for _, look := range c.Looks {
				if look.Default {
					description = append(description, look.Name, look.Description)
				}
			}
			d.Name = c.Name
			d.Description = joinDescription(description)
		} else {
			var p struct{ Name, Description, Prompt string }
			if err = json.Unmarshal(raw, &p); err != nil {
				return nil, err
			}
			d.Name = p.Name
			d.Description = joinDescription([]string{p.Description, p.Prompt})
		}
		definitions = append(definitions, d)
	}
	return definitions, nil
}
func joinDescription(parts []string) string {
	return strings.Join(slices.DeleteFunc(parts, func(s string) bool { return strings.TrimSpace(s) == "" }), "；")
}

// EpisodeProduction reads a complete ordered scene list or adopts the explicitly selected Bible versions.
func (b *Boundary) EpisodeProduction(ctx context.Context, scope domain.Scope, id uuid.UUID, settings *app.EpisodeSettings) (app.EpisodeProduction, error) {
	h, err := readEpisodeHead(ctx, b.db, scope, id, false)
	if err != nil {
		return app.EpisodeProduction{}, err
	}
	out, err := savedEpisode(ctx, b.db, id, h)
	if err != nil {
		return out, err
	}
	if len(out.Scenes) == 0 || settings != nil {
		outline, err := b.readOutline(ctx, scope, h)
		if err != nil {
			return out, err
		}
		out.Scenes = outline
		if settings != nil {
			err = b.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
				fresh, err := readEpisodeHead(ctx, tx, scope, id, true)
				if err != nil {
					return err
				}
				if !sameStructure(fresh.StructureID, h.StructureID) {
					return domain.ErrConflict
				}
				definitions, err := freezeDefinitions(ctx, tx, scope, settings.References)
				if err != nil {
					return err
				}
				digest := domain.ContentHash(struct {
					Episode     uuid.UUID
					Structure   *uuid.UUID
					Scenes      []app.EpisodeScene
					Definitions []app.EpisodeDefinition
				}{id, h.StructureID, outline, definitions})
				current, err := savedEpisode(ctx, tx, id, h)
				if err != nil {
					return err
				}
				if current.Continuity == digest {
					out = current
					return nil
				}
				if settings.ExpectedRevision != current.Revision {
					return domain.ErrConflict
				}
				defs, err := json.Marshal(definitions)
				if err != nil {
					return err
				}
				scenes, err := json.Marshal(outline)
				if err != nil {
					return err
				}
				var written *gorm.DB
				if current.Revision == 0 {
					written = tx.Exec(`INSERT INTO agent_business.episode_production (episode_id,revision,structure_id,continuity,definitions,scenes) VALUES(?,1,?,?,?::jsonb,?::jsonb) ON CONFLICT DO NOTHING`, id, h.StructureID, digest, string(defs), string(scenes))
				} else {
					written = tx.Exec(`UPDATE agent_business.episode_production SET revision=revision+1,structure_id=?,continuity=?,definitions=?::jsonb,scenes=?::jsonb WHERE episode_id=? AND revision=?`, h.StructureID, digest, string(defs), string(scenes), id, current.Revision)
				}
				if written.Error != nil {
					return written.Error
				}
				if written.RowsAffected != 1 {
					return domain.ErrConflict
				}
				out, err = savedEpisode(ctx, tx, id, h)
				return err
			})
			if err != nil {
				return out, err
			}
		}
	}
	if out.Continuity != "" {
		if e := checkEpisodeDefinitions(ctx, b.db, scope, out.Definitions, false); e != nil {
			if errors.Is(e, domain.ErrConflict) || errors.Is(e, domain.ErrNotFound) {
				out.Continuity = ""
				out.NeedsReview = true
				out.Definitions = nil
				return out, nil
			}
			return out, e
		}
		err = b.loadEpisodeDeliveries(ctx, scope, &out)
	}
	return out, err
}

func sameStructure(a, b *uuid.UUID) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}

func episodeDefinitions(ctx context.Context, db *gorm.DB, scope domain.Scope, pin scriptExcerptPin, lock bool) ([]app.EpisodeDefinition, error) {
	if pin.EpisodeID == nil {
		if pin.Continuity != "" {
			return nil, domain.ErrInvalid
		}
		return nil, nil
	}
	h, err := readEpisodeHead(ctx, db, scope, *pin.EpisodeID, lock)
	if err != nil {
		return nil, err
	}
	if scope.CanvasID == nil || h.CanvasID != *scope.CanvasID {
		return nil, domain.ErrNotFound
	}
	if lock {
		var pinned string
		if err = db.WithContext(ctx).Raw("SELECT continuity FROM agent_business.episode_production WHERE episode_id=? FOR SHARE", *pin.EpisodeID).Row().Scan(&pinned); err != nil {
			return nil, err
		}
		if pinned != pin.Continuity {
			return nil, domain.ErrConflict
		}
	}
	plan, err := savedEpisode(ctx, db, *pin.EpisodeID, h)
	if err != nil {
		return nil, err
	}
	if pin.Continuity == "" || plan.Continuity != pin.Continuity {
		return nil, domain.ErrConflict
	}
	for _, scene := range plan.Scenes {
		src := scene.Source
		if src.VersionSpan == pin.VersionSpan && src.Start == pin.Start && src.End == pin.End && src.SourceID == pin.SourceID && src.LineageID == pin.LineageID && src.VersionID == pin.VersionID {
			return plan.Definitions, checkEpisodeDefinitions(ctx, db, scope, plan.Definitions, lock)
		}
	}
	return nil, domain.ErrConflict
}

func continuityText(defs []app.EpisodeDefinition) string {
	var lines []string
	for _, def := range defs {
		kind := "角色"
		switch def.Kind {
		case "prop":
			kind = "道具"
		case "location":
			kind = "场景"
		}
		lines = append(lines, strings.TrimSpace(kind+" · "+def.Name+" "+def.Description))
	}
	return strings.Join(lines, "\n")
}

func episodeImage(ctx context.Context, db *gorm.DB, scope domain.Scope, ref app.EpisodeReference, lock bool) (string, error) {
	if (ref.ImageID == nil) != (ref.ImageRevision == 0) {
		return "", domain.ErrInvalid
	}
	if ref.ImageID != nil {
		path := pgmedia.NewDeliveryAssets(db)
		read := path.ReadDeliveryAssets
		if lock {
			read = path.LockDeliveryAssets
		}
		facts, err := read(ctx, scope.ProjectID, []uuid.UUID{*ref.ImageID})
		if err != nil {
			return "", err
		}
		current, err := pgmedia.NewScopedStore(db, mediawire.NewMediaWorkerScopeAccess).FindAsset(ctx, mediawire.Actor(app.Principal(scope)), scope.ProjectID, *ref.ImageID)
		if err != nil {
			return "", businessError(err)
		}
		fact := facts[*ref.ImageID]
		if current.Kind != mediadomain.KindImage || !current.CanReference() || !fact.Ready || fact.Revision != ref.ImageRevision || current.Revision != ref.ImageRevision || current.SHA256 == nil || fact.Content.SHA256 != *current.SHA256 {
			return "", domain.ErrConflict
		}
		return fact.Content.SHA256, nil
	}
	return "", nil
}

// A newer confirmed version keeps the previously adopted version usable, whereas
// a withdrawn identity or replaced reference image must be reviewed again.
func checkEpisodeDefinitions(ctx context.Context, db *gorm.DB, scope domain.Scope, defs []app.EpisodeDefinition, lock bool) error {
	for _, def := range defs {
		var table string
		switch def.Kind {
		case "character":
			table = "character"
		case "prop":
			table = "prop"
		case "location":
			table = "location"
		default:
			return domain.ErrInvalid
		}
		q := `SELECT e.id FROM bible."` + table + `" e WHERE e.id=? AND e.project_id=? AND e.org_id=? AND NOT e.is_delete`
		if table == "character" {
			q += " AND e.redirect_id IS NULL"
		}
		if lock {
			q += " FOR SHARE"
		}
		var id uuid.UUID
		err := db.WithContext(ctx).Raw(q, def.EntryID, scope.ProjectID, scope.OrgID).Row().Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			return domain.ErrConflict
		}
		if err != nil {
			return err
		}
		sum, err := episodeImage(ctx, db, scope, def.EpisodeReference, lock)
		if err != nil {
			return err
		}
		if sum != def.ImageSHA256 {
			return domain.ErrConflict
		}
	}
	return nil
}

const episodePlanTool = "script_episode_storyboard_read"

type episodePlanInput struct {
	EpisodeID  uuid.UUID `json:"episode_id"`
	Continuity string    `json:"continuity"`
}

// readEpisodePlan serves the host an author-scoped, ordered list of scene pins and existing deliveries.
func (b *Boundary) readEpisodePlan(ctx context.Context, in domain.CallInput) (domain.CallReceipt, error) {
	if in.MaxMicros != 0 || in.Call.InputHash != domain.Hash(in.Input) {
		return domain.CallReceipt{}, domain.ErrInvalid
	}
	var pin episodePlanInput
	if err := decode(in.Input, &pin); err != nil {
		return domain.CallReceipt{}, err
	}
	grant, err := b.Store.ValidateGrant(ctx, in.Grant)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	plan, err := b.EpisodeProduction(ctx, grant.Scope, pin.EpisodeID, nil)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	if grant.Scope.CanvasID == nil || plan.CanvasID != *grant.Scope.CanvasID || pin.Continuity == "" || plan.Continuity != pin.Continuity {
		return domain.CallReceipt{}, domain.ErrConflict
	}
	payload, err := json.Marshal(plan)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	return b.Store.ExecuteAtomicTool(ctx, episodePlanTool, in, func(_ *gorm.DB, _ domain.Scope, _ uuid.UUID) (domain.CallResult, error) {
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: payload}, nil
	})
}
