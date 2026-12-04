-- 当前 PostgreSQL 完整结构与基础数据。开发、CI 和部署使用同一空库定义。
-- PostgreSQL 18。由结构所有者执行；管理员离线预建 glowloom_app、四域 NOLOGIN 角色与受限 glowloom_agent LOGIN。
-- 四域角色不得拥有对象/继承 glowloom_app；普通 LOGIN 只能加入单一 owner，凭据离线设置。
-- psql "$GLOWLOOM_SCHEMA_DB_DSN" -X --single-transaction -v ON_ERROR_STOP=1 -f backend/db/schema.sql -f backend/db/data.sql
-- 禁止对已有业务库重放本文件。

DO $$
DECLARE
  runtime_role text;
BEGIN
  FOREACH runtime_role IN ARRAY ARRAY['glowloom_identity','glowloom_creation','glowloom_media','glowloom_execution'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_roles WHERE rolname = runtime_role
      AND NOT (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    ) THEN
      RAISE EXCEPTION '% must be a pre-provisioned restricted NOLOGIN role', runtime_role;
    END IF;
    IF pg_has_role(runtime_role, 'glowloom_app', 'MEMBER') OR EXISTS (
      SELECT 1 FROM pg_roles WHERE rolname IN ('glowloom_identity','glowloom_creation','glowloom_media','glowloom_execution')
      AND rolname <> runtime_role AND pg_has_role(runtime_role, oid, 'MEMBER')
    ) THEN
      RAISE EXCEPTION '% must not inherit another runtime owner or glowloom_app', runtime_role;
    END IF;
    IF current_user = runtime_role OR pg_has_role(runtime_role, current_user, 'MEMBER') THEN
      RAISE EXCEPTION '% must not inherit the schema initializer', runtime_role;
    END IF;
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'glowloom_app'
      AND NOT (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'glowloom_app must be a pre-provisioned restricted NOLOGIN role';
  END IF;
  IF current_user = 'glowloom_app' OR pg_has_role('glowloom_app',current_user,'MEMBER') THEN
    RAISE EXCEPTION 'glowloom_app must not inherit the schema initializer';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_namespace
    WHERE nspname <> 'public' AND nspname <> 'information_schema' AND nspname !~ '^pg_'
  ) OR EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
  ) THEN
    RAISE EXCEPTION 'schema.sql requires an empty business database';
  END IF;
END $$;

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

CREATE SCHEMA audit;

CREATE SCHEMA bible;

CREATE SCHEMA billing;

CREATE SCHEMA canvas;

CREATE SCHEMA catalog;

CREATE SCHEMA identity;

CREATE SCHEMA infra;

CREATE SCHEMA media;

CREATE SCHEMA mediatool;

CREATE SCHEMA operation;

CREATE SCHEMA script;

CREATE SCHEMA workspace;

CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public;

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

-- Trusted service identity comes only from database memberships, never a GUC.
-- Offline schema owner/superuser imports retain legacy ownership. Ordinary
-- LOGINs (including NOINHERIT) must have exactly one capability; SET ROLE cannot
-- conceal a second capability held by the authenticated session identity.
CREATE FUNCTION infra.runtime_owner() RETURNS text
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  owner_count integer;
  owner_name text;
  offline_session boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND rolsuper)
     OR current_user = (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='infra') THEN
    RETURN 'legacy';
  END IF;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=session_user AND rolsuper)
     OR session_user = (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='infra')
    INTO offline_session;
  SELECT count(*), min(CASE WHEN rolname='glowloom_app' THEN 'legacy' ELSE substr(rolname,10) END)
    INTO owner_count, owner_name
    FROM pg_roles
    WHERE rolname IN ('glowloom_app','glowloom_identity','glowloom_creation','glowloom_media','glowloom_execution')
      AND (pg_has_role(current_user,oid,'MEMBER')
           OR (NOT offline_session AND pg_has_role(session_user,oid,'MEMBER')));
  IF owner_count <> 1 THEN
    RAISE EXCEPTION 'runtime owner requires exactly one database capability' USING ERRCODE='42501';
  END IF;
  RETURN owner_name;
END $$;
REVOKE ALL ON FUNCTION infra.runtime_owner() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION infra.runtime_owner() TO glowloom_app,glowloom_identity,glowloom_creation,glowloom_media,glowloom_execution;

CREATE FUNCTION audit.reject_audit_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RAISE EXCEPTION 'audit.audit_log is append-only' USING ERRCODE = '42501';
END $$;

