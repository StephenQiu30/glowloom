package audit_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"go.opentelemetry.io/otel/trace/noop"
	"gorm.io/gorm"

	pgaudit "github.com/StephenQiu30/glowloom-server/backend/internal/audit/adapter/postgres"
	auditapp "github.com/StephenQiu30/glowloom-server/backend/internal/audit/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/audit/domain"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
	"github.com/StephenQiu30/glowloom-server/backend/tests/identityfixture"
)

func currentAuditQuery(database *gorm.DB) *auditapp.ReadQuery {
	return auditapp.NewReadQuery(pgaudit.NewScopedStore(database, func(tx *gorm.DB) auditapp.ActorAccess {
		return pgidentity.NewStore(tx)
	}))
}

func auditSession(t *testing.T, tx *gorm.DB, platformRole string) identityapp.Principal {
	t.Helper()
	actor := identityapp.Principal{ID: uuid.New(), OrgID: uuid.New()}
	if err := tx.Exec(`
		INSERT INTO identity."user" (id,org_id,login_name,display_name,role,platform_role,password_hash,must_change_password)
		VALUES (?,?,?,'Audit fixture','admin',?,'unused-test-hash',false)
	`, actor.ID, actor.OrgID, actor.ID.String(), platformRole).Error; err != nil {
		t.Fatal(err)
	}
	return identityfixture.Session(t, tx, actor)
}

