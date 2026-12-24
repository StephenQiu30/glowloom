package postgres

import (
	"context"
	"database/sql"
	"math/big"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// CreditHeatmapDay holds one Shanghai calendar day of platform credit consumption and issuance.
type CreditHeatmapDay struct {
	Day       string `json:"day" binding:"required"`
	Spent     string `json:"spent" binding:"required"`
	Frozen    string `json:"frozen" binding:"required"`
	Released  string `json:"released" binding:"required"`
	Granted   string `json:"granted" binding:"required"`
	Purchased string `json:"purchased" binding:"required"`
	Events    int64  `json:"events" binding:"required"`
}

// CreditHeatmapSlot aggregates consumption by Shanghai weekday (0=Mon..6=Sun) and hour (0..23).
type CreditHeatmapSlot struct {
	Weekday int    `json:"weekday" binding:"required"`
	Hour    int    `json:"hour" binding:"required"`
	Spent   string `json:"spent" binding:"required"`
	Events  int64  `json:"events" binding:"required"`
}

// CreditHeatmapReport returns annual daily calendar heatmap and weekday-by-hour activity matrix.
type CreditHeatmapReport struct {
	Finance        bool                `json:"finance" binding:"required"`
	AsOf           time.Time           `json:"as_of" binding:"required"`
	Today          string              `json:"today" binding:"required"`
	Year           int                 `json:"year" binding:"required"`
	FirstYear      int                 `json:"first_year" binding:"required"`
	TotalSpent     string              `json:"total_spent" binding:"required"`
	TotalGranted   string              `json:"total_granted" binding:"required"`
	TotalPurchased string              `json:"total_purchased" binding:"required"`
	PeakDay        string              `json:"peak_day" binding:"required"`
	PeakDaySpent   string              `json:"peak_day_spent" binding:"required"`
	ActiveDays     int                 `json:"active_days" binding:"required"`
	TotalEvents    int64               `json:"total_events" binding:"required"`
	Days           []CreditHeatmapDay  `json:"days" binding:"required" gorm:"-"`
	HourlyMatrix   []CreditHeatmapSlot `json:"hourly_matrix" binding:"required" gorm:"-"`
}

// CreditHeatmap reads a calendar year of credit consumption heatmap and hour-of-week distribution.
func (s *Store) CreditHeatmap(ctx context.Context, year int, scope *uuid.UUID) (CreditHeatmapReport, error) {
	out := CreditHeatmapReport{
		TotalSpent:     "0",
		TotalGranted:   "0",
		TotalPurchased: "0",
		PeakDaySpent:   "0",
		Days:           []CreditHeatmapDay{},
		HourlyMatrix:   []CreditHeatmapSlot{},
	}
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		finance, err := s.creditFinanceAccess(ctx, tx, scope)
		if err != nil {
			return err
		}
		var todayStr string
		if err := tx.Table("(SELECT 1) AS _").
			Select("transaction_timestamp(), to_char(transaction_timestamp() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')").
			Row().Scan(&out.AsOf, &todayStr); err != nil {
			return err
		}
		out.Today = todayStr
		loc, err := time.LoadLocation("Asia/Shanghai")
		if err != nil {
			return err
		}
		todayDate, err := time.ParseInLocation("2006-01-02", todayStr, loc)
		if err != nil {
			return err
		}
		currentYear := todayDate.Year()
		if year == 0 {
			year = currentYear
		}
		if year < 2024 || year > currentYear {
			return domain.ErrInvalid
		}
		out.Year = year
		out.FirstYear = currentYear
		out.Finance = finance

		var firstYear int
		if err := tx.Table("ai.credit_activity").
			Select("LEAST(?, COALESCE(MIN(EXTRACT(YEAR FROM (created_at AT TIME ZONE 'Asia/Shanghai'))::int), ?))", currentYear, currentYear).
			Where("?::uuid IS NULL OR scope_id = ?", scope, scope).
			Row().Scan(&firstYear); err != nil {
			return err
		}
		if firstYear < 2024 {
			firstYear = 2024
		}
		out.FirstYear = firstYear

		startDay := time.Date(year, 1, 1, 0, 0, 0, 0, loc)
		endDay := time.Date(year, 12, 31, 0, 0, 0, 0, loc)
		if year == currentYear && todayDate.Before(endDay) {
			endDay = todayDate
		}
		windowEnd := endDay.AddDate(0, 0, 1)

		paidSub := tx.Table("billing.wallet_entry AS e").
			Select("(e.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day, trim_scale(sum(e.amount_micros) * (1::numeric / ?::numeric)) AS purchased", billing.MicrosPerCredit).
			Joins("JOIN billing.wallet_lot l ON l.id = e.lot_id").
			Where("e.kind = ? AND l.source_kind = ? AND (?::uuid IS NULL OR e.scope_id = ?) AND e.created_at >= ? AND e.created_at < ?",
				"issue", "paid", scope, scope, startDay, windowEnd).
			Group("day")
		dailySub := tx.Table("ai.credit_activity AS e").
			Select(`(e.created_at AT TIME ZONE 'Asia/Shanghai')::date AS day,
				sum(e.spent_delta) FILTER(WHERE e.kind='settle') AS spent,
				sum(e.held_delta) FILTER(WHERE e.kind='freeze') AS frozen,
				sum(e.available_delta) FILTER(WHERE e.kind='release') AS released,
				sum(e.available_delta) FILTER(WHERE e.kind='grant') AS granted,
				count(*) FILTER(WHERE e.kind='settle') AS events`).
			Where("e.created_at >= ? AND e.created_at < ? AND (?::uuid IS NULL OR e.scope_id = ?)",
				startDay, windowEnd, scope, scope).
			Group("day")
		if err := tx.Table("generate_series(?::date, ?::date, interval '1 day') AS d(day)",
			startDay.Format("2006-01-02"), endDay.Format("2006-01-02")).
			Select(`to_char(d.day, 'YYYY-MM-DD') AS day,
				coalesce(daily.spent, 0)::text AS spent,
				coalesce(daily.frozen, 0)::text AS frozen,
				coalesce(daily.released, 0)::text AS released,
				coalesce(daily.granted, 0)::text AS granted,
				coalesce(paid.purchased, 0)::text AS purchased,
				coalesce(daily.events, 0) AS events`).
			Joins("LEFT JOIN (?) AS daily ON daily.day = d.day", dailySub).
			Joins("LEFT JOIN (?) AS paid ON paid.day = d.day", paidSub).
			Order("d.day").
			Scan(&out.Days).Error; err != nil {
			return err
		}

		if err := tx.Table("ai.credit_activity AS e").
			Select(`(EXTRACT(ISODOW FROM (e.created_at AT TIME ZONE 'Asia/Shanghai'))::int - 1) AS weekday,
				EXTRACT(HOUR FROM (e.created_at AT TIME ZONE 'Asia/Shanghai'))::int AS hour,
				coalesce(sum(e.spent_delta), 0)::text AS spent,
				count(*) AS events`).
			Where("e.kind = ? AND e.created_at >= ? AND e.created_at < ? AND (?::uuid IS NULL OR e.scope_id = ?)",
				"settle", startDay, windowEnd, scope, scope).
			Group("weekday, hour").
			Order("weekday, hour").
			Scan(&out.HourlyMatrix).Error; err != nil {
			return err
		}

		totalSpent := new(big.Int)
		totalGranted := new(big.Int)
		totalPurchased := new(big.Rat)
		peakSpent := big.NewInt(-1)
		for _, d := range out.Days {
			if spentVal, ok := new(big.Int).SetString(d.Spent, 10); ok {
				totalSpent.Add(totalSpent, spentVal)
				if spentVal.Sign() > 0 {
					out.ActiveDays++
				}
				if spentVal.Cmp(peakSpent) > 0 {
					peakSpent.Set(spentVal)
					out.PeakDay = d.Day
					out.PeakDaySpent = d.Spent
				}
			}
			if grantedVal, ok := new(big.Int).SetString(d.Granted, 10); ok {
				totalGranted.Add(totalGranted, grantedVal)
			}
			if purchasedRat, ok := new(big.Rat).SetString(d.Purchased); ok {
				totalPurchased.Add(totalPurchased, purchasedRat)
			}
			out.TotalEvents += d.Events
		}
		out.TotalSpent = totalSpent.String()
		out.TotalGranted = totalGranted.String()
		// The paid ledger stores integer micros and each credit has five decimal places of precision.
		out.TotalPurchased = strings.TrimRight(strings.TrimRight(totalPurchased.FloatString(5), "0"), ".")
		if peakSpent.Sign() < 0 {
			out.PeakDay = ""
			out.PeakDaySpent = "0"
		}
		return nil
	}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
	return out, err
}
