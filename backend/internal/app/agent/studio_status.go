package agent

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	pgscript "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/adapter/postgres"
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	pggateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
)

func studioStatusTool() toolBinding {
	return tool("studio_status", "读取本人在当前项目（画布内仅当前画布）的最近制作原单及全剧核对覆盖。查询进度、继续工作前先读。仅最近12笔，不代表全部任务。按 operation_id 用 operation_task 复核详情，禁止据此重新下单。", "read", `{"type":"object","properties":{},"additionalProperties":false}`, readStudioStatus)
}

func readStudioStatus(ctx context.Context, tx *gorm.DB, s domain.Scope, _ uuid.UUID, raw json.RawMessage) (any, error) {
	if err := decode(raw, &struct{}{}); err != nil {
		return nil, err
	}
	const limit = 12
	ids, err := pggateway.RecentStudioIDs(ctx, tx, s.ScopeID, s.ProjectID, s.ActorID, s.CanvasID, limit+1)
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
	store := pgscript.NewSourceStore(tx, func(inner *gorm.DB) script.ProjectAccess {
		return scriptwire.ProjectAccess(scopewire.ProvideWorkerProjectContentAccess(inner))
	})
	page, err := store.Occurrences(ctx, scriptwire.Actor(actor), s.ProjectID, script.OccurrenceQuery{Limit: 1, Queue: true})
	if errors.Is(err, script.ErrNotFound) {
		out["script_available"] = false
		return out, nil
	}
	if err != nil {
		return nil, businessError(err)
	}
	c := page.Coverage
	out["script_available"] = true
	out["script"] = map[string]any{"version_id": page.VersionID, "revision": page.Revision, "episodes": c.Episodes, "missing_structures": len(c.Missing), "scenes": c.Scenes, "verified": c.Verified, "failed": c.Failed, "pending": max(0, c.Scenes-c.Verified-c.Failed), "unassigned": c.Unassigned, "complete": c.Complete}
	return out, nil
}
