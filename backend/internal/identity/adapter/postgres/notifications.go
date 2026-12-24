package postgres

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// NotificationStore serializes mailbox writes and commits publication, projection,
// command receipt and audit together. No process-local state is authoritative.
type NotificationStore struct{ db *gorm.DB }

// NewNotificationStore constructs the PostgreSQL notification authority.
func NewNotificationStore(db *gorm.DB) *NotificationStore { return &NotificationStore{db: db} }

type announcementRow struct {
	ID                   uuid.UUID
	Version              int64
	Draft                platformdb.JSONB
	PublishedRevision    *int64
	Published            platformdb.JSONB
	Enabled              bool
	CreatedAt, UpdatedAt time.Time
}

func announcementQuery(tx *gorm.DB) *gorm.DB {
	return tx.Table("identity.announcement AS a").
		Joins("LEFT JOIN identity.announcement_revision r ON r.announcement_id = a.id AND r.revision = a.published_revision").
		Select("a.id, a.version, a.draft, a.published_revision, r.content AS published, a.enabled, a.created_at, a.updated_at")
}

func announcementView(r announcementRow, now time.Time) (app.Announcement, error) {
	a := app.Announcement{ID: r.ID, Version: r.Version, Enabled: r.Enabled, CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt, Status: "draft"}
	if err := json.Unmarshal(r.Draft, &a.Draft); err != nil {
		return a, err
	}
	if r.PublishedRevision != nil {
		var c app.AnnouncementContent
		if err := json.Unmarshal(r.Published, &c); err != nil {
			return a, err
		}
		a.Published = &c
		v := strconv.FormatInt(*r.PublishedRevision, 10)
		a.PublishedRevision = &v
		a.Status = "active"
		switch {
		case !r.Enabled:
			a.Status = "disabled"
		case !c.Endless && !now.Before(c.EndsAt):
			a.Status = "expired"
		case now.Before(c.StartsAt):
			a.Status = "scheduled"
		}
	}
	return a, nil
}

func notificationActor(tx *gorm.DB, a app.Principal, admin bool, clock func() time.Time) error {
	u, err := lockSelfActorWithKeyCompatibility(tx, a, clock, true)
	if err != nil {
		return err
	}
	if admin && (u.PlatformRole != "platform_admin" || u.PlatformEpoch != a.PlatformEpoch) {
		return app.ErrForbidden
	}
	return nil
}
func notificationHash(v any) string {
	b, _ := json.Marshal(v)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}
func notificationReplay(tx *gorm.DB, a, cmd uuid.UUID, fingerprint string, out any) (bool, error) {
	var row struct {
		Fingerprint string
		Response    platformdb.JSONB
	}
	r := tx.Table("identity.notification_command").Select("fingerprint", "response").
		Where(clause.Eq{Column: "actor_id", Value: a}).
		Where(clause.Eq{Column: "command_id", Value: cmd}).Find(&row)
	if r.Error != nil || r.RowsAffected == 0 {
		return false, r.Error
	}
	if row.Fingerprint != fingerprint {
		return false, app.ErrNotificationConflict
	}
	return true, json.Unmarshal(row.Response, out)
}
func notificationReceipt(tx *gorm.DB, a, cmd uuid.UUID, fingerprint string, out any, now time.Time) error {
	b, err := json.Marshal(out)
	if err != nil {
		return err
	}
	return tx.Create(&notificationCommandRecord{
		ActorID:     a,
		CommandID:   cmd,
		Fingerprint: fingerprint,
		Response:    platformdb.JSONB(b),
		CreatedAt:   now,
	}).Error
}
func notificationAudit(tx *gorm.DB, a app.Principal, id, cmd uuid.UUID, action string, v int64, now time.Time) error {
	if err := tx.Create(&notificationAuditRecord{
		ID:             uuid.New(),
		AnnouncementID: id,
		ActorID:        a.ID,
		CommandID:      cmd,
		Action:         action,
		Version:        v,
		CreatedAt:      now,
	}).Error; err != nil {
		return err
	}
	return tx.Create(&securityEventRecord{
		ID:        uuid.New(),
		ActorID:   &a.ID,
		ScopeKind: "platform",
		Action:    "notification." + action,
		Result:    "success",
		RequestID: cmd.String(),
		SafeDiff: platformdb.MarshalJSONB(map[string]string{
			"announcement_id": id.String(),
			"version":         strconv.FormatInt(v, 10),
		}, "{}"),
		CreatedAt: now,
	}).Error
}
func loadAnnouncement(tx *gorm.DB, id uuid.UUID, lock bool) (announcementRow, error) {
	var r announcementRow
	q := announcementQuery(tx).Where("a.id = ? AND a.deleted_at IS NULL", id)
	if lock {
		q = q.Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "a"}})
	}
	res := q.Scan(&r)
	if res.Error != nil {
		return r, res.Error
	}
	if res.RowsAffected != 1 {
		return r, app.ErrNotificationNotFound
	}
	return r, nil
}
func validateAnnouncementTeam(tx *gorm.DB, c app.AnnouncementContent) error {
	if c.TeamID == nil {
		return nil
	}
	var n int64
	if err := tx.Table("workspace.team").
		Where(clause.Eq{Column: "id", Value: *c.TeamID}).
		Where(clause.Eq{Column: "status", Value: "active"}).
		Where(clause.Eq{Column: "governance_blocked", Value: false}).Count(&n).Error; err != nil {
		return err
	}
	if n != 1 {
		return app.ErrInvalidNotification
	}
	return nil
}

