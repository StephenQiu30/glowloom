package datacenter

import (
	"context"
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"errors"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

// Store reads publications with live identity and scoped grants in one transaction.
type Store struct {
	DB          *gorm.DB
	Environment string
	Clock       func() time.Time
}

type referenceRow struct {
	ID         uuid.UUID `gorm:"primaryKey;default:(-)"`
	ActorID    uuid.UUID
	Purpose    string
	Criteria   json.RawMessage `gorm:"type:jsonb"`
	Generation int64
	ExpiresAt  time.Time
}

func (referenceRow) TableName() string { return "data_center.reference" }

func matchingReference(tx *gorm.DB, row referenceRow) *gorm.DB {
	return tx.Model(&referenceRow{}).
		Where(&referenceRow{ActorID: row.ActorID, Purpose: row.Purpose, Generation: row.Generation}).
		Where("criteria = CAST(? AS jsonb)", string(row.Criteria))
}

type referenceAuditRow struct {
	ActorID     uuid.UUID
	ReferenceID *uuid.UUID
	Action      string
}

func (referenceAuditRow) TableName() string { return "data_center.audit" }

func writeReferenceAudit(tx *gorm.DB, actorID uuid.UUID, ref *uuid.UUID, action string) error {
	return tx.Create(&referenceAuditRow{ActorID: actorID, ReferenceID: ref, Action: action}).Error
}

func (s Store) transaction(ctx context.Context, fn func(*gorm.DB) error) error {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	for attempt := 0; ; attempt++ {
		err := s.DB.WithContext(ctx).Transaction(fn, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
		var serialization interface{ SQLState() string }
		if attempt >= 2 || !errors.As(err, &serialization) || serialization.SQLState() != "40001" || ctx.Err() != nil {
			return err
		}
	}
}
func (s Store) access(tx *gorm.DB, actor identity.Principal, f Criteria) (Authority, error) {
	auth := pgidentity.NewStore(tx)
	ctx := tx.Statement.Context
	admin := actor.PlatformRole == "platform_admin"
	if admin {
		if e := auth.CheckPlatformSession(ctx, actor, s.Clock); e != nil {
			return Authority{}, e
		}
	} else if e := auth.CheckSession(ctx, actor, s.Clock); e != nil {
		return Authority{}, e
	}
	var grants []Authority
	if e := tx.Table("data_center.permissions(?)", actor.ID).
		Select("organization_id::text AS organization, scope_id::text AS scope, project_id::text AS project, details, finance, exportable").
		Order("scope_id NULLS FIRST, project_id NULLS FIRST").Find(&grants).Error; e != nil {
		return Authority{}, e
	}
	a := Authority{Organization: f.Organization, Scope: f.Scope, Project: f.Project, Details: admin}
	allowed := admin
	if !admin && len(grants) == 1 {
		if a.Organization == "" {
			a.Organization = grants[0].Organization
		}
		if a.Scope == "" {
			a.Scope = grants[0].Scope
		}
		if a.Project == "" {
			a.Project = grants[0].Project
		}
	}
	for _, g := range grants {
		if (g.Organization == "" || g.Organization == a.Organization) && (g.Scope == "" || g.Scope == a.Scope) && (g.Project == "" || g.Project == a.Project) {
			allowed = true
			a.Details = a.Details || g.Details
			a.Finance = a.Finance || g.Finance
			a.Exportable = a.Exportable || g.Exportable
		}
	}
	if allowed && !a.Details {
		exact := false
		for _, g := range grants {
			if g.Organization == a.Organization && g.Scope == a.Scope && g.Project == a.Project {
				exact = true
				break
			}
		}
		if !exact {
			return Authority{}, identity.ErrForbidden
		}
	}
	if !allowed {
		return Authority{}, identity.ErrForbidden
	}
	return a, nil
}
func criteriaValues(f Criteria) url.Values {
	v := url.Values{}
	raw, _ := json.Marshal(f)
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	for k, x := range m {
		switch val := x.(type) {
		case string:
			v.Set(k, val)
		case float64:
			v.Set(k, strconv.Itoa(int(val)))
		}
	}
	return v
}

type publication struct {
	MetricVersion string
	ID            int64
	AsOf          time.Time
}

func (s Store) publication(tx *gorm.DB, gen int64) (publication, error) {
	var pub publication
	g := tx.Table("data_center.publication").Where("metric_version=? AND as_of>=?", Version, s.Clock().AddDate(0, 0, -30))
	if gen != 0 {
		g = g.Where("id=?", gen)
	}
	r := g.Order("id DESC").Limit(1).Find(&pub)
	if r.Error != nil {
		return pub, r.Error
	}
	if pub.ID == 0 {
		if gen != 0 {
			return pub, errExpired
		}
		return pub, errPending
	}
	return pub, nil
}

func (s Store) read(tx *gorm.DB, actor identity.Principal, q url.Values, full bool) (Report, error) {
	var out Report
	gen, e := strconv.ParseInt(def(q.Get("generation"), "0"), 10, 64)
	if e != nil || gen < 0 {
		return out, errFilter
	}
	pub, e := s.publication(tx, gen)
	if e != nil {
		return out, e
	}
	f, p, e := parse(q, pub.AsOf)
	if e != nil {
		return out, e
	}
	a, e := s.access(tx, actor, f)
	if e != nil {
		return out, e
	}
	if (financial(f.Metric) && !a.Finance) || (full && (!a.Exportable || !a.Details)) {
		return out, identity.ErrForbidden
	}
	if !a.Details {
		if f.SpaceType != "" || f.Lookup != "" || f.Group != "" || f.Day != "" || f.Model != "" || f.Modality != "" || f.Origin != "" || f.Metric != "" || f.Zone != "Asia/Shanghai" || f.Compare != "previous" || f.From != pub.AsOf.In(p.loc).AddDate(0, 0, -6).Format(dayLayout) || f.To != pub.AsOf.In(p.loc).Format(dayLayout) {
			return out, identity.ErrForbidden
		}
	}
	f.Organization = a.Organization
	f.Scope = a.Scope
	f.Project = a.Project
	valid := f.Metric == "" || one(f.Metric, "failure", "terminal", "creators", "productive", "delivered", "tasks", "outputs", "adopted", "all")
	for _, d := range definitions {
		if f.Metric == d.Kind {
			valid = true
		}
	}
	if !valid && !journeyMetric(f.Metric) && !one(f.Metric, "adoption-eligible", "adoption-used", "adoption-open") {
		return out, errFilter
	}
	page, e := strconv.Atoi(def(q.Get("page"), "0"))
	if e != nil || page < 0 || page > 2000 {
		return out, errFilter
	}
	out = Report{ServerTime: s.Clock(), Generation: pub.ID, Version: pub.MetricVersion, AsOf: pub.AsOf, Environment: s.Environment, Criteria: f, Authority: a, PriorFrom: p.previous, PriorTo: p.priorEnd, Page: page}
	base := func() *gorm.DB {
		b := tx.Table("data_center.fact").Where("since<=? AND (until IS NULL OR until>?) AND kind NOT IN ('execution_coverage','task_usage_coverage','conversation_run')", pub.ID, pub.ID)
		if a.Organization != "" {
			b = b.Where("organization_id=?", a.Organization)
		}
		if f.SpaceType != "" {
			b = b.Where("space_type=?", f.SpaceType)
		}
		if a.Scope != "" {
			b = b.Where("scope_id=?", a.Scope)
		}
		if a.Project != "" {
			b = b.Where("project_id=?", a.Project)
		}
		if f.Model != "" {
			b = b.Where("model_id=?", f.Model)
		}
		if f.Origin != "" {
			b = b.Where("origin=?", f.Origin)
		}
		if f.Modality != "" {
			b = b.Where("modality=?", f.Modality)
		}
		if !a.Finance {
			b = b.Where("kind NOT IN ('credits','wallet','purchase','legacy_purchase','cash','route_price','sale_price')")
		}
		return b
	}
	end := p.end.AddDate(0, 0, max(8, f.Window))
	if end.After(pub.AsOf) {
		end = pub.AsOf
	}
	var facts []Fact
	selection := base().Where("at>=? AND at<=?", p.previous, end)
	if a.Details {
		accepted := base().Select("task_id").Where("kind IN ('request','operation') AND at>=? AND at<?", p.previous, p.end)
		selection = base().Where("(at>=? AND at<=?) OR (kind IN ('output','ai_output','attempt','legacy_attempt') AND task_id IN (?) AND at<=?)", p.previous, end, accepted, pub.AsOf)
	}
	r := selection.Select("kind,key,at,scope_id,project_id,actor_id,task_id,model_id,origin,modality,status,currency,amount::text,model_name,organization_id,space_type,artifact_key").Order("at,kind,key").Limit(100001).Scan(&facts)
	if r.Error != nil {
		return out, r.Error
	}
	if len(facts) > 100000 {
		return out, errCapacity
	}
	first := map[string]time.Time{}
	if a.Details {
		// Funnel grouping is selectable; D7 cohorts are always people.
		var starts []struct {
			ID string
			At time.Time
		}
		rr := base().Select("actor_id AS id,min(at) AS at").Where("kind IN ('request','operation','manual','collaboration','adoption','reuse','work','ai_work') AND actor_id IS NOT NULL AND at<?", p.end).Group("actor_id").Having("min(at)>=?", p.start).Limit(100001).Scan(&starts)
		if rr.Error != nil {
			return out, rr.Error
		}
		if len(starts) > 100000 {
			return out, errCapacity
		}
		for _, x := range starts {
			first[x.ID] = x.At
		}
	}
	summarize(&out, p, facts, first, full)
	if a.Details {
		var marker struct{ Key string }
		result := tx.Table("data_center.fact").Select("key").
			Where("kind = ? AND key = ? AND since <= ? AND (until IS NULL OR until > ?)", "execution_coverage", "v1", pub.ID, pub.ID).
			Limit(1).Find(&marker)
		if result.Error != nil {
			return out, result.Error
		}
		if result.RowsAffected == 0 {
			out.Execution = nil
		}
		var history []struct {
			Kind     string
			Earliest time.Time
		}
		if err := base().Select("kind,min(at) AS earliest").Group("kind").Scan(&history).Error; err != nil {
			return out, err
		}
		bounds := map[string]time.Time{}
		for _, h := range history {
			bounds[h.Kind] = h.Earliest
		}
		for i := range out.Catalog {
			d := &out.Catalog[i]
			if t, ok := bounds[d.Kind]; ok {
				d.HistoryFrom = t.UTC().Format(time.RFC3339)
				d.Available = true
			}
		}
	}
	return out, nil
}

// Report resolves the requested publication and computes its authorized projection.
func (s Store) Report(ctx context.Context, actor identity.Principal, q url.Values) (out Report, e error) {
	e = s.transaction(ctx, func(tx *gorm.DB) error { var err error; out, err = s.read(tx, actor, q, false); return err })
	return
}

// Save persists a view or bounded export with its audit receipt.
func (s Store) Save(ctx context.Context, actor identity.Principal, in ReferenceRequest) (out Reference, e error) {
	if !one(in.Purpose, "rolling", "fixed", "export") || in.Generation <= 0 {
		return out, errFilter
	}
	e = s.transaction(ctx, func(tx *gorm.DB) error {
		q := criteriaValues(in.Criteria)
		q.Set("generation", strconv.FormatInt(in.Generation, 10))
		report, err := s.read(tx, actor, q, in.Purpose == "export")
		if err != nil {
			return err
		}
		if in.Purpose == "export" && report.Total > 10000 {
			return errCapacity
		}
		requiresFinance := false
		if in.Purpose == "export" {
			for _, receipt := range report.Rows {
				if financial(receipt.Kind) {
					requiresFinance = true
					break
				}
			}
		}
		criteria, _ := json.Marshal(struct {
			Criteria
			FinanceIncluded bool `json:"finance_included,omitempty"`
		}{report.Criteria, requiresFinance})
		expires := s.Clock().AddDate(0, 0, 30)
		if in.Purpose != "rolling" {
			expires = report.AsOf.AddDate(0, 0, 30)
		}
		if in.Purpose == "export" {
			expires = minTime(expires, s.Clock().Add(time.Hour))
		}
		row := referenceRow{ActorID: actor.ID, Purpose: in.Purpose, Criteria: criteria, Generation: in.Generation, ExpiresAt: expires}
		// Serialize duplicates so the reference and the audit commit together.
		if err = tx.Exec("SELECT pg_advisory_xact_lock(hashtext(?))", actor.ID.String()+in.Purpose+string(criteria)).Error; err != nil {
			return err
		}
		if err = matchingReference(tx, row).Where("expires_at <= now()").Delete(&referenceRow{}).Error; err != nil {
			return err
		}
		r := tx.Clauses(
			clause.OnConflict{
				Columns:   []clause.Column{{Name: "actor_id"}, {Name: "purpose"}, {Name: "criteria"}, {Name: "generation"}},
				DoNothing: true,
			},
			clause.Returning{Columns: []clause.Column{{Name: "id"}}},
		).Create(&row)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 0 {
			var existing referenceRow
			err := matchingReference(tx, row).Select("id", "expires_at").Where("expires_at > now()").Take(&existing).Error
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return errExpired
			}
			if err != nil {
				return err
			}
			row.ID, row.ExpiresAt = existing.ID, existing.ExpiresAt
		}
		out = Reference{row.ID.String(), in.Purpose, report.Criteria, in.Generation, row.ExpiresAt}
		return writeReferenceAudit(tx, actor.ID, &row.ID, in.Purpose)
	})
	if in.Purpose == "export" && errors.Is(e, identity.ErrForbidden) {
		e = errors.Join(e, s.denied(ctx, actor, nil, "export_denied"))
	}

	return
}
func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}