func TestAuditReadRechecksCurrentAdminWithRealPostgres(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_AUDIT_DB_DSN")
	if dsn == "" {
		t.Skip("set GLOWLOOM_TEST_AUDIT_DB_DSN to a disposable database with audit and identity migrations")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	conn, err := db.Open(ctx, dsn, noop.NewTracerProvider())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	tx := conn.DB.WithContext(ctx).Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	t.Cleanup(func() { _ = tx.Rollback().Error })

	actor := auditSession(t, tx, "platform_admin")
	outsider := auditSession(t, tx, "creator")
	orgID, otherOrg, actorID, projectID := actor.OrgID, outsider.OrgID, actor.ID, uuid.New()
	firstID, secondID, foreignID := uuid.New(), uuid.New(), uuid.New()
	for _, record := range []struct {
		id, org uuid.UUID
		project *uuid.UUID
		action  string
	}{
		{firstID, orgID, &projectID, "user.updated"},
		{secondID, orgID, nil, "auth.logout"},
		{foreignID, otherOrg, &projectID, "user.updated"},
	} {
		var project any
		if record.project != nil {
			project = record.project.String()
		}
		if err := tx.Exec(`
			INSERT INTO audit.audit_log (id, org_id, project_id, actor_kind, action, object_type, object_id)
			VALUES (?::uuid, ?::uuid, ?::uuid, 'user', ?, 'user', ?)
		`, record.id.String(), record.org.String(), project, record.action, record.id.String()).Error; err != nil {
			t.Fatalf("insert audit row: %v", err)
		}
	}
	query := currentAuditQuery(tx)
	assertDenied := func(want error) {
		t.Helper()
		if _, err := query.List(ctx, actor, orgID, domain.Filter{}); !errors.Is(err, want) {
			t.Fatalf("revoked administrator list: %v", err)
		}
		if _, err := query.Get(ctx, actor, orgID, firstID); !errors.Is(err, want) {
			t.Fatalf("revoked administrator detail: %v", err)
		}
	}
	page, err := query.List(ctx, actor, orgID, domain.Filter{Limit: 1, ProjectID: &projectID})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != firstID || page.Next != nil {
		t.Fatalf("scoped project page = %+v, %v", page, err)
	}
	page, err = query.List(ctx, actor, orgID, domain.Filter{Limit: 1})
	if err != nil || len(page.Items) != 1 || page.Next == nil {
		t.Fatalf("first keyset page = %+v, %v", page, err)
	}
	page, err = query.List(ctx, actor, orgID, domain.Filter{Limit: 1, Before: page.Next})
	if err != nil || len(page.Items) != 1 || page.Next != nil {
		t.Fatalf("second keyset page = %+v, %v", page, err)
	}
	if _, err := query.Get(ctx, actor, orgID, foreignID); !errors.Is(err, pgaudit.ErrNotFound) {
		t.Fatalf("cross-organization detail: %v", err)
	}
	if _, err := query.List(ctx, outsider, orgID, domain.Filter{}); !errors.Is(err, identityapp.ErrForbidden) {
		t.Fatalf("a legacy admin without platform authority read the audit log: %v", err)
	}

	updateActor(t, tx, actorID, "platform_role = 'creator'")
	assertDenied(identityapp.ErrForbidden)
	updateActor(t, tx, actorID, "platform_role = 'platform_admin', platform_epoch = platform_epoch + 1")
	assertDenied(identityapp.ErrForbidden)
	actor.PlatformEpoch++
	if _, err := query.Get(ctx, actor, orgID, firstID); err != nil {
		t.Fatalf("current platform authority: %v", err)
	}
	updateActor(t, tx, actorID, "status = 'disabled'")
	assertDenied(identityapp.ErrSessionInvalid)
	updateActor(t, tx, actorID, "status = 'active', is_delete = true")
	assertDenied(identityapp.ErrSessionInvalid)
}

func TestAuditReadHoldsAdminLockAcrossReadTransaction(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_AUDIT_DB_DSN")
	if dsn == "" {
		t.Skip("set GLOWLOOM_TEST_AUDIT_DB_DSN to a disposable database with audit and identity migrations")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	conn, err := db.Open(ctx, dsn, noop.NewTracerProvider())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	actor := auditSession(t, conn.DB.WithContext(ctx), "platform_admin")
	actorID, orgID := actor.ID, actor.OrgID
	defer func() {
		for _, statement := range []string{
			`DELETE FROM identity.security_event WHERE actor_id=? AND target_user_id=actor_id AND scope_kind='self' AND action='session.created'`,
			`DELETE FROM identity.user_session WHERE account_id=?`,
			`DELETE FROM identity.auth_event WHERE account_id=?`,
			`DELETE FROM workspace.creation_scope WHERE owner_user_id=?`,
			`DELETE FROM identity."user" WHERE id=?`,
		} {
			if err := conn.DB.Exec(statement, actorID).Error; err != nil {
				t.Errorf("remove administrator fixture: %v", err)
			}
		}
		if err := conn.DB.Exec("DELETE FROM workspace.organization WHERE id=?", orgID).Error; err != nil {
			t.Errorf("remove fixture organization: %v", err)
		}
	}()
	tx := conn.DB.WithContext(ctx).Begin()
	if tx.Error != nil {
		t.Fatal(tx.Error)
	}
	defer tx.Rollback()
	query := currentAuditQuery(tx)
	if _, err := query.List(ctx, actor, orgID, domain.Filter{}); err != nil {
		t.Fatalf("read with current administrator: %v", err)
	}

	updateCtx, updateCancel := context.WithTimeout(ctx, 200*time.Millisecond)
	defer updateCancel()
	updateDone := make(chan error, 1)
	go func() {
		updateDone <- conn.DB.WithContext(updateCtx).Exec(`
			UPDATE identity."user" SET platform_role = 'creator' WHERE id = ?::uuid
		`, actorID.String()).Error
	}()
	if err := <-updateDone; err == nil {
		t.Fatal("revocation committed while audit read transaction held the administrator lock")
	}
	if err := tx.Commit().Error; err != nil {
		t.Fatalf("commit read transaction: %v", err)
	}
	if err := conn.DB.WithContext(ctx).Exec(`
		UPDATE identity."user" SET platform_role = 'creator' WHERE id = ?::uuid
	`, actorID.String()).Error; err != nil {
		t.Fatalf("revoke administrator after read: %v", err)
	}
	if _, err := currentAuditQuery(conn.DB).List(ctx, actor, orgID, domain.Filter{}); !errors.Is(err, identityapp.ErrForbidden) {
		t.Fatalf("read after revocation: %v", err)
	}
}

func updateActor(t *testing.T, tx *gorm.DB, actorID uuid.UUID, update string) {
	t.Helper()
	if err := tx.Exec(`UPDATE identity."user" SET `+update+` WHERE id = ?::uuid`, actorID.String()).Error; err != nil {
		t.Fatalf("change administrator status: %v", err)
	}
}
