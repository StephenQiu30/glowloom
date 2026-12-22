package identity_test

import (
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

func TestSessionDirectoryOwnership(t *testing.T) {
	tx := existingIdentityTransaction(t)
	now := time.Now().UTC()
	auth, a := verifiedTestActor(t, tx, "device-a@example.invalid", now)
	_, b := verifiedTestActor(t, tx, "device-b@example.invalid", now)
	second, err := auth.Login(t.Context(), "device-a@example.invalid", "long password for tests", false)
	if err != nil {
		t.Fatal(err)
	}
	sessions := identity.NewSessionDirectory(pgidentity.NewSessionDirectoryStore(tx), func() time.Time { return now })
	items, err := sessions.List(t.Context(), a)
	if err != nil || len(items) != 2 {
		t.Fatal("session directory lost devices")
	}
	current := 0
	for _, item := range items {
		if item.Current {
			current++
		}
	}
	if current != 1 {
		t.Fatal("current session not identified")
	}
	if err := sessions.Revoke(t.Context(), a, b.SessionID); !errors.Is(err, identity.ErrSessionInvalid) {
		t.Fatal("cross-user revocation accepted")
	}
	if err := sessions.Revoke(t.Context(), a, second.Session.ID); err != nil {
		t.Fatal(err)
	}
	if err := sessions.Revoke(t.Context(), a, second.Session.ID); err != nil {
		t.Fatal("revocation not idempotent")
	}
	if _, err := auth.Current(t.Context(), second.Token); !errors.Is(err, identity.ErrSessionInvalid) {
		t.Fatal("revoked device still authenticated")
	}
	if err := sessions.RevokeOthers(t.Context(), a); err != nil {
		t.Fatal(err)
	}
	items, err = sessions.List(t.Context(), a)
	if err != nil || len(items) != 1 || !items[0].Current {
		t.Fatal("current device was revoked")
	}
	if items, err := sessions.List(t.Context(), b); err != nil || len(items) != 1 {
		t.Fatal("other account affected by revoke-others")
	}
}

// The deployed monolith cannot read identity's encrypted coordination records.
func TestSessionDirectoryRuntimeRole(t *testing.T) {
	tx := existingIdentityTransaction(t)
	now := time.Now().UTC()
	const email = "sessions-runtime@example.invalid"
	auth, actor := verifiedTestActor(t, tx, email, now)
	activation, err := auth.Login(t.Context(), email, "long password for tests", false)
	require.NoError(t, err)
	replacement, err := auth.Login(t.Context(), email, "long password for tests", false)
	require.NoError(t, err)
	require.NoError(t, tx.Exec(`INSERT INTO identity.session_activation
		(request_id,account_id,session_id,coordination_id,input_digest,response_key_id,response_ciphertext,accepted_at)
		VALUES (gen_random_uuid(),?,?,gen_random_uuid(),?,'test',?,?)`,
		actor.ID, activation.Session.ID, make([]byte, 32), []byte{1}, now).Error)
	require.NoError(t, tx.Exec(`INSERT INTO identity.account_qualification_change
		(request_id,actor_id,actor_session_id,target_id,action,input_digest,proof_digest,candidate,
		 close_coordination_id,close_expected_epoch,replacement_session_id,replacement_coordination_id,
		 response_key_id,response_ciphertext,accepted_at)
		VALUES (gen_random_uuid(),?,?,?,'password_change',?,?,'{}',gen_random_uuid(),1,?,gen_random_uuid(),'test',?,?)`,
		actor.ID, actor.SessionID, actor.ID, make([]byte, 32), make([]byte, 32), replacement.Session.ID, []byte{1}, now).Error)
	require.NoError(t, tx.Exec("SET LOCAL ROLE glowloom_app").Error)
	var canReadSecrets bool
	require.NoError(t, tx.Raw(`SELECT has_column_privilege('identity.session_activation','response_ciphertext','SELECT')
		OR has_column_privilege('identity.account_qualification_change','response_ciphertext','SELECT')`).Row().Scan(&canReadSecrets))
	require.False(t, canReadSecrets)
	sessions := identity.NewSessionDirectory(pgidentity.NewSessionDirectoryStore(tx), func() time.Time { return now })
	items, err := sessions.List(t.Context(), actor)
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.True(t, items[0].Current)
	require.Equal(t, actor.SessionID, items[0].ID)

	require.NoError(t, tx.Exec("SET LOCAL ROLE glowloom_identity").Error)
	require.NoError(t, tx.Exec("UPDATE identity.session_activation SET completed_at=? WHERE session_id=?", now, activation.Session.ID).Error)
	require.NoError(t, tx.Exec("UPDATE identity.account_qualification_change SET outcome='accepted', completed_at=? WHERE replacement_session_id=?", now, replacement.Session.ID).Error)
	require.NoError(t, tx.Exec("SET LOCAL ROLE glowloom_app").Error)
	items, err = sessions.List(t.Context(), actor)
	require.NoError(t, err)
	require.Len(t, items, 3)
}