// Resolve rechecks current authority before sharing a snapshot or returning a download.
func (s Store) Resolve(ctx context.Context, actor identity.Principal, id uuid.UUID, download bool) (ref Reference, file ExportFile, e error) {
	e = s.transaction(ctx, func(tx *gorm.DB) error {
		var row struct {
			ID         string
			ActorID    uuid.UUID
			Generation int64
			Criteria   []byte
			Purpose    string
			ExpiresAt  time.Time
			AsOf       time.Time
		}
		r := tx.Table("data_center.reference AS r").
			Select("r.id", "r.actor_id", "r.generation", "r.criteria", "r.purpose", "r.expires_at", "p.as_of").
			Joins("JOIN data_center.publication AS p ON p.id = r.generation").
			Where("r.id = ? AND r.expires_at > now()", id).Scan(&row)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected == 0 {
			return errExpired
		}
		if download != (row.Purpose == "export") || download && actor.ID != row.ActorID {
			return identity.ErrForbidden
		}
		var saved struct {
			Criteria
			FinanceIncluded bool `json:"finance_included"`
		}
		if err := json.Unmarshal(row.Criteria, &saved); err != nil {
			return err
		}
		f := saved.Criteria
		// A link is bound to its original audience, even if the viewer has a narrower default.
		a, err := s.access(tx, actor, f)
		if err != nil {
			return err
		}
		if download && saved.FinanceIncluded && !a.Finance {
			return identity.ErrForbidden
		}
		if a.Organization != f.Organization || a.Scope != f.Scope || a.Project != f.Project {
			return identity.ErrForbidden
		}
		q := criteriaValues(f)
		if row.Purpose == "rolling" {
			_, p, err := parse(q, row.AsOf)
			if err != nil {
				return err
			}
			var latest time.Time
			if err = tx.Table("data_center.publication").Select("max(as_of)").Scan(&latest).Error; err != nil {
				return err
			}
			q.Set("to", latest.In(p.loc).Format(dayLayout))
			q.Set("from", latest.In(p.loc).AddDate(0, 0, 1-p.days).Format(dayLayout))
			q.Del("day")
		} else {
			q.Set("generation", strconv.FormatInt(row.Generation, 10))
		}
		report, err := s.read(tx, actor, q, download)
		if err != nil {
			return err
		}
		ref = Reference{row.ID, row.Purpose, report.Criteria, report.Generation, row.ExpiresAt}
		if download {
			if report.Total > 10000 {
				return errCapacity
			}
			var b strings.Builder
			w := csv.NewWriter(&b)
			_ = w.Write([]string{"definition", "generation", "as_of", "source", "key", "occurred_at", "organization", "scope", "project", "actor", "task", "model", "model_name", "origin", "modality", "status", "currency", "amount"})
			for _, v := range report.Rows {
				cells := []string{Version, strconv.FormatInt(report.Generation, 10), report.AsOf.UTC().Format(time.RFC3339Nano), v.Kind, v.Key, v.At.UTC().Format(time.RFC3339Nano), v.OrganizationID, v.ScopeID, v.ProjectID, v.ActorID, v.TaskID, v.ModelID, v.ModelName, v.Origin, v.Modality, v.Status, v.Currency, v.Amount}
				for i, x := range cells {
					trimmed := strings.TrimLeftFunc(x, unicode.IsSpace)
					if trimmed != "" && strings.ContainsRune("=+@-", rune(trimmed[0])) || strings.HasPrefix(x, "\t") || strings.HasPrefix(x, "\r") || strings.HasPrefix(x, "\n") {
						cells[i] = "'" + x
					}
				}
				_ = w.Write(cells)
			}
			w.Flush()
			if err := w.Error(); err != nil {
				return err
			}
			file = ExportFile{"analytics-" + row.ID + ".csv", b.String(), report.Total}
		}
		action := "open"
		if download {
			action = "download"
		}
		return writeReferenceAudit(tx, actor.ID, &id, action)
	})
	if download && errors.Is(e, identity.ErrForbidden) {
		e = errors.Join(e, s.denied(ctx, actor, &id, "download_denied"))
	}

	return
}

// Authorization failures roll back their original transaction. Preserve the denial
// separately without placing the rejected criteria or any business payload in the audit.
func (s Store) denied(ctx context.Context, actor identity.Principal, ref *uuid.UUID, action string) error {
	auditCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
	defer cancel()
	return writeReferenceAudit(s.DB.WithContext(auditCtx), actor.ID, ref, action)
}
