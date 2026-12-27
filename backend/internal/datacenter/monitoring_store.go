package datacenter

import (
	"strings"
	"time"

	"gorm.io/gorm"
)

const localClock = "(at AT TIME ZONE 'Asia/Shanghai')"

// Each branch contributes exactly one row per source key. Separate UNION ALL projections
// let PostgreSQL push time/actor predicates into the source without joining on time.
func activityFacts(tx *gorm.DB, f activityQuery, env string) *gorm.DB {
	q := f.values
	d := q.Get("domain")
	traffic := one(d, "", "all", "traffic", "http") && !one(f.group, "model", "scope", "project") && !q.Has("model") && !q.Has("scope") && !q.Has("project")
	usage := !one(d, "traffic", "http") && !one(f.group, "endpoint", "screen", "device") && !q.Has("endpoint") && !q.Has("screen") && !q.Has("device")
	var sources []any
	add := func(g *gorm.DB, fields string) {
		sources = append(sources, g.Select(fields))
	}
	const noUsage = `0::bigint AS attempts,0::bigint AS sent,NULL::numeric AS input_tokens,NULL::numeric AS output_tokens,NULL::numeric AS cached_tokens,NULL::numeric AS images,NULL::numeric AS video_ms,NULL::integer AS ttft`
	if traffic {
		add(tx.Model(&activity{}).Where("environment=?", env), `id,actor_id,at,kind,screen,device,endpoint,status,elapsed_ms,request_id,NULL::uuid AS scope_id,NULL::uuid AS project_id,'' AS model,'' AS state,0::bigint AS spent,`+noUsage)
	}
	if traffic && usage && !q.Has("request") {
		add(tx.Table(`identity."user"`).Where("NOT is_delete"), `id,id AS actor_id,create_time AS at,'registration' AS kind,'' AS screen,'' AS device,'' AS endpoint,0 AS status,NULL::float8 AS elapsed_ms,NULL::uuid AS request_id,NULL::uuid AS scope_id,NULL::uuid AS project_id,'' AS model,'' AS state,0::bigint AS spent,`+noUsage)
	}
	if usage && !one(d, "credits", "tasks") {
		add(tx.Table("data_center.model_usage"), `id,actor_id,at,'model' AS kind,'' AS screen,'' AS device,'' AS endpoint,0 AS status,elapsed_ms::float8,id AS request_id,scope_id,project_id,model,state,0::bigint AS spent,attempts,sent,input_tokens,output_tokens,cached_tokens,images,video_ms,ttft`)
	}
	if usage && !one(d, "models", "tasks") && (f.finance || d == "credits") {
		add(tx.Table("data_center.settlements"), `id,actor_id,at,'credit' AS kind,'' AS screen,'' AS device,'' AS endpoint,0 AS status,NULL::float8 AS elapsed_ms,request_id,scope_id,project_id,model,'' AS state,spent_delta AS spent,`+noUsage)
	}
	if usage && one(d, "", "all", "tasks") && !q.Has("model") && f.group != "model" {
		// Share the publisher's task grain, including root conversations and excluding their internal text requests.
		add(tx.Table("data_center.fact").Where("until IS NULL AND usage_kind IS NOT NULL"), `task_id AS id,actor_id,at,'task' AS kind,'' AS screen,'' AS device,'' AS endpoint,0 AS status,NULL::float8 AS elapsed_ms,task_id AS request_id,scope_id,project_id,coalesce(model_name,'') AS model,status AS state,0::bigint AS spent,`+noUsage)
	}
	base := tx.Table("("+strings.Repeat("? UNION ALL ", len(sources)-1)+"?) AS fact", sources...).Where("at >= ? AND at < ? AND at <= ?", f.previous, f.end, f.now)
	if d == "http" {
		base = base.Where("kind='http'")
	}
	for _, field := range []string{"actor", "scope", "project", "request"} {
		if q.Has(field) {
			base = base.Where(field+"_id = ?", q.Get(field))
		}
	}
	for _, field := range []string{"screen", "model", "endpoint", "device"} {
		if q.Has(field) {
			x := q.Get(field)
			if field == "screen" && x == "unattributed" {
				x = ""
			}
			base = base.Where(field+" = ?", x)
		}
	}
	return base
}

