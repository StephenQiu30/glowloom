package postgres

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	pginbox "github.com/StephenQiu30/glowloom-server/backend/internal/infra/inbox/adapter/postgres"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

func syncNotificationMailbox(tx *gorm.DB, a uuid.UUID, now time.Time) error {
	var rows []announcementRow
	if err := announcementQuery(tx).
		Where("(a.enabled AND (r.content->>'starts_at')::timestamptz <= ? AND (coalesce((r.content->>'endless')::boolean, false) OR (r.content->>'ends_at')::timestamptz > ?)) OR EXISTS (SELECT 1 FROM identity.notification_inbox n WHERE n.announcement_id = a.id AND n.account_id = ? AND n.inbox_seq IS NULL AND n.cancelled_at IS NULL AND n.occurred_at <= ?)", now, now, a, now).
		Order("a.id").
		Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "a"}}).
		Find(&rows).Error; err != nil {
		return err
	}
	for _, r := range rows {
		var c app.AnnouncementContent
		if err := json.Unmarshal(r.Published, &c); err != nil {
			return err
		}
		if !r.Enabled || now.Before(c.StartsAt) || (!c.Endless && !now.Before(c.EndsAt)) {
			continue
		}
		if err := projectAnnouncement(tx, r.ID, *r.PublishedRevision, c, now, &a); err != nil {
			return err
		}
	}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&notificationMailboxRecord{
		AccountID: a,
		DataEpoch: uuid.New(),
	}).Error; err != nil {
		return err
	}
	return openScheduledNotifications(tx, a, now)
}

// Future deliveries capture their original audience without consuming a sequence.
// Opening under the mailbox lock preserves read watermarks even after expiry.
func openScheduledNotifications(tx *gorm.DB, account uuid.UUID, now time.Time) error {
	var pending []struct {
		ID      uuid.UUID
		Content platformdb.JSONB
	}
	if err := tx.Table("identity.notification_inbox").Select("id", "content").
		Where(clause.Eq{Column: "account_id", Value: account}).
		Where(clause.Eq{Column: "inbox_seq", Value: nil}).
		Where(clause.Eq{Column: "cancelled_at", Value: nil}).
		Where(clause.Lte{Column: "occurred_at", Value: now}).
		Order(clause.OrderByColumn{Column: clause.Column{Name: "occurred_at"}}).
		Order(clause.OrderByColumn{Column: clause.Column{Name: "id"}}).
		Find(&pending).Error; err != nil {
		return err
	}
	if len(pending) == 0 {
		return nil
	}
	var seq int64
	if err := tx.Table("identity.notification_mailbox").
		Select("last_seq").
		Where("account_id = ?", account).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&seq).Error; err != nil {
		return err
	}
	opened := 0
	for _, row := range pending {
		var content app.AnnouncementContent
		if err := json.Unmarshal(row.Content, &content); err != nil {
			return err
		}
		eligible, err := notificationEligible(content, tx, &app.Principal{ID: account})
		if err != nil {
			return err
		}
		if !eligible {
			if err = tx.Table("identity.notification_inbox").
				Where("id = ? AND inbox_seq IS NULL", row.ID).
				Update("cancelled_at", now).Error; err != nil {
				return err
			}
			continue
		}
		seq++
		if err = tx.Table("identity.notification_inbox").
			Where("id = ? AND inbox_seq IS NULL", row.ID).
			Update("inbox_seq", seq).Error; err != nil {
			return err
		}
		opened++
	}
	if opened == 0 {
		return nil
	}
	return tx.Table("identity.notification_mailbox").
		Where("account_id = ?", account).
		Updates(map[string]any{
			"last_seq": seq,
			"version":  gorm.Expr("version + ?", opened),
		}).Error
}
func mailboxSummary(tx *gorm.DB, a uuid.UUID) (app.NotificationSummary, error) {
	var out app.NotificationSummary
	err := tx.Table("identity.notification_mailbox AS m").
		Select("m.data_epoch, m.version AS mailbox_version, m.last_seq AS max_inbox_seq, (SELECT count(*) FROM identity.notification_inbox n WHERE n.account_id = m.account_id AND n.read_at IS NULL AND n.inbox_seq IS NOT NULL) AS unread_count").
		Where("account_id = ?", a).
		Scan(&out).Error
	return out, err
}

// Summary backfills active announcements and reads the current mailbox watermark.
func (s *NotificationStore) Summary(ctx context.Context, a app.Principal, clock func() time.Time) (app.NotificationSummary, error) {
	var out app.NotificationSummary
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := notificationActor(tx, a, false, clock); err != nil {
			return err
		}
		if err := syncNotificationMailbox(tx, a.ID, clock()); err != nil {
			return err
		}
		var err error
		out, err = mailboxSummary(tx, a.ID)
		return err
	})
	return out, err
}

