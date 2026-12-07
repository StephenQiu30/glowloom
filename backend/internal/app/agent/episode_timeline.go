package agent

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

func sameScene(a, b app.EpisodeSource) bool {
	return a.VersionID == b.VersionID && a.LineageID == b.LineageID && a.SourceID == b.SourceID && a.VersionSpan == b.VersionSpan && a.Start == b.Start && a.End == b.End && sameStructure(a.EpisodeID, b.EpisodeID) && a.Continuity == b.Continuity
}

func (b *Boundary) loadEpisodeDeliveries(ctx context.Context, scope domain.Scope, p *app.EpisodeProduction) error {
	var rows []struct {
		SessionID, RunID uuid.UUID
		Result           []byte
	}
	q := b.db.WithContext(ctx).Raw(`SELECT a.session_id,r.root_run_id AS run_id,r.result
 FROM agent_business.call_receipt r JOIN agent_business.run_authorization a USING(root_run_id)
 WHERE r.name='canvas_append_drafts' AND r.status='completed' AND r.result->>'status'='written'
 AND r.result->>'canvas_id'=? AND r.result->'source'->>'episode_id'=? AND r.result->'source'->>'continuity'=?
 AND r.result->'nodes' @> '[{"kind":"shot"}]'::jsonb
 AND a.scope @> ?::jsonb ORDER BY r.created_at,r.receipt_id`, p.CanvasID.String(), p.EpisodeID.String(), p.Continuity, episodeScope(scope, p.CanvasID)).Scan(&rows)
	if q.Error != nil {
		return q.Error
	}
	for i, scene := range p.Scenes {
		session, d := basicDelivery(scope.ActorID, p.CanvasID, scene)
		accepted, e := canvasStore(b.db).HasAcceptedYjsCommand(ctx, scope.ActorID, p.CanvasID, session, d.CommandID)
		if e != nil {
			return e
		}
		if accepted {
			p.Scenes[i].Deliveries = append(p.Scenes[i].Deliveries, app.EpisodeDelivery{CommandID: d.CommandID, FirstNodeID: d.Nodes[0].NodeID, ShotTitles: []string{d.Nodes[0].Title, d.Nodes[1].Title, d.Nodes[2].Title}})
		}
	}
	for _, row := range rows {
		var d draftDelivery
		if err := json.Unmarshal(row.Result, &d); err != nil {
			return err
		}
		if d.Source == nil || len(d.Nodes) != 3 {
			continue
		}
		titles := make([]string, len(d.Nodes))
		for k, node := range d.Nodes {
			titles[k] = node.Title
		}
		for i := range p.Scenes {
			if sameScene(*d.Source, p.Scenes[i].Source) {
				p.Scenes[i].Deliveries = append(p.Scenes[i].Deliveries, app.EpisodeDelivery{ShotTitles: titles, FirstNodeID: d.Nodes[0].NodeID, CommandID: d.CommandID, SessionID: row.SessionID, RunID: row.RunID})
				break
			}
		}
	}
	return nil
}
func episodeScope(scope domain.Scope, canvas uuid.UUID) string {
	scope.CanvasID = &canvas
	raw, _ := json.Marshal(scope)
	return string(raw)
}

// EpisodeTimeline accepts one original shot delivery for every scene in formal order.
func (b *Boundary) EpisodeTimeline(ctx context.Context, scope domain.Scope, id uuid.UUID, choice app.EpisodeAssembly) (app.SceneTimeline, error) {
	p, err := b.EpisodeProduction(ctx, scope, id, nil)
	if err != nil {
		return app.SceneTimeline{}, err
	}
	if choice.Continuity == "" || choice.Continuity != p.Continuity || len(choice.Commands) != len(p.Scenes) {
		return app.SceneTimeline{}, domain.ErrConflict
	}
	scope.CanvasID = &p.CanvasID
	groups := make([]draftDelivery, len(p.Scenes))
	for i, scene := range p.Scenes {
		ix := slices.IndexFunc(scene.Deliveries, func(d app.EpisodeDelivery) bool { return d.CommandID == choice.Commands[i] })
		if ix < 0 {
			return app.SceneTimeline{}, domain.ErrConflict
		}
		delivery, err := b.reviewedDelivery(ctx, scope, scene, scene.Deliveries[ix])
		if err != nil {
			return app.SceneTimeline{}, err
		}
		if delivery.CommandID != choice.Commands[i] || delivery.Source == nil || !sameScene(*delivery.Source, scene.Source) {
			return app.SceneTimeline{}, domain.ErrConflict
		}
		groups[i] = delivery
	}
	identity := uuid.NewSHA1(id, []byte("episode-timeline:"+domain.ContentHash(struct {
		Continuity string
		Commands   []uuid.UUID
	}{choice.Continuity, choice.Commands})))
	return b.assembleTimeline(ctx, scope, identity, choice.Digest, func(db *gorm.DB, nodes map[uuid.UUID]graph.Node, lock bool) (app.SceneTimeline, error) {
		h, err := readEpisodeHead(ctx, db, scope, id, lock)
		if err != nil {
			return app.SceneTimeline{}, err
		}
		q := "SELECT continuity FROM agent_business.episode_production WHERE episode_id=? AND structure_id IS NOT DISTINCT FROM ?::uuid"
		if lock {
			q += " FOR SHARE"
		}
		var digest string
		row := db.WithContext(ctx).Raw(q, id, h.StructureID).Scan(&digest)
		if row.Error != nil {
			return app.SceneTimeline{}, row.Error
		}
		if h.CanvasID != p.CanvasID || digest != choice.Continuity {
			return app.SceneTimeline{}, domain.ErrConflict
		}
		if err := checkEpisodeDefinitions(ctx, db, scope, p.Definitions, lock); err != nil {
			return app.SceneTimeline{}, err
		}
		var shots []app.SceneTimelineShot
		store := canvasStore(db)
		for _, group := range groups {
			current, e := sceneShotBindings(ctx, store, scope, group, nodes)
			if e != nil {
				return app.SceneTimeline{}, e
			}
			shots = append(shots, current...)
		}
		out, e := sceneInputs(ctx, db, scope, draftDelivery{CommandID: identity, CanvasID: p.CanvasID}, shots, lock)
		out.EpisodeTitle = p.Title
		if len(shots) > 1000 {
			out.Digest = ""
		}
		return out, e
	})
}

// Each original shot must still point at its adopted bytes. Trims and ordering remain editable.
func episodeCutComplete(id uuid.UUID, node graph.Node, shots []app.SceneTimelineShot) bool {
	if node.Config.Timeline == nil {
		return false
	}
	required := make(map[uuid.UUID]app.SceneTimelineShot, len(shots))
	for _, shot := range shots {
		required[uuid.NewSHA1(id, shot.NodeID[:])] = shot
	}
	visible := make(map[uuid.UUID]bool)
	for _, track := range node.Config.Timeline.Tracks {
		visible[track.ID] = track.Visible
	}
	for _, clip := range node.Config.Timeline.Clips {
		shot, ok := required[clip.ID]
		if !ok {
			continue
		}
		if !visible[clip.TrackID] || shot.AssetID == nil || clip.AssetID == nil || *shot.AssetID != *clip.AssetID || shot.SHA256 != clip.AssetSHA256 {
			return false
		}
		delete(required, clip.ID)
	}
	return len(required) == 0
}