const usageAggregate = `
max(at) AS last,
100.0*count(*) FILTER(WHERE kind='http' AND status BETWEEN 200 AND 399)/nullif(count(*) FILTER(WHERE kind='http'),0) AS http_success,
100.0*count(*) FILTER(WHERE kind='model' AND state='settled')/nullif(count(*) FILTER(WHERE kind='model' AND state IN ('settled','released','failed')),0) AS model_success,
count(distinct actor_id) FILTER(WHERE kind<>'registration') AS users,
count(distinct actor_id) FILTER(WHERE kind='view') AS visitors,
count(*) FILTER(WHERE kind='registration') AS new_users,
count(*) FILTER(WHERE kind='view') AS views,
count(*) FILTER(WHERE kind='js_error') AS js_errors,
count(distinct actor_id) FILTER(WHERE kind='js_error') AS js_error_users,
percentile_cont(.75) WITHIN GROUP(ORDER BY elapsed_ms) FILTER(WHERE kind='lcp') AS lcp,
percentile_cont(.75) WITHIN GROUP(ORDER BY elapsed_ms) FILTER(WHERE kind='inp') AS inp,
percentile_cont(.75) WITHIN GROUP(ORDER BY elapsed_ms) FILTER(WHERE kind='cls') AS cls,
count(*) FILTER(WHERE kind='lcp') AS lcp_samples,
count(*) FILTER(WHERE kind='inp') AS inp_samples,
count(*) FILTER(WHERE kind='cls') AS cls_samples,
count(*) FILTER(WHERE kind='http') AS requests,
count(*) FILTER(WHERE kind='http' AND actor_id IS NULL) AS unknown_actors,
count(*) FILTER(WHERE status BETWEEN 400 AND 499) AS client_errors,
count(*) FILTER(WHERE status=429) AS limited,
count(*) FILTER(WHERE status>=500) AS server_errors,
count(*) FILTER(WHERE status IN (408,504)) AS timeouts,
count(distinct actor_id) FILTER(WHERE status>=400 OR kind='js_error' OR state='failed') AS affected,
percentile_cont(.50) WITHIN GROUP(ORDER BY elapsed_ms) FILTER(WHERE kind='http') AS p50,
percentile_cont(.95) WITHIN GROUP(ORDER BY elapsed_ms) FILTER(WHERE kind='http') AS p95,
percentile_cont(.99) WITHIN GROUP(ORDER BY elapsed_ms) FILTER(WHERE kind='http') AS p99,
percentile_cont(.95) WITHIN GROUP(ORDER BY elapsed_ms) FILTER(WHERE status BETWEEN 200 AND 399) AS success_p95,
percentile_cont(.95) WITHIN GROUP(ORDER BY elapsed_ms) FILTER(WHERE status>=400) AS error_p95,
count(*) FILTER(WHERE kind='model') AS calls,
count(*) FILTER(WHERE kind='model' AND state='settled') AS success,
count(*) FILTER(WHERE kind='model' AND state IN ('released','failed')) AS failed,
count(*) FILTER(WHERE kind='model' AND state IN ('sending','pending','received')) AS pending,
count(*) FILTER(WHERE kind='model' AND state='unknown') AS unknown,
coalesce(sum(attempts),0) AS attempts,coalesce(sum(sent),0) AS sent,
coalesce(sum(greatest(0,attempts-1)),0) AS retries,
sum(input_tokens) AS input_tokens,sum(output_tokens) AS output_tokens,sum(cached_tokens) AS cached_tokens,
sum(images) AS images,sum(video_ms) AS video_ms,
percentile_cont(.5) WITHIN GROUP(ORDER BY elapsed_ms) FILTER(WHERE kind='model') AS model_p50,
percentile_cont(.95) WITHIN GROUP(ORDER BY elapsed_ms) FILTER(WHERE kind='model') AS model_p95,
percentile_cont(.99) WITHIN GROUP(ORDER BY elapsed_ms) FILTER(WHERE kind='model') AS model_p99,
percentile_cont(.95) WITHIN GROUP(ORDER BY ttft) AS ttft,
count(elapsed_ms) FILTER(WHERE kind='model') AS samples,
coalesce(sum(spent),0)::text AS spent,
count(*) FILTER(WHERE kind='credit') AS settlements,
count(distinct actor_id) FILTER(WHERE spent>0) AS payers,
count(*) FILTER(WHERE kind='task') AS tasks,
count(*) FILTER(WHERE kind='task' AND state='success') AS completed,
count(distinct actor_id) FILTER(WHERE kind='task') AS creators`

