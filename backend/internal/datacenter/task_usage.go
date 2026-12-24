package datacenter

import (
	"context"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

const taskUsagePageSize = 25
const taskUsageMaxPage = 2000

// TaskUsageBucket counts tasks of one kind on a reporting day.
type TaskUsageBucket struct {
	Day   string `json:"day"`
	Kind  string `json:"kind"`
	Count int    `json:"count"`
} // @name TaskUsageBucket

// TaskUsageRow describes one task and its originating workspace context.
type TaskUsageRow struct {
	Key         string    `json:"key"`
	At          time.Time `json:"at"`
	Kind        string    `json:"kind"`
	ActorName   string    `json:"actor_name,omitempty"`
	ActorID     string    `json:"actor_id,omitempty"`
	ProjectName string    `json:"project_name,omitempty"`
	ProjectID   string    `json:"project_id,omitempty"`
	CanvasName  string    `json:"canvas_name,omitempty"`
	CanvasID    string    `json:"canvas_id,omitempty"`
	Status      string    `json:"status"`
} // @name TaskUsageRow

// TaskUsageReport combines daily counts with a page of tasks from the same publication.
type TaskUsageReport struct {
	From       string            `json:"from"`
	To         string            `json:"to"`
	Zone       string            `json:"zone"`
	Generation int64             `json:"generation"`
	Buckets    []TaskUsageBucket `json:"buckets"`
	Rows       []TaskUsageRow    `json:"rows"`
	Total      int               `json:"total"`
	PageSize   int               `json:"page_size"`
} // @name TaskUsageReport

// TaskUsage reads a single publication with freshly checked platform or team authority.
func (s Store) TaskUsage(ctx context.Context, actor identity.Principal, teamID *uuid.UUID, q url.Values) (out TaskUsageReport, err error) {
	kind := q.Get("kind")
	search := strings.TrimSpace(q.Get("search"))
	page, pageErr := strconv.Atoi(def(q.Get("page"), "0"))
	gen, genErr := strconv.ParseInt(def(q.Get("generation"), "0"), 10, 64)
	if pageErr != nil || genErr != nil || page < 0 || page > taskUsageMaxPage || gen < 0 ||
		!one(kind, "", "image", "video", "text") || utf8.RuneCountInString(search) > 100 {
		return out, errFilter
	}
	err = s.transaction(ctx, func(tx *gorm.DB) error {
		f, _, err := parse(q, s.Clock())
		if err != nil {
			return err
		}
		var authority Authority
		if teamID == nil {
			authority, err = s.access(tx, actor, f)
			if err != nil {
				return err
			}
			if !authority.Details {
				return identity.ErrForbidden
			}
		} else {
			// Team requests are always bound to the authorized team, regardless of query parameters.
			if f.Organization != "" || f.Scope != "" || f.Project != "" || f.SpaceType != "" {
				return errFilter
			}
			authority.Scope, err = s.teamUsageScope(tx, actor, *teamID)
			if err != nil {
				return err
			}
		}

		pub, err := s.publication(tx, gen)
		if err != nil {
			return err
		}
		var marker int
		res := tx.Table("data_center.fact").
			Select("1").
			Where("kind = ? AND key = ? AND since <= ? AND (until IS NULL OR until > ?)",
				"task_usage_coverage", "v1", pub.ID, pub.ID).
			Limit(1).
			Scan(&marker)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return errPending
		}
		f, window, err := parse(q, pub.AsOf)
		if err != nil {
			return err
		}
		out = TaskUsageReport{
			From: f.From, To: f.To, Zone: f.Zone, Generation: pub.ID, PageSize: taskUsagePageSize,
			Buckets: []TaskUsageBucket{}, Rows: []TaskUsageRow{},
		}
		base := func() *gorm.DB {
			query := tx.Table("data_center.fact").
				Where("usage_kind IS NOT NULL AND since<=? AND (until IS NULL OR until>?) AND at>=? AND at<?",
					pub.ID, pub.ID, window.start, window.end)
			return taskUsageFilters(query, authority, f, kind, search)
		}
		if err := base().Select("timezone(?,at)::date::text AS day, usage_kind AS kind, count(*) AS count", f.Zone).
			Group("1,2").Order("1,2").Scan(&out.Buckets).Error; err != nil {
			return err
		}
		for _, b := range out.Buckets {
			out.Total += b.Count
		}
		if out.Total > (taskUsageMaxPage+1)*taskUsagePageSize {
			return errCapacity
		}
		return base().Select("kind||':'||key AS key, at, usage_kind AS kind, actor_name, actor_id, project_name, project_id, canvas_name, canvas_id, status").
			Order("at DESC,kind DESC,key DESC").Offset(page * taskUsagePageSize).Limit(taskUsagePageSize).
			Scan(&out.Rows).Error
	})
	return out, err
}

func (s Store) teamUsageScope(tx *gorm.DB, actor identity.Principal, team uuid.UUID) (string, error) {
	if err := pgidentity.NewStore(tx).CheckSession(tx.Statement.Context, actor, s.Clock); err != nil {
		return "", err
	}
	var scope string
	row := tx.Table("workspace.team AS t").
		Select("sc.id::text").
		Joins("JOIN workspace.team_member AS m ON m.team_id = t.id").
		Joins("JOIN workspace.creation_scope AS sc ON sc.team_id = t.id AND sc.kind = 'team'").
		Where("t.id = ? AND t.status IN ('active','archived') AND NOT t.governance_blocked AND m.user_id = ? AND m.status = 'active' AND m.role IN ('team_owner','team_admin')", team, actor.ID).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&scope)
	if row.Error != nil {
		return "", row.Error
	}
	if row.RowsAffected != 1 || scope == "" {
		return "", identity.ErrForbidden
	}
	return scope, nil
}

func taskUsageFilters(query *gorm.DB, a Authority, f Criteria, kind, search string) *gorm.DB {
	for _, param := range []struct{ column, value string }{
		{"organization_id", a.Organization},
		{"scope_id", a.Scope},
		{"project_id", a.Project},
		{"space_type", f.SpaceType},
		{"model_id", f.Model},
		{"origin", f.Origin},
		{"modality", f.Modality},
		{"usage_kind", kind},
	} {
		if param.value != "" {
			query = query.Where(param.column+" = ?", param.value)
		}
	}
	if search != "" {
		query = query.Where(`EXISTS (SELECT 1 FROM unnest(ARRAY[
 actor_name, actor_id::text, project_name, project_id::text, canvas_name, canvas_id::text
 ]) AS label WHERE strpos(lower(label), lower(?))>0)`, search)
	}
	return query
}