// SaveAnnouncement commits a draft, command receipt and audit atomically.
func (s *NotificationStore) SaveAnnouncement(ctx context.Context, a app.Principal, id uuid.UUID, in app.SaveAnnouncementInput, clock func() time.Time) (app.Announcement, error) {
	var out app.Announcement
	fingerprint := notificationHash([]any{"save", id, in})
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := notificationActor(tx, a, true, clock); err != nil {
			return err
		}
		if ok, err := notificationReplay(tx, a.ID, in.CommandID, fingerprint, &out); ok || err != nil {
			return err
		}
		if err := validateAnnouncementTeam(tx, in.Content); err != nil {
			return err
		}
		now := clock().UTC()
		b, err := json.Marshal(in.Content)
		if err != nil {
			return err
		}
		action := "saved"
		if id == uuid.Nil {
			id = uuid.New()
			action = "created"
			if err := tx.Create(&announcementRecord{
				ID:        id,
				Version:   1,
				Draft:     platformdb.JSONB(b),
				CreatedBy: a.ID,
				UpdatedBy: a.ID,
				CreatedAt: now,
				UpdatedAt: now,
			}).Error; err != nil {
				return err
			}
		} else {
			r, err := loadAnnouncement(tx, id, true)
			if err != nil {
				return err
			}
			if r.Version != in.ExpectedVersion {
				return app.ErrNotificationConflict
			}
			if err := tx.Table("identity.announcement").
				Where("id = ?", id).
				Updates(map[string]any{
					"version":    gorm.Expr("version + 1"),
					"draft":      platformdb.JSONB(b),
					"updated_by": a.ID,
					"updated_at": now,
				}).Error; err != nil {
				return err
			}
		}
		r, err := loadAnnouncement(tx, id, false)
		if err != nil {
			return err
		}
		out, err = announcementView(r, now)
		if err != nil {
			return err
		}
		if err = notificationAudit(tx, a, id, in.CommandID, action, out.Version, now); err != nil {
			return err
		}
		return notificationReceipt(tx, a.ID, in.CommandID, fingerprint, out, now)
	})
	return out, err
}

