package agent

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	agentpg "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	mediawire "github.com/StephenQiu30/glowloom-server/backend/internal/app/media"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	biblepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/adapter/postgres"
	bible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	canvaspg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/adapter/postgres"
	scriptpg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	pgmedia "github.com/StephenQiu30/glowloom-server/backend/internal/media/adapter/postgres"
	mediadomain "github.com/StephenQiu30/glowloom-server/backend/internal/media/domain"
)

func (b *Boundary) readEpisodeHead(ctx context.Context, db *gorm.DB, scope domain.Scope, id uuid.UUID, lock bool) (scriptpg.EpisodeProductionHead, error) {
	binding := workspacepg.MainCanvasProjection(db, scope.OrgID, scope.ProjectID, lock)
	// Only the workspace binding and the formal script live in the business
	// database in standalone mode. A local document may be stale or absent.
	document := binding
	if b.canvasBindings == nil {
		document = canvaspg.LiveMainCanvasProjection(db, binding, lock)
	}
	head, err := scriptpg.ReadEpisodeProductionHead(ctx, db, document, scope.ProjectID, scope.OrgID, id, lock)
	if errors.Is(err, sql.ErrNoRows) {
		return head, domain.ErrNotFound
	}
	if err != nil || b.canvasBindings == nil {
		return head, err
	}
	location, err := b.canvasBindings.ReadDocumentBinding(ctx, head.CanvasID)
	if err != nil {
		return scriptpg.EpisodeProductionHead{}, businessError(err)
	}
	if location.CanvasID != head.CanvasID {
		return scriptpg.EpisodeProductionHead{}, domain.ErrNotFound
	}
	if _, err := authorizedCanvasScope(scope, location); err != nil {
		return scriptpg.EpisodeProductionHead{}, err
	}
	return head, nil
}

func savedEpisode(ctx context.Context, db *gorm.DB, id uuid.UUID, h scriptpg.EpisodeProductionHead, lock bool) (app.EpisodeProduction, error) {
	out := app.EpisodeProduction{EpisodeID: id, CanvasID: h.CanvasID, Title: h.Title, Definitions: []app.EpisodeDefinition{}}
	record, err := agentpg.ReadEpisodePlan(ctx, db, id, lock)
	if err != nil || record.Revision == 0 {
		return out, err
	}
	out.Revision = record.Revision
	if err := json.Unmarshal(record.Definitions, &out.Definitions); err != nil {
		return out, err
	}
	if !sameStructure(record.StructureID, h.StructureID) {
		out.NeedsReview = true
		return out, nil
	}
	out.Continuity = record.Continuity
	if err := json.Unmarshal(record.Scenes, &out.Scenes); err != nil {
		return out, err
	}
	for i := range out.Scenes {
		out.Scenes[i].Source.EpisodeID = &id
		out.Scenes[i].Source.Continuity = out.Continuity
	}
	return out, nil
}

func sameEpisodeHead(a, b scriptpg.EpisodeProductionHead) bool {
	return a.VersionID == b.VersionID && a.CanvasID == b.CanvasID && a.Title == b.Title &&
		a.Start == b.Start && a.End == b.End && sameStructure(a.StructureID, b.StructureID) && bytes.Equal(a.Spans, b.Spans)
}

func (b *Boundary) readOutline(ctx context.Context, scope domain.Scope, h scriptpg.EpisodeProductionHead) ([]app.EpisodeScene, error) {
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
		structure, err = scriptpg.ReadEpisodeStructureDocument(ctx, b.db, scope.ProjectID, *h.StructureID)
		if err != nil {
			return nil, err
		}
	}
	return episodeOutline(h.VersionID, body, h.Start, h.End, spans, structure.Scenes)
}