CREATE FUNCTION billing.keep_ledger_entry_append_only() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledger entries are append only';
  END IF;
  IF OLD.is_delete OR NOT NEW.is_delete OR
     (to_jsonb(NEW) - 'is_delete' - 'update_time') IS DISTINCT FROM
     (to_jsonb(OLD) - 'is_delete' - 'update_time') THEN
    RAISE EXCEPTION 'ledger entries are append only';
  END IF;
  NEW.update_time := now();
  RETURN NEW;
END;
$$;

CREATE FUNCTION billing.set_budget_update_time() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.update_time := now();
  RETURN NEW;
END;
$$;

CREATE FUNCTION media.check_library_asset_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE held media.library%ROWTYPE; original media.media_asset%ROWTYPE;
BEGIN
  SELECT * INTO STRICT held FROM media.library WHERE id=NEW.library_id;
  IF NEW.asset_id IS NOT NULL THEN
    SELECT * INTO STRICT original FROM media.media_asset WHERE id=NEW.asset_id;
    IF (held.kind='project' AND (original.project_id IS DISTINCT FROM held.project_id OR original.personal_actor_id IS NOT NULL))
      OR (held.kind='personal' AND (original.project_id IS NOT NULL OR original.personal_org_id IS DISTINCT FROM held.org_id OR original.personal_actor_id IS DISTINCT FROM held.personal_actor_id)) THEN
      RAISE EXCEPTION 'library asset ownership mismatch' USING ERRCODE='23514';
    END IF;
  END IF;
  IF held.kind='project' AND NEW.favorite THEN
    RAISE EXCEPTION 'project library has no personal favorite' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION media.check_package_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE owned media.library%ROWTYPE;
BEGIN
  SELECT * INTO STRICT owned FROM media.library WHERE id=NEW.library_id;
  IF owned.org_id<>NEW.org_id OR owned.kind<>NEW.library_kind OR owned.project_id IS DISTINCT FROM NEW.project_id OR
    (owned.kind='personal' AND owned.personal_actor_id<>NEW.actor_id) THEN
    RAISE EXCEPTION 'media package scope mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION media.check_purge_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE held media.library%ROWTYPE;
BEGIN
 SELECT * INTO STRICT held FROM media.library WHERE id=NEW.library_id;
 IF held.org_id<>NEW.org_id OR held.kind<>NEW.scope_kind OR held.project_id IS DISTINCT FROM NEW.project_id
  OR (held.kind='personal' AND held.personal_actor_id<>NEW.actor_id) THEN
  RAISE EXCEPTION 'media purge scope mismatch' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;

CREATE FUNCTION media.check_transfer_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE source media.library%ROWTYPE; target media.library%ROWTYPE;
BEGIN
 SELECT * INTO STRICT source FROM media.library WHERE id=NEW.source_library_id;
 SELECT * INTO STRICT target FROM media.library WHERE id=NEW.target_library_id;
 IF NEW.source_scope_id IS NULL OR NEW.target_scope_id IS NULL OR NEW.source_org_id IS NULL OR NEW.target_org_id IS NULL
 OR source.org_id<>NEW.source_org_id OR target.org_id<>NEW.target_org_id OR source.kind<>NEW.source_kind OR target.kind<>NEW.target_kind
 OR source.project_id IS DISTINCT FROM NEW.source_project_id OR target.project_id IS DISTINCT FROM NEW.target_project_id
 OR (source.kind='personal' AND source.personal_actor_id<>NEW.actor_id) OR (target.kind='personal' AND target.personal_actor_id<>NEW.actor_id)
 OR NOT EXISTS(SELECT 1 FROM workspace.creation_scope s WHERE s.id=NEW.source_scope_id AND s.physical_scope_id=source.org_id AND
 ((source.kind='personal' AND s.kind='personal' AND s.owner_user_id=NEW.actor_id) OR (source.kind='project' AND EXISTS(SELECT 1 FROM workspace.project p WHERE p.id=source.project_id AND p.owner_scope_id=s.id))))
 OR NOT EXISTS(SELECT 1 FROM workspace.creation_scope s WHERE s.id=NEW.target_scope_id AND s.physical_scope_id=target.org_id AND
 ((target.kind='personal' AND s.kind='personal' AND s.owner_user_id=NEW.actor_id) OR (target.kind='project' AND EXISTS(SELECT 1 FROM workspace.project p WHERE p.id=target.project_id AND p.owner_scope_id=s.id))))
 OR (source.kind='project' AND source.org_id<>NEW.org_id) OR (target.kind='project' AND target.org_id<>NEW.org_id)
 THEN RAISE EXCEPTION 'media transfer scope mismatch' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION media.check_upload_receipt_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM media.media_asset a WHERE a.id=NEW.asset_id AND
  ((NEW.project_id IS NOT NULL AND a.project_id=NEW.project_id AND a.personal_org_id IS NULL AND a.personal_actor_id IS NULL)
   OR (NEW.project_id IS NULL AND a.project_id IS NULL AND a.personal_org_id=NEW.personal_org_id AND a.personal_actor_id=NEW.principal_id))) THEN
  RAISE EXCEPTION 'upload receipt ownership does not match its original' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION media.keep_object_binding() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE old_id text; new_id text;