// CommandAnnouncement serializes publication, enable-state and draft deletion
// against the expected version.
func (s *NotificationStore) CommandAnnouncement(ctx context.Context, a app.Principal, id uuid.UUID, action string, in app.AnnouncementCommand, clock func() time.Time) (app.Announcement, error) {
	var out app.Announcement
	fingerprint := notificationHash([]any{action, id, in})
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := notificationActor(tx, a, true, clock); err != nil {
			return err
		}
		if ok, err := notificationReplay(tx, a.ID, in.CommandID, fingerprint, &out); ok || err != nil {
			return err
		}
		r, err := loadAnnouncement(tx, id, true)
		if err != nil {
			return err
		}
		if r.Version != in.ExpectedVersion {
			return app.ErrNotificationConflict
		}
		now := clock().UTC()
		var content app.AnnouncementContent
		if action == "delete" {
			if r.PublishedRevision != nil {
				return app.ErrInvalidNotification
			}
			if err = tx.Table("identity.announcement").
				Where("id = ?", id).
				Updates(map[string]any{
					"version":    gorm.Expr("version + 1"),
					"deleted_at": now,
					"updated_by": a.ID,
					"updated_at": now,
				}).Error; err != nil {
				return err
			}
			out, err = announcementView(r, now)
			if err != nil {
				return err
			}
			out.Version++
			out.UpdatedAt = now
			out.Status = "deleted"
			if err = notificationAudit(tx, a, id, in.CommandID, "deleted", out.Version, now); err != nil {
				return err
			}
			return notificationReceipt(tx, a.ID, in.CommandID, fingerprint, out, now)
		}
		if action == "publish" {
			if r.PublishedRevision != nil && bytes.Equal(r.Draft, r.Published) {
				return app.ErrNotificationConflict
			}
			if err = json.Unmarshal(r.Draft, &content); err != nil {
				return err
			}
			if !content.Endless && !content.EndsAt.After(now) {
				return app.ErrInvalidNotification
			}
			if err = validateAnnouncementTeam(tx, content); err != nil {
				return err
			}
			v := r.Version + 1
			if r.PublishedRevision != nil {
				if err = cancelFutureAnnouncement(tx, id, *r.PublishedRevision, now); err != nil {
					return err
				}
			}
			if err = tx.Create(&announcementRevisionRecord{
				AnnouncementID: id,
				Revision:       v,
				Content:        r.Draft,
				PublishedAt:    now,
			}).Error; err != nil {
				return err
			}
			if err = tx.Table("identity.announcement").
				Where("id = ?", id).
				Updates(map[string]any{
					"version":            v,
					"published_revision": v,
					"enabled":            true,
					"updated_by":         a.ID,
					"updated_at":         now,
				}).Error; err != nil {
				return err
			}
			action = "published"
			if err = projectAnnouncement(tx, id, v, content, now, nil); err != nil {
				return err
			}
		} else {
			if r.PublishedRevision == nil {
				return app.ErrInvalidNotification
			}
			if err = json.Unmarshal(r.Published, &content); err != nil {
				return err
			}
			if !content.Endless && !content.EndsAt.After(now) {
				return app.ErrInvalidNotification
			}
			if err = validateAnnouncementTeam(tx, content); err != nil {
				return err
			}
			if err = tx.Table("identity.announcement").
				Where("id = ?", id).
				Updates(map[string]any{
					"version":    gorm.Expr("version + 1"),
					"enabled":    in.Enabled,
					"updated_by": a.ID,
					"updated_at": now,
				}).Error; err != nil {
				return err
			}
			action = "disabled"
			if in.Enabled {
				action = "enabled"
				if err = tx.Table("identity.notification_inbox").
					Where("announcement_id = ? AND revision = ? AND inbox_seq IS NULL", id, *r.PublishedRevision).
					Update("cancelled_at", nil).Error; err != nil {
					return err
				}
				if err = projectAnnouncement(tx, id, *r.PublishedRevision, content, now, nil); err != nil {
					return err
				}
			} else if err = cancelFutureAnnouncement(tx, id, *r.PublishedRevision, now); err != nil {
				return err
			}
		}
		r, err = loadAnnouncement(tx, id, false)
		if err != nil {
			return err
		}
		out, err = announcementView(r, now)
		if err != nil {
			return err
		}
		if err = notificationAudit(tx, a, id, in.CommandID, action, out.Version, now); err != nil {
			return err
		}
		return notificationReceipt(tx, a.ID, in.CommandID, fingerprint, out, now)
	})
	return out, err
}

