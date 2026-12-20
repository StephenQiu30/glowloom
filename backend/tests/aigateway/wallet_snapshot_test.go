package aigateway_test

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	billing "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

// Opening a canvas starts several authenticated reads alongside the wallet.
// Commit a session change while the first wallet snapshot waits on its row.
func TestCanvasWalletSnapshotRechecksSession(t *testing.T) {
	for _, revoked := range []bool{false, true} {
		name := "activity"
		if revoked {
			name = "revocation"
		}
		t.Run(name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			database, _, _, actor := fixture(t)
			entrypointProject(t, database, actor)
			entrypointSession(t, database, actor)
			runtime := &aigateway.Runtime{DB: database}
			previous, err := runtime.Wallet(ctx, actor, nil, 20)
			require.NoError(t, err)
			require.Len(t, previous.Entries, 1)
			change := database.WithContext(ctx).Begin()
			require.NoError(t, change.Error)
			defer change.Rollback()
			var pid int
			require.NoError(t, change.Raw("SELECT pg_backend_pid()").Scan(&pid).Error)
			query := "UPDATE identity.user_session SET last_active_at=clock_timestamp() WHERE id=?"
			if revoked {
				query = "UPDATE identity.user_session SET revoked_at=clock_timestamp() WHERE id=?"
			}
			require.NoError(t, change.Exec(query, actor.SessionID).Error)
			type result struct {
				wallet billing.WalletView
				err    error
			}
			done := make(chan result, 1)
			go func() {
				wallet, err := runtime.Wallet(ctx, actor, nil, 20)
				done <- result{wallet, err}
			}()
			require.EventuallyWithT(t, func(c *assert.CollectT) {
				var waiting bool
				require.NoError(c, database.WithContext(ctx).Raw("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ?=ANY(pg_blocking_pids(pid)))", pid).Scan(&waiting).Error)
				require.True(c, waiting)
			}, 5*time.Second, 10*time.Millisecond)
			require.NoError(t, change.Commit().Error)
			select {
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			case got := <-done:
				if revoked {
					require.ErrorIs(t, got.err, domain.ErrForbidden)
					require.Empty(t, got.wallet.GeneralCredits)
					require.Empty(t, got.wallet.Entries)
					return
				}
				require.NoError(t, got.err)
				require.Equal(t, previous, got.wallet)
			}
		})
	}
}