BEGIN
 old_id=to_jsonb(OLD)->>TG_ARGV[0];
 new_id=to_jsonb(NEW)->>TG_ARGV[0];
 IF old_id IS NOT NULL AND new_id IS DISTINCT FROM old_id THEN
  RAISE EXCEPTION 'physical object binding is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION media.keep_storage_evidence() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 RAISE EXCEPTION 'storage evidence is immutable' USING ERRCODE='23514';
END $$;

CREATE FUNCTION media.keep_storage_identity() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    IF TG_TABLE_NAME='storage_profile' THEN
        RAISE EXCEPTION 'storage identity is immutable' USING ERRCODE='23514';
    END IF;
    IF (NEW.id,NEW.profile_id,NEW.bucket,NEW.object_key,NEW.owner_session_id) IS DISTINCT FROM (OLD.id,OLD.profile_id,OLD.bucket,OLD.object_key,OLD.owner_session_id) THEN
        RAISE EXCEPTION 'object location identity is immutable' USING ERRCODE='23514';
    END IF;
    NEW.updated_at=now();
    RETURN NEW;
END $$;

CREATE FUNCTION media.keep_storage_probe_intent() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF (to_jsonb(OLD)-'state'-'evidence_sha256'-'updated_at') IS DISTINCT FROM (to_jsonb(NEW)-'state'-'evidence_sha256'-'updated_at')
  OR (OLD.state='running' AND NEW.state NOT IN ('running','complete','cleaning'))
  OR (OLD.state='complete' AND NEW.state<>'complete')
  OR (OLD.state='cleaning' AND NEW.state NOT IN ('cleaning','cleaned'))
  OR (OLD.state='cleaned' AND NEW.state<>'cleaned')
  OR (OLD.evidence_sha256 IS NOT NULL AND OLD.evidence_sha256 IS DISTINCT FROM NEW.evidence_sha256) THEN
  RAISE EXCEPTION 'probe identity/outcome cannot be rebound' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION media.keep_storage_work() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF TG_TABLE_NAME='object_location' THEN
  IF OLD.owner_intent_id IS DISTINCT FROM NEW.owner_intent_id THEN
   RAISE EXCEPTION 'storage work object owner is immutable' USING ERRCODE='23514';
  END IF;
 ELSE
  IF (to_jsonb(OLD)-'state'-'closed_at') IS DISTINCT FROM (to_jsonb(NEW)-'state'-'closed_at')
   OR (OLD.state<>'open' AND NEW.state<>OLD.state)
   OR (OLD.closed_at IS NOT NULL AND NEW.closed_at IS DISTINCT FROM OLD.closed_at) THEN
   RAISE EXCEPTION 'storage work target is immutable' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION media.keep_storage_write_deadline() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF OLD.write_until IS NOT NULL AND (NEW.write_until IS NULL OR NEW.write_until<OLD.write_until) THEN
  RAISE EXCEPTION 'storage write deadline cannot regress' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION media.keep_upload_admission() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF (to_jsonb(NEW)-'accepted_asset_id') IS DISTINCT FROM (to_jsonb(OLD)-'accepted_asset_id')
   OR (OLD.accepted_asset_id IS NOT NULL AND NEW.accepted_asset_id IS DISTINCT FROM OLD.accepted_asset_id) THEN
  RAISE EXCEPTION 'upload admission is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION media.protect_transfer_ownership() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF ROW(NEW.actor_id,NEW.org_id,NEW.source_library_id,NEW.target_library_id,NEW.source_kind,NEW.target_kind,NEW.source_project_id,NEW.target_project_id,NEW.source_scope_id,NEW.target_scope_id,NEW.source_org_id,NEW.target_org_id)
 IS DISTINCT FROM ROW(OLD.actor_id,OLD.org_id,OLD.source_library_id,OLD.target_library_id,OLD.source_kind,OLD.target_kind,OLD.source_project_id,OLD.target_project_id,OLD.source_scope_id,OLD.target_scope_id,OLD.source_org_id,OLD.target_org_id)
 THEN RAISE EXCEPTION 'media transfer ownership is immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;