// projectAnnouncement runs only while the announcement row is locked. Mailbox
// rows are locked in account order before sequence allocation, so a read watermark
// cannot overtake an uncommitted earlier arrival.
func projectAnnouncement(tx *gorm.DB, id uuid.UUID, rev int64, c app.AnnouncementContent, now time.Time, target *uuid.UUID) error {
	if !c.Inbox && c.Placement != "inbox" {
		return nil
	}
	applyEligible := func(q *gorm.DB) *gorm.DB {
		q = q.Where("u.status = ? AND NOT u.is_delete AND u.email_verified_at IS NOT NULL", "active")
		if c.Audience == "team" {
			q = q.Where("EXISTS (SELECT 1 FROM workspace.team_member tm JOIN workspace.team t ON t.id = tm.team_id WHERE tm.user_id = u.id AND tm.team_id = ? AND tm.status = 'active' AND t.status = 'active' AND NOT t.governance_blocked)", *c.TeamID)
		}
		if target != nil {
			q = q.Where("u.id = ?", *target)
		}
		return q
	}
	var eligibleIDs []uuid.UUID
	if err := applyEligible(tx.Table(`identity."user" AS u`).Select("u.id")).Scan(&eligibleIDs).Error; err != nil {
		return err
	}
	if len(eligibleIDs) == 0 {
		return nil
	}
	mailboxes := make([]notificationMailboxRecord, len(eligibleIDs))
	for i, uid := range eligibleIDs {
		mailboxes[i] = notificationMailboxRecord{AccountID: uid, DataEpoch: uuid.New()}
	}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).CreateInBatches(&mailboxes, 500).Error; err != nil {
		return err
	}
	var locked []struct {
		AccountID uuid.UUID
		LastSeq   int64
	}
	if err := applyEligible(tx.Table("identity.notification_mailbox AS m").
		Joins(`JOIN identity."user" u ON u.id = m.account_id`).
		Select("m.account_id, m.last_seq")).
		Where("NOT EXISTS (SELECT 1 FROM identity.notification_inbox n WHERE n.account_id = m.account_id AND n.announcement_id = ? AND (n.inbox_seq IS NOT NULL OR n.cancelled_at IS NULL OR n.revision = ?))", id, rev).
		Order("m.account_id").
		Clauses(clause.Locking{Strength: "UPDATE", Table: clause.Table{Name: "m"}}).
		Scan(&locked).Error; err != nil {
		return err
	}
	if len(locked) == 0 {
		return nil
	}
	b, err := json.Marshal(c)
	if err != nil {
		return err
	}
	payload := platformdb.JSONB(b)
	if now.Before(c.StartsAt) {
		rows := make([]notificationInboxRecord, len(locked))
		for i, acct := range locked {
			rows[i] = notificationInboxRecord{
				ID:             uuid.New(),
				AccountID:      acct.AccountID,
				AnnouncementID: &id,
				Revision:       &rev,
				SourceKind:     "announcement",
				Category:       "system",
				Content:        payload,
				OccurredAt:     c.StartsAt,
			}
		}
		return tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "account_id"}, {Name: "announcement_id"}, {Name: "revision"}},
			DoNothing: true,
		}).CreateInBatches(&rows, 500).Error
	}
	accountIDs := make([]uuid.UUID, len(locked))
	rows := make([]notificationInboxRecord, len(locked))
	for i, acct := range locked {
		accountIDs[i] = acct.AccountID
		seq := acct.LastSeq + 1
		rows[i] = notificationInboxRecord{
			ID:             uuid.New(),
			AccountID:      acct.AccountID,
			InboxSeq:       &seq,
			AnnouncementID: &id,
			Revision:       &rev,
			SourceKind:     "announcement",
			Category:       "system",
			Content:        payload,
			OccurredAt:     now,
		}
	}
	if err := tx.Table("identity.notification_mailbox").
		Where("account_id IN ?", accountIDs).
		Updates(map[string]any{
			"last_seq": gorm.Expr("last_seq + 1"),
			"version":  gorm.Expr("version + 1"),
		}).Error; err != nil {
		return err
	}
	return tx.CreateInBatches(&rows, 500).Error
}

func cancelFutureAnnouncement(tx *gorm.DB, id uuid.UUID, revision int64, now time.Time) error {
	return tx.Table("identity.notification_inbox").
		Where("announcement_id = ? AND revision = ? AND inbox_seq IS NULL AND occurred_at > ?", id, revision, now).
		Update("cancelled_at", now).Error
}

// GetAnnouncement rechecks management authority and reads one announcement.
func (s *NotificationStore) GetAnnouncement(ctx context.Context, a app.Principal, id uuid.UUID, clock func() time.Time) (app.Announcement, error) {
	var out app.Announcement
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := notificationActor(tx, a, true, clock); err != nil {
			return err
		}
		r, err := loadAnnouncement(tx, id, false)
		if err != nil {
			return err
		}
		out, err = announcementView(r, clock())
		return err
	})
	return out, err
}

type notificationCursor struct {
	Hash string    `json:"h"`
	At   time.Time `json:"at"`
	ID   uuid.UUID `json:"id"`
	Seq  int64     `json:"seq"`
	AsOf time.Time `json:"as_of"`
}