func freezeDefinitions(ctx context.Context, db *gorm.DB, scope domain.Scope, refs []app.EpisodeReference, current app.EpisodeProduction) ([]app.EpisodeDefinition, error) {
	pinned := make(map[uuid.UUID]app.EpisodeDefinition, len(current.Definitions))
	if current.Continuity != "" && !current.NeedsReview {
		for _, def := range current.Definitions {
			pinned[def.EntryID] = def
		}
	}
	definitions := make([]app.EpisodeDefinition, 0, len(refs))
	used := map[uuid.UUID]bool{}
	refs = slices.Clone(refs)
	slices.SortFunc(refs, func(a, b app.EpisodeReference) int { return strings.Compare(a.EntryID.String(), b.EntryID.String()) })
	for _, ref := range refs {
		if ref.EntryID == uuid.Nil || ref.VersionID == uuid.Nil || used[ref.EntryID] {
			return nil, domain.ErrInvalid
		}
		used[ref.EntryID] = true
		// Reuse only this episode's exact server-side snapshot. A change to
		// either the version or the image is a fresh adoption.
		if prior, ok := pinned[ref.EntryID]; ok && prior.Kind == ref.Kind && prior.VersionID == ref.VersionID &&
			prior.ImageRevision == ref.ImageRevision && sameStructure(prior.ImageID, ref.ImageID) {
			if err := checkEpisodeDefinitions(ctx, db, scope, []app.EpisodeDefinition{prior}, true); err != nil {
				return nil, err
			}
			definitions = append(definitions, prior)
			continue
		}
		raw, err := biblepg.ReadEpisodeReference(ctx, db, bible.Kind(ref.Kind), scope.OrgID, scope.ProjectID, ref.EntryID, ref.VersionID)
		if errors.Is(err, bible.ErrInvalidContent) {
			return nil, domain.ErrInvalid
		}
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
	h, err := b.readEpisodeHead(ctx, b.db, scope, id, false)
	if err != nil {
		return app.EpisodeProduction{}, err
	}
	out, err := savedEpisode(ctx, b.db, id, h, false)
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
				fresh, err := b.readEpisodeHead(ctx, tx, scope, id, true)
				if err != nil {
					return err
				}
				if !sameEpisodeHead(fresh, h) {
					return domain.ErrConflict
				}
				current, err := savedEpisode(ctx, tx, id, h, false)
				if err != nil {
					return err
				}
				definitions, err := freezeDefinitions(ctx, tx, scope, settings.References, current)
				if err != nil {
					return err
				}
				digest := domain.ContentHash(struct {
					Episode     uuid.UUID
					Structure   *uuid.UUID
					Scenes      []app.EpisodeScene
					Definitions []app.EpisodeDefinition
				}{id, h.StructureID, outline, definitions})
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
				if err := agentpg.SaveEpisodePlan(ctx, tx, id, agentpg.EpisodePlanRecord{
					Revision: current.Revision, StructureID: h.StructureID, Continuity: digest, Definitions: defs, Scenes: scenes,
				}); err != nil {
					return err
				}
				out, err = savedEpisode(ctx, tx, id, h, false)
				return err
			})
			if err != nil {
				return out, err
			}
		}
	}
	if len(out.Definitions) != 0 {
		if e := checkEpisodeDefinitions(ctx, b.db, scope, out.Definitions, false); e != nil {
			if errors.Is(e, domain.ErrConflict) || errors.Is(e, domain.ErrNotFound) {
				out.Continuity = ""
				out.NeedsReview = true
				out.Definitions = nil
				return out, nil
			}
			return out, e
		}
	}
	if out.Continuity != "" {
		err = b.loadEpisodeDeliveries(ctx, scope, &out)
	}
	return out, err
}

func sameStructure(a, b *uuid.UUID) bool {
	return a == nil && b == nil || a != nil && b != nil && *a == *b
}

func (b *Boundary) episodeDefinitions(ctx context.Context, db *gorm.DB, scope domain.Scope, pin scriptExcerptPin, lock bool) ([]app.EpisodeDefinition, error) {
	if pin.EpisodeID == nil {
		if pin.Continuity != "" {
			return nil, domain.ErrInvalid
		}
		return nil, nil
	}
	h, err := b.readEpisodeHead(ctx, db, scope, *pin.EpisodeID, lock)
	if err != nil {
		return nil, err
	}
	if scope.CanvasID == nil || h.CanvasID != *scope.CanvasID {
		return nil, domain.ErrNotFound
	}
	plan, err := savedEpisode(ctx, db, *pin.EpisodeID, h, lock)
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
		err := biblepg.CheckEpisodeReference(ctx, db, bible.Kind(def.Kind), scope.OrgID, scope.ProjectID, def.EntryID, lock)
		if errors.Is(err, bible.ErrInvalidContent) {
			return domain.ErrInvalid
		}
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