CREATE FUNCTION media.reject_library_command_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN RAISE EXCEPTION 'library command is immutable' USING ERRCODE='42501'; END;
$$;

CREATE FUNCTION media.reject_package_command_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN RAISE EXCEPTION 'media package command is immutable' USING ERRCODE='42501'; END $$;

CREATE FUNCTION media.reject_package_frozen_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.status IN ('succeeded','cancelled') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'terminal media package result is immutable' USING ERRCODE='42501';
  END IF;
  IF ROW(NEW.id,NEW.org_id,NEW.actor_id,NEW.library_id,NEW.library_kind,NEW.project_id,NEW.idem_key,NEW.request_sha256,NEW.archive_sha256,NEW.archive_bytes,NEW.frozen,NEW.frozen_sha256,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.org_id,OLD.actor_id,OLD.library_id,OLD.library_kind,OLD.project_id,OLD.idem_key,OLD.request_sha256,OLD.archive_sha256,OLD.archive_bytes,OLD.frozen,OLD.frozen_sha256,OLD.created_at) THEN
    RAISE EXCEPTION 'media package frozen facts are immutable' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION media.reject_purge_command_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN RAISE EXCEPTION 'media purge command is immutable' USING ERRCODE='42501'; END;
$$;

CREATE FUNCTION media.reject_transfer_command_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN RAISE EXCEPTION 'media transfer command is immutable' USING ERRCODE='42501'; END;
$$;

CREATE FUNCTION workspace.protect_project_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.aspect_ratio IS DISTINCT FROM OLD.aspect_ratio
     OR NEW.style_type IS DISTINCT FROM OLD.style_type THEN
    RAISE EXCEPTION 'project aspect_ratio and style_type are immutable';
  END IF;
  NEW.update_time := now();
  RETURN NEW;
END;
$$;

CREATE FUNCTION workspace.reject_project_change_command_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 RAISE EXCEPTION 'project change command is immutable' USING ERRCODE='42501';
END;
$$;

CREATE FUNCTION workspace.reject_project_folder_command_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 RAISE EXCEPTION 'project folder command is immutable' USING ERRCODE='42501';
END;
$$;

CREATE FUNCTION workspace.set_style_preset_update_time() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.update_time := now();
  RETURN NEW;
END;
$$;

CREATE FUNCTION workspace.validate_secondary_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF TG_TABLE_NAME='project_copy_job' THEN
  IF TG_OP='UPDATE' AND (NEW.owner_scope_id,NEW.org_id,NEW.actor_id,NEW.source_project_id,NEW.target_project_id) IS DISTINCT FROM (OLD.owner_scope_id,OLD.org_id,OLD.actor_id,OLD.source_project_id,OLD.target_project_id) THEN
   RAISE EXCEPTION 'copy scope binding is immutable';
  END IF;
  IF TG_OP='INSERT' AND (NEW.owner_scope_id IS NULL OR NOT EXISTS(SELECT 1 FROM workspace.project p JOIN workspace.project t ON t.id=NEW.target_project_id WHERE p.id=NEW.source_project_id AND p.org_id=NEW.org_id AND t.org_id=NEW.org_id AND p.owner_scope_id=NEW.owner_scope_id AND t.owner_scope_id=NEW.owner_scope_id)) THEN
   RAISE EXCEPTION 'copy scope binding invalid';
  END IF;
 ELSE
  IF NEW.owner_scope_id IS NULL OR NOT EXISTS(SELECT 1 FROM workspace.project p WHERE p.id=NEW.project_id AND p.org_id=NEW.org_id AND p.owner_scope_id=NEW.owner_scope_id) OR (NEW.folder_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM workspace.project_folder f WHERE f.id=NEW.folder_id AND f.org_id=NEW.org_id AND f.actor_id=NEW.actor_id AND f.owner_scope_id=NEW.owner_scope_id)) THEN
   RAISE EXCEPTION 'folder placement scope binding invalid';
  END IF;
  IF TG_OP='UPDATE' AND (NEW.owner_scope_id,NEW.org_id,NEW.actor_id,NEW.project_id) IS DISTINCT FROM (OLD.owner_scope_id,OLD.org_id,OLD.actor_id,OLD.project_id) THEN
   RAISE EXCEPTION 'folder placement scope binding is immutable';
  END IF;
 END IF;
 RETURN NEW;
END;
$$;