type inboxRow struct {
	ID             uuid.UUID
	InboxSeq       int64
	AnnouncementID *uuid.UUID
	Revision       *int64
	SourceKind     string
	SourceID       *uuid.UUID
	Category       string
	Content        platformdb.JSONB
	ReadAt         *time.Time
	OccurredAt     time.Time
	Enabled        bool
}

func inboxView(r inboxRow, now time.Time) (app.InboxNotification, error) {
	var c struct {
		app.AnnouncementContent
		Status string `json:"status"`
	}
	err := json.Unmarshal(r.Content, &c)
	status := "active"
	switch {
	case r.SourceKind == "operation":
		status = c.Status
	case !r.Enabled:
		status = "disabled"
	case !c.Endless && !now.Before(c.EndsAt):
		status = "expired"
	}
	return app.InboxNotification{ID: r.ID, InboxSeq: r.InboxSeq, AnnouncementID: r.AnnouncementID, Revision: r.Revision, SourceKind: r.SourceKind, SourceID: r.SourceID, Category: r.Category, Title: c.Title, Body: c.Body, ActionPath: c.ActionPath, Read: r.ReadAt != nil, OccurredAt: r.OccurredAt, Status: status}, err
}

func deliveredInboxQuery(tx *gorm.DB, account uuid.UUID) *gorm.DB {
	return tx.Table("identity.notification_inbox n").
		Joins("LEFT JOIN identity.announcement a ON a.id=n.announcement_id").
		Select("n.*,coalesce(a.enabled,false) AS enabled").
		Where(clause.Eq{Column: clause.Column{Table: "n", Name: "account_id"}, Value: account}).
		Where(clause.Neq{Column: clause.Column{Table: "n", Name: "inbox_seq"}, Value: nil})
}

// ListNotifications reads only the authenticated account after current-announcement backfill.
func (s *NotificationStore) ListNotifications(ctx context.Context, a app.Principal, f app.NotificationFilter, clock func() time.Time) (app.NotificationPage, error) {
	out := app.NotificationPage{Items: []app.InboxNotification{}}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := notificationActor(tx, a, false, clock); err != nil {
			return err
		}
		if err := syncNotificationMailbox(tx, a.ID, clock()); err != nil {
			return err
		}
		p, err := notificationPosition(a.ID, f, clock())
		if err != nil {
			return err
		}
		q := deliveredInboxQuery(tx, a.ID).Where(clause.Lte{Column: clause.Column{Table: "n", Name: "occurred_at"}, Value: p.AsOf})
		switch f.Category {
		case "interaction":
			q = q.Where("n.category=?", "collaboration")
		case "official":
			q = q.Where("n.category IN ?", []string{"system", "task", "account"})
		case "":
		default:
			q = q.Where("n.category=?", f.Category)
		}
		if f.UnreadOnly {
			q = q.Where("n.read_at IS NULL")
		}
		if f.From != nil {
			q = q.Where("n.occurred_at>=?", *f.From)
		}
		if f.To != nil {
			q = q.Where("n.occurred_at<?", *f.To)
		}
		if p.Seq > 0 {
			q = q.Where("n.inbox_seq<?", p.Seq)
		}
		var rows []inboxRow
		if err = q.Order("n.inbox_seq DESC").Limit(f.Limit + 1).Find(&rows).Error; err != nil {
			return err
		}
		if len(rows) > f.Limit {
			rows = rows[:f.Limit]
			p.Seq = rows[len(rows)-1].InboxSeq
			out.NextCursor = encodeNotificationCursor(p)
		}
		for _, r := range rows {
			v, err := inboxView(r, clock())
			if err != nil {
				return err
			}
			out.Items = append(out.Items, v)
		}
		out.NotificationSummary, err = mailboxSummary(tx, a.ID)
		return err
	})
	return out, err
}

// GetNotification reads only an already-delivered account-owned snapshot.
func (s *NotificationStore) GetNotification(ctx context.Context, a app.Principal, id uuid.UUID, clock func() time.Time) (app.InboxNotification, error) {
	var out app.InboxNotification
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := notificationActor(tx, a, false, clock); err != nil {
			return err
		}
		if err := syncNotificationMailbox(tx, a.ID, clock()); err != nil {
			return err
		}
		var r inboxRow
		res := deliveredInboxQuery(tx, a.ID).
			Where(clause.Eq{Column: clause.Column{Table: "n", Name: "id"}, Value: id}).Find(&r)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return app.ErrNotificationNotFound
		}
		var err error
		out, err = inboxView(r, clock())
		return err
	})
	return out, err
}

