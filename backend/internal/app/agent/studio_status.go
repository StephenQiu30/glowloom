package agent

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
	pgscript "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
)

func (b *Boundary) studioStatusTool() toolBinding {
	return tool("studio_status", "读取本人在当前项目（画布内仅当前画布）的最近制作原单及全剧核对覆盖。查询进度、继续工作前先读。每页12笔，按 next_operation_id 传 after_operation_id 继续。分集核对按 next_episode_offset 和 revision 同时续读，换版从头查。按 operation_id 用 operation_task 复核详情，禁止据此重新下单。", "read", `{"type":"object","properties":{"after_operation_id":{"type":"string","format":"uuid"},"read_episode":{"type":"integer","minimum":1},"episode_offset":{"type":"integer","minimum":0},"revision":{"type":"string","pattern":"^[0-9a-f]{64}$"}},"additionalProperties":false}`, b.readStudioStatus)
}

func (b *Boundary) readStudioStatus(ctx context.Context, tx *gorm.DB, s domain.Scope, _ uuid.UUID, raw json.RawMessage) (any, error) {
	var in struct {
		ReadEpisode int        `json:"read_episode"`
		After       *uuid.UUID `json:"after_operation_id"`
		Offset      int        `json:"episode_offset"`
		Revision    string     `json:"revision"`
	}
	if decode(raw, &in) != nil || in.ReadEpisode < 0 || (in.ReadEpisode > 0 && in.Revision == "") || in.Offset < 0 || (in.Offset > 0 && in.Revision == "") {
		return nil, domain.ErrInvalid
	}
	const limit = 12
	ids, err := pggateway.RecentStudioIDs(ctx, tx, s.ScopeID, s.ProjectID, s.ActorID, s.CanvasID, in.After, limit+1)
	if err != nil {
		return nil, err
	}
	tasks := make([]map[string]any, 0, min(len(ids), limit))
	actor := app.Principal(s)
	for _, id := range ids[:min(len(ids), limit)] {
		t, err := gatewayTask(ctx, tx, actor, s.ProjectID, id)
		if err != nil {
			return nil, businessError(err)
		}
		if t.ProjectID != s.ProjectID || (s.CanvasID != nil && (t.Source == nil || t.Source.CanvasID != *s.CanvasID)) {
			return nil, domain.ErrGrant
		}
		tasks = append(tasks, map[string]any{"operation_id": id, "status": t.Status, "capability": t.Capability, "cancel_requested": t.CancelRequested})
	}
	out := map[string]any{"operations": tasks, "has_more": len(ids) > limit, "canvas_id": s.CanvasID}
	if len(ids) > limit {
		out["next_operation_id"] = ids[limit-1]
	}
	store := pgscript.NewSourceStore(tx, func(inner *gorm.DB) script.ProjectAccess {
		return scriptwire.ProjectAccess(scopewire.ProvideWorkerProjectContentAccess(inner))
	})
	page, err := store.Occurrences(ctx, scriptwire.Actor(actor), s.ProjectID, script.OccurrenceQuery{Limit: 1, Queue: true})
	if errors.Is(err, script.ErrNotFound) {
		if in.Revision != "" {
			return nil, domain.ErrInvalid
		}
		out["script_available"] = false
		return out, nil
	}
	if err != nil {
		return nil, businessError(err)
	}
	if (in.Revision != "" && in.Revision != page.Revision) || in.Offset > len(page.EpisodeProgress) {
		return nil, domain.ErrInvalid
	}
	if in.ReadEpisode > 0 {
		if b.sourceObjects == nil {
			return nil, domain.ErrUnavailable
		}
		for _, ep := range page.EpisodeProgress {
			if ep.Number != in.ReadEpisode {
				continue
			}
			h, err := b.readEpisodeHead(ctx, tx, s, ep.ID, false)
			if err != nil {
				return nil, err
			}
			if h.VersionID != page.VersionID || h.Start < 0 || h.End <= h.Start || h.End-h.Start > 24000 {
				return nil, domain.ErrInvalid
			}
			text, err := script.NewSourceService(store, b.sourceObjects, time.Now).VersionText(ctx, scriptwire.Actor(actor), s.ProjectID, h.VersionID)
			if err != nil {
				return nil, businessError(err)
			}
			chars := []rune(text)
			if h.End > len(chars) {
				return nil, domain.ErrConflict
			}
			return map[string]any{"version_id": h.VersionID, "episode_no": ep.Number, "episode_id": ep.ID, "revision": page.Revision, "body": string(chars[h.Start:h.End])}, nil
		}
		return nil, domain.ErrNotFound
	}
	end := in.Offset + min(12, len(page.EpisodeProgress)-in.Offset)
	if end < len(page.EpisodeProgress) {
		out["next_episode_offset"] = end
	}
	out["episode_progress"] = page.EpisodeProgress[in.Offset:end]
	pending, err := evidencepg.PendingScriptIndex(tx.WithContext(ctx), s.ProjectID)
	if err != nil {
		return nil, err
	}
	rows, err := pgscript.AnalysisForVersion(tx.WithContext(ctx), s.ProjectID, page.VersionID)
	if err != nil {
		return nil, err
	}
	byEpisode := map[uuid.UUID]pgscript.AnalysisProgress{}
	for _, row := range rows {
		byEpisode[row.Episode] = row
	}
	candidates := []pgscript.AnalysisProgress{}
	for _, ep := range page.EpisodeProgress[in.Offset:end] {
		if row, ok := byEpisode[ep.ID]; ok {
			candidates = append(candidates, row)
		}
	}
	out["analysis_candidates"] = candidates
	c := page.Coverage
	out["script_available"] = true
	out["script"] = map[string]any{
		"analyzed_episodes":    len(rows),
		"source_index_pending": pending == page.VersionID,
		"lines":                c.Lines, "reviewed": c.Reviewed, "unbound_speakers": c.UnboundSpeakers, "unchecked_actions": c.UncheckedActions,
		"version_id": page.VersionID, "revision": page.Revision, "episodes": c.Episodes,
		"missing_structures": len(c.Missing), "scenes": c.Scenes,
		"verified": c.Verified, "failed": c.Failed, "pending": max(0, c.Scenes-c.Verified-c.Failed), "unassigned": c.Unassigned, "complete": c.Complete}
	return out, nil
}
