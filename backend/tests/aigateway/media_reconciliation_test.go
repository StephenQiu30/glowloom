package aigateway_test

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
)

func (f *releaseFixture) videoQuote(t *testing.T) domain.Call {
	t.Helper()
	ctx := t.Context()
	m := f.publishMedia(ctx, t)
	require.NoError(t, f.store.Grant(ctx, f.actor.ScopeID, "initial", 70))
	project := entrypointProject(t, f.db, f.actor)
	raw, err := json.Marshal(domain.MediaInput{Model: f.name, Capability: m.Capability, Mode: "text2video", OutputCount: 1, Prompt: "local proof",
		Params: map[string]any{"duration": 5, "resolution": "720p", "ratio": "16:9"}})
	require.NoError(t, err)
	c, err := application.Prepare(m, f.actor.ID, f.actor.ScopeID, project, uuid.Nil, uuid.NewString(), "creation", raw)
	require.NoError(t, err)
	_, err = f.store.Admit(ctx, c)
	require.ErrorIs(t, err, domain.ErrConflict, "a project release may not skip confirmation")
	q, err := f.store.Quote(ctx, c)
	require.NoError(t, err)
	return q.Call
}

func TestMediaReleaseRechecksAuthorityBeforeDebit(t *testing.T) {
	for _, tc := range []string{"retired", "replaced", "mode", "credential", "quoted-cap"} {
		t.Run(tc, func(t *testing.T) {
			ctx := t.Context()
			f := mediaReviews(t, seedance20, "text2video")
			c := f.videoQuote(t)
			switch tc {
			case "retired":
				require.NoError(t, f.db.Exec("UPDATE ai.logical_model SET enabled=false WHERE id=?", c.Model.ID).Error)
			case "replaced":
				f.cmd.PreviousID = f.release
				_, err := f.store.PublishModelRelease(ctx, f.cmd)
				require.NoError(t, err)
			case "mode":
				c.Model.Modes = append(c.Model.Modes, "omni_reference")
			case "credential":
				require.NoError(t, f.db.Exec(`UPDATE ai.channel_credential SET state='draining' WHERE id=(SELECT credential_id FROM ai.model_release WHERE id=?)`, f.release).Error)
			case "quoted-cap":
				c.Model.Release.MaxSupplementCredits++
			}
			_, err := f.store.Admit(ctx, c)
			require.Error(t, err)
			bal, err := f.store.Wallet(ctx, c.Scope)
			require.NoError(t, err)
			require.Zero(t, bal["held"])
			require.EqualValues(t, 70, bal["available"])
		})
	}
}