// ProjectTaskNotification commits the event marker, immutable safe snapshot and
// mailbox sequence in one transaction; the source event identifies its recipient.
func (s *NotificationStore) ProjectTaskNotification(ctx context.Context, in app.TaskNotificationInput) error {
	_, err := pginbox.NewStore(s.db).ProcessOnce(ctx, "identity.notification.operation:"+in.RecipientID.String(), in.EventID.String(), func(_ context.Context, tx *gorm.DB) error {
		var recipient struct{ ID uuid.UUID }
		result := tx.Table(`identity."user"`).
			Select("id").
			Where("id = ? AND status = ? AND NOT is_delete AND email_verified_at IS NOT NULL", in.RecipientID, "active").
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&recipient)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return nil
		}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&notificationMailboxRecord{
			AccountID: in.RecipientID,
			DataEpoch: uuid.New(),
		}).Error; err != nil {
			return err
		}
		var seq int64
		if err := tx.Table("identity.notification_mailbox").
			Select("last_seq").
			Where("account_id = ?", in.RecipientID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&seq).Error; err != nil {
			return err
		}
		var existsCount int64
		if err := tx.Table("identity.notification_inbox").
			Where("account_id = ? AND source_event_id = ?", in.RecipientID, in.EventID).
			Limit(1).
			Count(&existsCount).Error; err != nil {
			return err
		}
		if existsCount > 0 {
			return nil
		}
		seq++
		if err := tx.Table("identity.notification_mailbox").
			Where("account_id = ?", in.RecipientID).
			Updates(map[string]any{
				"last_seq": seq,
				"version":  gorm.Expr("version + 1"),
			}).Error; err != nil {
			return err
		}
		title, body := "任务已完成", "生成任务已完成，可前往资产查看。"
		if in.Status == "failed" {
			title, body = "任务失败", "生成任务未能完成，可前往资产查看记录。"
		}
		content, err := json.Marshal(struct {
			Title      string `json:"title"`
			Body       string `json:"body"`
			ActionPath string `json:"action_path"`
			Status     string `json:"status"`
		}{title, body, "/assets?view=history", in.Status})
		if err != nil {
			return err
		}
		return tx.Create(&notificationInboxRecord{
			ID:            uuid.New(),
			AccountID:     in.RecipientID,
			InboxSeq:      &seq,
			SourceKind:    "operation",
			SourceID:      &in.OperationID,
			SourceEventID: &in.EventID,
			Category:      "task",
			Content:       platformdb.JSONB(content),
			OccurredAt:    in.OccurredAt,
		}).Error
	})
	return err
}

// ReadNotification serializes watermark reads with concurrent mailbox arrivals.
func (s *NotificationStore) ReadNotification(ctx context.Context, a app.Principal, id uuid.UUID, in app.ReadAllNotificationsInput, clock func() time.Time) (app.NotificationSummary, error) {
	var out app.NotificationSummary
	fingerprint := notificationHash([]any{"read", id, in})
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := notificationActor(tx, a, false, clock); err != nil {
			return err
		}
		if err := syncNotificationMailbox(tx, a.ID, clock()); err != nil {
			return err
		}
		if ok, err := notificationReplay(tx, a.ID, in.CommandID, fingerprint, &out); ok || err != nil {
			if err != nil {
				return err
			}
			out, err = mailboxSummary(tx, a.ID)
			return err
		}
		var m struct {
			DataEpoch uuid.UUID
			LastSeq   int64
		}
		if err := tx.Table("identity.notification_mailbox").
			Select("data_epoch, last_seq").
			Where("account_id = ?", a.ID).
			Clauses(clause.Locking{Strength: "UPDATE"}).
			Scan(&m).Error; err != nil {
			return err
		}
		q := tx.Table("identity.notification_inbox").Where("account_id=? AND read_at IS NULL AND inbox_seq IS NOT NULL", a.ID)
		if id != uuid.Nil {
			var count int64
			if err := tx.Table("identity.notification_inbox").Where("account_id=? AND id=? AND inbox_seq IS NOT NULL", a.ID, id).Count(&count).Error; err != nil {
				return err
			}
			if count != 1 {
				return app.ErrNotificationNotFound
			}
			q = q.Where("id=?", id)
		} else {
			if m.DataEpoch != in.DataEpoch || in.ThroughSeq > m.LastSeq {
				return app.ErrNotificationConflict
			}
			q = q.Where("inbox_seq<=?", in.ThroughSeq)
		}
		r := q.Update("read_at", clock())
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected > 0 {
			if err := tx.Table("identity.notification_mailbox").
				Where("account_id = ?", a.ID).
				Update("version", gorm.Expr("version + 1")).Error; err != nil {
				return err
			}
		}
		var err error
		out, err = mailboxSummary(tx, a.ID)
		if err != nil {
			return err
		}
		return notificationReceipt(tx, a.ID, in.CommandID, fingerprint, out, clock())
	})
	return out, err
}