func readMonitoring(tx *gorm.DB, f activityQuery, env string, out *MonitoringReport) error {
	base := activityFacts(tx, f, env).Session(&gorm.Session{})
	current := base.Where("at>=?", f.start).Session(&gorm.Session{})
	q := f.values
	if f.group == "calendar" {
		return current.Select("to_char(" + localClock + ",'YYYY-MM-DD') AS day,sum(spent)::text AS spent,count(*) AS events").Group("day").Order("day").Scan(&out.Cells).Error
	}
	// Compare the elapsed part of today with an equally long prior window.
	previousEnd := f.start
	if f.end.After(f.now) {
		previousEnd = previousEnd.Add(f.now.Sub(f.end))
	}
	if err := base.Where("at<?", previousEnd).Select(usageAggregate).Scan(&out.Previous).Error; err != nil {
		return err
	}
	bucket := "YYYY-MM-DD"
	if f.end.Sub(f.start) == 24*time.Hour {
		bucket = "HH24"
	}
	samples := []UsageMetrics{}
	if err := current.Select("to_char(" + localClock + ",'" + bucket + "') AS key," + usageAggregate).Group("GROUPING SETS ((1),())").Order("key NULLS LAST").Scan(&samples).Error; err != nil {
		return err
	}
	if len(samples) > 0 {
		out.Total = samples[len(samples)-1]
		out.Trend = samples[:len(samples)-1]
	}
	if one(q.Get("domain"), "traffic", "http") && out.Total.Requests > 0 {
		seconds := current.Where("kind='http'").Select("count(*) AS n").Group("date_trunc('second',at)")
		if err := tx.Table("(?) AS bins", seconds).Select("coalesce(max(n),0)").Scan(&out.PeakQPS).Error; err != nil {
			return err
		}
	}
	if q.Get("domain") == "credits" && !f.finance {
		return nil
	}
	if f.group == "events" {
		err := current.Select("id,at,actor_id::text AS actor,screen,endpoint,request_id::text AS request,kind,status,model,state,nullif(spent,0)::text AS spent,elapsed_ms AS elapsed,attempts,scope_id::text AS scope,project_id::text AS project").Order("at DESC,id,kind").Offset(f.offset).Limit(26).Scan(&out.Events).Error
		if len(out.Events) > 25 {
			out.More = true
			out.Events = out.Events[:25]
		}
		return err
	}
	key := map[string]string{"actor": "actor_id::text", "model": "model", "scope": "scope_id::text", "project": "project_id::text", "endpoint": "endpoint", "screen": "coalesce(nullif(screen,''),'unattributed')", "device": "device"}[f.group]
	switch f.group {
	case "endpoint":
		current = current.Where("kind='http'")
	case "device":
		current = current.Where("device<>''")
	case "scope", "project":
		current = current.Where(key + " IS NOT NULL")
	case "model":
		current = current.Where("model<>''")
	}
	grouped := current.Select(key + " AS key," + usageAggregate).Group("key")
	rows := tx.Table("(?) AS metrics", grouped).Select("metrics.*")
	var name string
	switch f.group {
	case "actor":
		rows = rows.Joins(`LEFT JOIN identity."user" u ON u.id=metrics.key::uuid AND NOT u.is_delete`)
		name = "u.display_name"
	case "scope":
		rows = rows.Joins("LEFT JOIN workspace.creation_scope s ON s.id=metrics.key::uuid").Joins("LEFT JOIN workspace.team t ON t.id=s.team_id").Joins(`LEFT JOIN identity."user" u ON u.id=s.owner_user_id AND NOT u.is_delete`)
		name = "coalesce(t.name,u.display_name || ' · 个人空间')"
	case "project":
		rows = rows.Joins("LEFT JOIN workspace.project p ON p.id=metrics.key::uuid AND NOT p.is_delete")
		name = "p.name"
	}
	if name != "" {
		rows = rows.Select("metrics.*," + name + " AS name")
	}
	if q.Has("search") {
		if name != "" {
			rows = rows.Where("strpos(lower("+name+"),lower(?))>0 OR strpos(metrics.key,?)>0", q.Get("search"), q.Get("search"))
		} else {
			rows = rows.Where("strpos(lower(metrics.key),lower(?))>0", q.Get("search"))
		}
	}
	sort := def(q.Get("sort"), "requests")
	if sort == "spent" {
		sort = "spent::numeric"
	}
	err := rows.Order("metrics." + sort + " DESC NULLS LAST, metrics.last DESC,metrics.key").Offset(f.offset).Limit(26).Scan(&out.Rows).Error
	if len(out.Rows) > 25 {
		out.More = true
		out.Rows = out.Rows[:25]
	}
	return err
}