func notificationPosition(a uuid.UUID, f app.NotificationFilter, now time.Time) (notificationCursor, error) {
	conditions := f
	conditions.Cursor = ""
	hash := notificationHash([]any{a, conditions})
	p := notificationCursor{Hash: hash, AsOf: now}
	if f.Cursor != "" {
		if len(f.Cursor) > 2048 {
			return p, app.ErrInvalidNotification
		}
		b, err := base64.RawURLEncoding.DecodeString(f.Cursor)
		if err != nil || json.Unmarshal(b, &p) != nil || p.Hash != hash || p.AsOf.IsZero() || p.AsOf.After(now.Add(time.Second)) {
			return p, app.ErrInvalidNotification
		}
	}
	return p, nil
}
func encodeNotificationCursor(p notificationCursor) *string {
	b, _ := json.Marshal(p)
	v := base64.RawURLEncoding.EncodeToString(b)
	return &v
}

const announcementStatus = `(CASE WHEN a.published_revision IS NULL THEN 'draft' WHEN NOT a.enabled THEN 'disabled' WHEN NOT coalesce((r.content->>'endless')::boolean,false) AND (r.content->>'ends_at')::timestamptz<=? THEN 'expired' WHEN (r.content->>'starts_at')::timestamptz>? THEN 'scheduled' ELSE 'active' END)`

// ListAnnouncements applies validated conditions before cursor pagination.
func (s *NotificationStore) ListAnnouncements(ctx context.Context, a app.Principal, f app.NotificationFilter, clock func() time.Time) (app.AnnouncementPage, error) {
	out := app.AnnouncementPage{Items: []app.Announcement{}}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := notificationActor(tx, a, true, clock); err != nil {
			return err
		}
		p, err := notificationPosition(a.ID, f, clock())
		if err != nil {
			return err
		}
		q := tx.Table("identity.announcement a").Joins(`LEFT JOIN identity.announcement_revision r ON r.announcement_id=a.id AND r.revision=a.published_revision`).Select("a.id,a.version,a.draft,a.published_revision,r.content AS published,a.enabled,a.created_at,a.updated_at").Where("a.deleted_at IS NULL AND a.updated_at<=?", p.AsOf)
		if f.Search != "" {
			q = q.Where(`a.draft->>'title' ILIKE ?`, "%"+f.Search+"%")
		}
		if f.Placement != "" {
			q = q.Where(`a.draft->>'placement'=?`, f.Placement)
		}
		if f.Audience != "" {
			q = q.Where(`a.draft->>'audience'=?`, f.Audience)
		}
		if f.Status != "" {
			q = q.Where(announcementStatus+`=?`, p.AsOf, p.AsOf, f.Status)
		}
		if f.From != nil {
			q = q.Where(`(a.draft->>'starts_at')::timestamptz>=?`, *f.From)
		}
		if f.To != nil {
			q = q.Where(`(a.draft->>'starts_at')::timestamptz<?`, *f.To)
		}
		if p.ID != uuid.Nil {
			q = q.Where(`(a.updated_at,a.id)<(?,?)`, p.At, p.ID)
		}
		var rows []announcementRow
		if err = q.Order("a.updated_at DESC,a.id DESC").Limit(f.Limit + 1).Find(&rows).Error; err != nil {
			return err
		}
		if len(rows) > f.Limit {
			rows = rows[:f.Limit]
			last := rows[len(rows)-1]
			p.ID = last.ID
			p.At = last.UpdatedAt
			out.NextCursor = encodeNotificationCursor(p)
		}
		for _, r := range rows {
			v, err := announcementView(r, p.AsOf)
			if err != nil {
				return err
			}
			out.Items = append(out.Items, v)
		}
		return nil
	})
	return out, err
}

// AnnouncementAudit reads at most the latest one hundred management records.
func (s *NotificationStore) AnnouncementAudit(ctx context.Context, a app.Principal, id uuid.UUID, clock func() time.Time) (app.NotificationAuditPage, error) {
	out := app.NotificationAuditPage{Items: []app.NotificationAudit{}}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := notificationActor(tx, a, true, clock); err != nil {
			return err
		}
		var count int64
		if err := tx.Table("identity.announcement").Where(clause.Eq{Column: "id", Value: id}).Count(&count).Error; err != nil {
			return err
		}
		if count == 0 {
			return app.ErrNotificationNotFound
		}
		return tx.Table("identity.notification_audit").Select("id", "actor_id", "action", "version", "created_at").
			Where(clause.Eq{Column: "announcement_id", Value: id}).
			Order(clause.OrderByColumn{Column: clause.Column{Name: "created_at"}, Desc: true}).
			Order(clause.OrderByColumn{Column: clause.Column{Name: "id"}, Desc: true}).
			Limit(100).Find(&out.Items).Error
	})
	return out, err
}
