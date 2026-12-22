-- Empty database initializer for the Canvas service. The administrator
-- provisions glowloom_canvas as a restricted NOLOGIN group before applying it.
-- psql -X --single-transaction -v ON_ERROR_STOP=1 -f backend/db/canvas.sql
DO $$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM pg_roles WHERE rolname='glowloom_canvas'
  AND NOT (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
 ) OR pg_has_role('glowloom_canvas',current_user,'MEMBER') THEN
  RAISE EXCEPTION 'Canvas requires a restricted runtime role separate from the schema owner';
 END IF;
END $$;

CREATE SCHEMA canvas;
CREATE SCHEMA infra;
CREATE FUNCTION infra.runtime_owner() RETURNS text LANGUAGE sql IMMUTABLE AS $$SELECT 'creation'::text$$;
\ir schema/idempotency-table.sql
ALTER TABLE infra.idempotency_record ADD PRIMARY KEY(service_owner,id);
ALTER TABLE infra.idempotency_record ADD UNIQUE(service_owner,actor_id,idem_key);
\ir schema/outbox-table.sql
ALTER TABLE infra.outbox ADD PRIMARY KEY(service_owner,id,create_time);
CREATE TABLE infra.outbox_canvas PARTITION OF infra.outbox DEFAULT;
CREATE INDEX outbox_canvas_pending ON infra.outbox(next_attempt_at,create_time,id)
 WHERE published_at IS NULL AND dead_lettered_at IS NULL AND NOT is_delete;
\ir schema/outbox-failures.sql
\ir schema/canvas/graph.sql
\ir schema/canvas/collaboration.sql
\ir schema/canvas/room.sql
GRANT SELECT,INSERT,UPDATE,DELETE ON canvas.room_lease TO glowloom_canvas;
\ir schema/canvas/features.sql
\ir schema/canvas/service.sql

GRANT USAGE ON SCHEMA canvas TO glowloom_canvas;
GRANT USAGE ON SCHEMA infra TO glowloom_canvas;
GRANT SELECT,INSERT ON infra.outbox TO glowloom_canvas;
GRANT UPDATE(attempt_count,claim_token,lease_until,published_at,dead_lettered_at,next_attempt_at,last_error_class,update_time)
 ON infra.outbox TO glowloom_canvas;
GRANT SELECT,INSERT,UPDATE ON infra.outbox_dead_letter TO glowloom_canvas;
GRANT SELECT,INSERT,UPDATE ON infra.idempotency_record TO glowloom_canvas;
GRANT SELECT ON ALL TABLES IN SCHEMA canvas TO glowloom_canvas;
GRANT INSERT,UPDATE ON canvas.document,canvas.node,canvas.edge,
 canvas.collab_document,canvas.collab_field_version,canvas.asset_preference,
 canvas.assistant_session,canvas.director_recovery TO glowloom_canvas;
GRANT INSERT ON canvas.node_input,canvas.command_log,canvas.save_receipt,
 canvas.collab_checkpoint,canvas.collab_update,canvas.collab_receipt,canvas.collab_version,
 canvas.collab_control_receipt,canvas.project_copy_snapshot,canvas.project_copy_receipt,
 canvas.asset_creation_receipt TO glowloom_canvas;
GRANT DELETE ON canvas.node,canvas.edge,canvas.collab_checkpoint,canvas.director_recovery TO glowloom_canvas;
GRANT USAGE ON SEQUENCE canvas.director_recovery_revision TO glowloom_canvas;
GRANT INSERT,UPDATE(state) ON canvas.project_registration TO glowloom_canvas;
GRANT INSERT,UPDATE(revision) ON canvas.authority_watermark TO glowloom_canvas;
GRANT INSERT ON canvas.authority_invalidation TO glowloom_canvas;
GRANT INSERT,UPDATE(state) ON canvas.asset_purge_fence TO glowloom_canvas;
GRANT INSERT ON canvas.mcp_call_receipt TO glowloom_canvas;

-- Expired project retention is executed only by the Canvas owner.
GRANT UPDATE(name) ON canvas.project_registration TO glowloom_canvas;
GRANT UPDATE(commands,is_delete) ON canvas.command_log TO glowloom_canvas;
GRANT UPDATE(response_body) ON canvas.save_receipt TO glowloom_canvas;
GRANT DELETE ON canvas.collab_version,canvas.collab_control_receipt,canvas.collab_receipt,
 canvas.collab_update,canvas.collab_field_version,canvas.collab_document,canvas.mcp_call_receipt TO glowloom_canvas;
