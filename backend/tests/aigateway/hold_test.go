package aigateway_test

import (
	"math"
	"testing"

	"github.com/stretchr/testify/require"

	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func TestCaptureUsesOnlyTheOriginalAuthorization(t *testing.T) {
	t.Run("wallet rounding and overflow", func(t *testing.T) {
		const credit = billing.MicrosPerCredit
		const maximum = math.MaxInt64 / credit
		for _, sale := range []int64{-1, 0, 1, credit - 1, credit, credit + 1, maximum * credit, maximum*credit + 1, math.MaxInt64} {
			micros, err := billing.WholeCreditMicros(sale)
			got, captureErr := domain.Capture(maximum, maximum, sale)
			if err != nil {
				require.ErrorIs(t, captureErr, domain.ErrInvalid)
				continue
			}
			require.NoError(t, captureErr)
			require.Equal(t, micros, got.Charged*credit)
			require.Equal(t, maximum, got.Charged+got.Released)
		}
	})

	for _, tc := range []struct {
		name                                                    string
		held, cap, sale, due, charged, extra, released, overage int64
	}{
		{"partial", 87, 100, 8500000, 85, 85, 0, 2, 0},
		{"round once", 87, 100, 8600001, 87, 87, 0, 0, 0},
		{"authorized extra", 87, 100, 9360000, 94, 94, 7, 0, 0},
		{"hard cap", 87, 87, 9360000, 94, 87, 0, 0, 7},
		{"limited extra", 87, 90, 9360000, 94, 90, 3, 0, 4},
		{"free", 0, 0, 0, 0, 0, 0, 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := domain.Capture(tc.held, tc.cap, tc.sale)
			require.NoError(t, err)
			require.Equal(t, domain.CaptureAmounts{Due: tc.due, Charged: tc.charged, Extra: tc.extra, Released: tc.released, Overage: tc.overage}, got)
			require.Equal(t, tc.held+got.Extra, got.Charged+got.Released)
			require.Equal(t, got.Due, got.Charged+got.Overage)
		})
	}
	for _, in := range [][3]int64{{1, 0, 1}, {-1, 1, 1}, {1, 1, -1}, {1, 92233720368548, 1}} {
		_, err := domain.Capture(in[0], in[1], in[2])
		require.ErrorIs(t, err, domain.ErrInvalid)
	}
}

// Verify the persisted ledger independently of the quote and capture code. Use
// the attempt's original tariff, and consult a later statement only when the
// immutable receipt explicitly left the supplier's charge outstanding.
func (f *releaseFixture) checkLedger(t *testing.T) {
	t.Helper()
	var orders, matched int
	err := f.db.Raw(`WITH orders AS (
 SELECT id,state FROM ai.request WHERE scope_id=? AND release_id=?
), movements AS (
 SELECT e.request_id, sum(e.held_delta) AS held, sum(e.spent_delta) AS spent,
   sum(e.available_delta) AS available, count(*) FILTER (WHERE e.kind='settle') AS captures,
   sum(-e.available_delta) FILTER (WHERE e.kind='freeze') AS frozen,
   coalesce(sum(e.available_delta) FILTER (WHERE e.kind='release'),0) AS released
 FROM ai.money_event e JOIN orders r ON r.id=e.request_id
 WHERE e.kind IN ('freeze','settle','release') GROUP BY e.request_id
), invoices AS (
 SELECT a.request_id,
   CASE WHEN a.receipt->>'purchase_pending'='true' THEN (x.evidence->>'purchase_micros')::bigint
     ELSE (a.receipt->>'purchase_micros')::bigint END AS supplier,
   ceil(sum(l.raw_amount*v.fx*v.multiplier*v.discount*1000000) FILTER (WHERE l.side='purchase')) AS purchase,
   ceil(sum(l.raw_amount*v.fx*v.multiplier*v.discount*1000000) FILTER (WHERE l.side='sale')) AS sale
 FROM ai.attempt a JOIN orders r ON r.id=a.request_id
 LEFT JOIN ai.reconciliation x ON x.attempt_id=a.id AND x.request_id=a.request_id
 LEFT JOIN ai.charge_line l ON l.attempt_id=a.id
 LEFT JOIN ai.tariff_version v ON v.id=l.tariff_version_id AND v.side=l.side
 WHERE a.receipt IS NOT NULL GROUP BY a.id,x.evidence
)
SELECT count(*),count(*) FILTER (WHERE
 h.authorized=q.max_credits AND h.charged<=h.authorized AND h.closed=(r.state IN ('settled','released'))
 AND m.captures=(r.state='settled')::int AND m.spent=h.charged AND m.frozen=h.amount+h.extra_charged
 AND m.released=h.released AND m.held=CASE WHEN h.closed THEN 0 ELSE h.amount END
 AND m.available=CASE WHEN h.closed THEN -h.charged ELSE -h.amount END
 AND nullif(i.supplier,0) IS NOT DISTINCT FROM i.purchase
 AND (r.state<>'settled' OR (h.sale_micros=i.sale AND ceil(i.sale/100000)=h.charged+h.overage))
 AND (r.state<>'released' OR i.sale IS NULL))
 FROM orders r LEFT JOIN ai.hold h ON h.request_id=r.id
 LEFT JOIN ai.quote_snapshot q ON q.request_id=r.id
 LEFT JOIN movements m ON m.request_id=r.id LEFT JOIN invoices i ON i.request_id=r.id`,
		f.actor.ScopeID, f.release).Row().Scan(&orders, &matched)
	require.NoError(t, err)
	require.Positive(t, orders)
	require.Equal(t, orders, matched, "release %s: ledger, raw receipt and original tariff must reconcile", f.release)
}
