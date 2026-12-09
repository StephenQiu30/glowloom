-- Source mutations and their Canvas invalidations commit together. Existing
-- Identity, Workspace and Agent rows remain the authoritative policy facts.
CREATE FUNCTION infra.queue_canvas_invalidation(kind text, subject uuid, revision bigint) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
 event_id uuid := gen_random_uuid();
 event_type constant text := 'glowloom.canvas.authority_invalidated';
BEGIN
 INSERT INTO infra.outbox(id,topic,partition_key,payload)
 VALUES(event_id,event_type,subject::text,
   jsonb_build_object('event_id',event_id,'event_type',event_type,'occurred_at',clock_timestamp(),
     'data',jsonb_build_object('kind',kind,'subject_id',subject,'revision',revision)));
END $$;

CREATE FUNCTION identity.canvas_account_invalidated() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.session_epoch > OLD.session_epoch THEN
  PERFORM infra.queue_canvas_invalidation('account',NEW.id,NEW.session_epoch);
 END IF;
 IF NEW.platform_epoch > OLD.platform_epoch THEN
  PERFORM infra.queue_canvas_invalidation('platform_account',NEW.id,NEW.platform_epoch);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER canvas_account_invalidated AFTER UPDATE OF session_epoch,platform_epoch ON identity."user"
 FOR EACH ROW EXECUTE FUNCTION identity.canvas_account_invalidated();

CREATE FUNCTION identity.canvas_session_invalidated() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM infra.queue_canvas_invalidation('session',NEW.id,2);
 RETURN NEW;
END $$;
CREATE TRIGGER canvas_session_invalidated AFTER UPDATE OF revoked_at ON identity.user_session
 FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
 EXECUTE FUNCTION identity.canvas_session_invalidated();

CREATE FUNCTION workspace.canvas_team_invalidated() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE scope_id uuid;
BEGIN
 SELECT id INTO scope_id FROM workspace.creation_scope WHERE team_id=NEW.id;
 IF scope_id IS NOT NULL THEN
  PERFORM infra.queue_canvas_invalidation('scope',scope_id,NEW.auth_epoch);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER canvas_team_invalidated AFTER UPDATE OF auth_epoch ON workspace.team
 FOR EACH ROW WHEN (NEW.auth_epoch > OLD.auth_epoch) EXECUTE FUNCTION workspace.canvas_team_invalidated();

CREATE FUNCTION workspace.canvas_membership_invalidated() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE scope_id uuid;
BEGIN
 SELECT id INTO scope_id FROM workspace.creation_scope WHERE team_id=NEW.team_id;
 IF scope_id IS NOT NULL THEN
  PERFORM infra.queue_canvas_invalidation('membership',
    substr(encode(sha256(uuid_send(scope_id)||uuid_send(NEW.user_id)),'hex'),1,32)::uuid,NEW.auth_epoch);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER canvas_membership_invalidated AFTER UPDATE OF auth_epoch ON workspace.team_member
 FOR EACH ROW WHEN (NEW.auth_epoch > OLD.auth_epoch) EXECUTE FUNCTION workspace.canvas_membership_invalidated();

CREATE FUNCTION workspace.canvas_project_invalidated() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM infra.queue_canvas_invalidation('project',NEW.id,GREATEST(NEW.revision,OLD.revision+1));
 RETURN NEW;
END $$;
CREATE TRIGGER canvas_project_invalidated AFTER UPDATE OF status,is_delete,owner_scope_id,org_id,owner_id ON workspace.project
 FOR EACH ROW WHEN (OLD.status <> 'provisioning' AND
   (NEW.status,NEW.is_delete,NEW.owner_scope_id,NEW.org_id,NEW.owner_id) IS DISTINCT FROM
   (OLD.status,OLD.is_delete,OLD.owner_scope_id,OLD.org_id,OLD.owner_id))
 EXECUTE FUNCTION workspace.canvas_project_invalidated();

CREATE FUNCTION agent_business.canvas_run_invalidated() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.scope->>'canvas_id' IS NULL THEN
  RETURN NEW;
 END IF;
 IF NEW.authorization_revision > OLD.authorization_revision THEN
  PERFORM infra.queue_canvas_invalidation('agent_run',NEW.root_run_id,NEW.authorization_revision);
 END IF;
 IF NEW.owner_epoch > OLD.owner_epoch THEN
  PERFORM infra.queue_canvas_invalidation('agent_owner',NEW.root_run_id,NEW.owner_epoch);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER canvas_run_invalidated AFTER UPDATE OF authorization_revision,owner_epoch ON agent_business.run_authorization
 FOR EACH ROW EXECUTE FUNCTION agent_business.canvas_run_invalidated();