func TestMediaReleaseReconcilesMissingUsageWithOriginalEvidence(t *testing.T) {
	for _, tc := range []string{"uncharged", "late-invoice", "failed-invoice", "failed-zero"} {
		t.Run(tc, func(t *testing.T) {
			ctx := t.Context()
			f := mediaReviews(t, seedance20, "text2video")
			c := f.videoQuote(t)
			d, err := f.store.Admit(ctx, c)
			require.NoError(t, err)
			require.True(t, d.Send)
			ticket := domain.Receipt{AgentDispatchID: c.ID.String(), AgentAttemptID: d.Attempt.String(), Pending: true, UpstreamID: "receipt-one", Body: json.RawMessage(`{}`)}
			_, err = f.store.SavePending(ctx, d, ticket)
			require.NoError(t, err)
			failed := tc == "failed-invoice" || tc == "failed-zero"
			result := operation.GenerationResult{TaskID: ticket.UpstreamID, State: operation.ProviderTaskSucceeded, Outcome: operation.ProviderOutcomeCompleted, Usage: json.RawMessage(`{"total_tokens":123456}`), URLs: []string{"https://fixture.tos-cn-beijing.volces.com/output.mp4"}}
			if failed {
				result.State = operation.ProviderTaskFailed
				result.URLs = nil
			}
			ticket.Body, err = json.Marshal(result)
			require.NoError(t, err)
			ticket.DeliveryFailed, ticket.Pending = failed, false
			ticket.Usage = domain.Usage{VideoResolution: "720p", Output: 108000}
			ticket.PurchaseMicros = 4968000
			require.ErrorIs(t, f.store.SaveReceipt(ctx, c.ID, d.Attempt, ticket), domain.ErrUnknown, "estimates cannot become billable facts")
			ticket.PurchasePending, ticket.Usage, ticket.PurchaseMicros = true, domain.Usage{}, 0
			require.NoError(t, f.store.SaveReceipt(ctx, c.ID, d.Attempt, ticket))
			before, err := f.store.Settle(ctx, c.ID)
			require.NoError(t, err)
			require.Zero(t, before.Charged)
			if failed {
				require.Equal(t, "released", before.State)
				require.EqualValues(t, 50, before.Released)
			} else {
				require.Equal(t, "unknown", before.State)
				require.Zero(t, before.Released)
			}
			zero := tc == "uncharged" || tc == "failed-zero"
			proof := pg.Reconciliation{Request: c.ID, Attempt: d.Attempt, Reference: "another-task", Reason: "original supplier invoice", NotCharged: zero}
			if !zero {
				proof.Usage = &domain.Usage{Output: 110000}
			}
			_, err = f.store.Reconcile(ctx, proof)
			require.ErrorIs(t, err, domain.ErrConflict)
			proof.Reference = ticket.UpstreamID
			if !zero {
				mixed := proof
				mixed.Usage = &domain.Usage{Output: 110000, Characters: 45}
				_, err = f.store.Reconcile(ctx, mixed)
				require.ErrorIs(t, err, domain.ErrInvalid, "a video invoice cannot include speech units")
			}
			for range 2 {
				after, err := f.store.Reconcile(ctx, proof)
				require.NoError(t, err)
				require.NotNil(t, after.Receipt)
				require.False(t, after.Receipt.PurchasePending)
				require.Zero(t, after.Charged)
				if zero || failed {
					require.Equal(t, "released", after.State)
					require.EqualValues(t, 50, after.Released)
				} else {
					require.Equal(t, "received", after.State, "awaiting verified delivery")
					require.Zero(t, after.Released)
				}
				if zero {
					require.Zero(t, after.Receipt.PurchaseMicros)
				} else {
					require.EqualValues(t, 5060000, after.Receipt.PurchaseMicros)
				}
			}
			proof.Reason = "different statement"
			_, err = f.store.Reconcile(ctx, proof)
			require.ErrorIs(t, err, domain.ErrConflict)
			var released, sales int
			require.NoError(t, f.db.Raw("SELECT count(*) FROM ai.money_event WHERE request_id=? AND kind='release'", c.ID).Row().Scan(&released))
			require.NoError(t, f.db.Raw("SELECT count(*) FROM ai.charge_line WHERE attempt_id=? AND side='sale'", d.Attempt).Row().Scan(&sales))
			if failed || zero {
				require.Equal(t, 1, released)
				require.Zero(t, sales)
			} else {
				require.Zero(t, released)
				require.Equal(t, 1, sales)
			}
			f.checkLedger(t)
		})
	}
}

func TestMediaReleaseProjectBudgetIncludesInFlightHolds(t *testing.T) {
	f := mediaReviews(t, seedance20, "text2video")
	ctx := t.Context()
	c := f.videoQuote(t)
	d, err := f.store.Admit(ctx, c)
	require.NoError(t, err)
	require.True(t, d.Send)
	// A budget added after dispatch must not lose this request's frozen
	// credits or allow another order to spend them.
	require.ErrorIs(t, f.store.SetBudget(ctx, c.Scope, c.Project, 49), domain.ErrBudget)
	require.NoError(t, f.store.SetBudget(ctx, c.Scope, c.Project, 51))
	check := func(want int64) {
		t.Helper()
		var held, spent int64
		require.NoError(t, f.db.Raw("SELECT held, spent FROM ai.budget WHERE scope_id=? AND id=?", c.Scope, c.Project).Row().Scan(&held, &spent))
		require.Equal(t, want, held)
		require.Zero(t, spent)
	}
	check(50)
	require.NoError(t, f.store.SetBudget(ctx, c.Scope, c.Project, 50))
	check(50)
	_, err = f.store.ReleaseNotSent(ctx, d, application.ErrNotSent)
	require.NoError(t, err)
	check(0)
	require.NoError(t, f.store.SetBudget(ctx, c.Scope, c.Project, 0))
}
