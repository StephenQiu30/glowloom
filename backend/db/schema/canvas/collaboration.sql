-- Durable Yjs collaboration and legacy-writer fence.
-- Full binary checkpoints are shared by the head and immutable history.
CREATE TABLE canvas.collab_checkpoint (
 id uuid PRIMARY KEY,
 document_id uuid NOT NULL REFERENCES canvas.document(id),
 state bytea NOT NULL CHECK(octet_length(state)<=8388608),
 UNIQUE(document_id,id)
);

CREATE TABLE canvas.collab_document (
 document_id uuid PRIMARY KEY REFERENCES canvas.document(id),
 epoch uuid NOT NULL,
 writer_term bigint NOT NULL DEFAULT 1 CHECK(writer_term>0),
 commit_seq bigint NOT NULL DEFAULT 0 CHECK(commit_seq>=0),
 guard_since bigint CHECK(guard_since>=0 AND guard_since<=commit_seq),
 content_revision bigint NOT NULL CHECK(content_revision>0),
 state_id uuid NOT NULL,
 graph_hash text NOT NULL CHECK(length(graph_hash)=64),
 model_version integer NOT NULL DEFAULT 1 CHECK(model_version=1),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(document_id,state_id) REFERENCES canvas.collab_checkpoint(document_id,id)
);
-- A previous Go binary may still read receipts but cannot advance a protected head.
CREATE FUNCTION canvas.guard_collab_field_versions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.guard_since IS NOT NULL
    AND (NEW.epoch,NEW.commit_seq,NEW.state_id,NEW.guard_since)
        IS DISTINCT FROM (OLD.epoch,OLD.commit_seq,OLD.state_id,OLD.guard_since)
    AND current_setting('glowloom.yjs_conflict_document_id',true) IS DISTINCT FROM OLD.document_id::text THEN
  RAISE EXCEPTION 'canvas requires guarded Yjs acceptance' USING ERRCODE='42501';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER canvas_collab_guarded_head BEFORE UPDATE ON canvas.collab_document
FOR EACH ROW EXECUTE FUNCTION canvas.guard_collab_field_versions();

CREATE TABLE canvas.collab_update (
 document_id uuid NOT NULL REFERENCES canvas.collab_document(document_id),
 epoch uuid NOT NULL,
 commit_seq bigint NOT NULL CHECK(commit_seq>0),
 content_revision bigint NOT NULL,
 actor_id uuid NOT NULL,
 session_id uuid NOT NULL,
 update_id uuid NOT NULL,
 payload_hash text NOT NULL CHECK(length(payload_hash)=64),
 update_bytes bytea NOT NULL CHECK(octet_length(update_bytes)<=786432),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(document_id,epoch,commit_seq)
);
CREATE TABLE canvas.collab_field_version (
 document_id uuid NOT NULL REFERENCES canvas.collab_document(document_id),
 epoch uuid NOT NULL,
 field_key text NOT NULL CHECK(length(field_key) BETWEEN 1 AND 192),
 last_seq bigint NOT NULL CHECK(last_seq>0),
 actor_id uuid NOT NULL,
 session_id uuid NOT NULL,
 update_id uuid NOT NULL,
 PRIMARY KEY(document_id,epoch,field_key)
);

CREATE TABLE canvas.collab_receipt (
 document_id uuid NOT NULL REFERENCES canvas.document(id),
 epoch uuid NOT NULL,
 actor_id uuid NOT NULL,
 session_id uuid NOT NULL,
 update_id uuid NOT NULL,
 request_hash text NOT NULL CHECK(length(request_hash)=64),
 response_body jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(document_id,epoch,actor_id,session_id,update_id)
);

CREATE FUNCTION canvas.guard_collab_writer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;
BEGIN
 IF TG_TABLE_NAME='document' THEN target:=OLD.id;
 ELSIF TG_OP='DELETE' THEN target:=OLD.document_id;
 ELSE target:=NEW.document_id;
 END IF;
 -- Serialize migration with every old graph writer, including direct node jobs.
 PERFORM 1 FROM canvas.document WHERE id=target FOR UPDATE;
 IF EXISTS(SELECT 1 FROM canvas.collab_document WHERE document_id=target)
    AND current_setting('glowloom.yjs_document_id',true) IS DISTINCT FROM target::text THEN
  RAISE EXCEPTION 'canvas requires the Yjs acceptance path' USING ERRCODE='42501';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER canvas_collab_document_writer BEFORE UPDATE OR DELETE ON canvas.document FOR EACH ROW EXECUTE FUNCTION canvas.guard_collab_writer();
CREATE TRIGGER canvas_collab_node_writer BEFORE INSERT OR UPDATE OR DELETE ON canvas.node FOR EACH ROW EXECUTE FUNCTION canvas.guard_collab_writer();
CREATE TRIGGER canvas_collab_edge_writer BEFORE INSERT OR UPDATE OR DELETE ON canvas.edge FOR EACH ROW EXECUTE FUNCTION canvas.guard_collab_writer();

CREATE TABLE canvas.collab_version (
 id uuid PRIMARY KEY, document_id uuid NOT NULL REFERENCES canvas.document(id),
 epoch uuid NOT NULL, revision bigint NOT NULL, document_json jsonb NOT NULL,
 writer_term bigint NOT NULL, commit_seq bigint NOT NULL, state_id uuid NOT NULL, graph_hash text NOT NULL,
 actor_id uuid NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(document_id,revision), CHECK(octet_length(document_json::text)<=16777216),
 FOREIGN KEY(document_id,state_id) REFERENCES canvas.collab_checkpoint(document_id,id)
);
CREATE INDEX collab_version_state_idx ON canvas.collab_version(document_id,state_id);
CREATE TABLE canvas.collab_control_receipt (
 document_id uuid NOT NULL REFERENCES canvas.document(id), actor_id uuid NOT NULL,
 session_id uuid NOT NULL, command_id uuid NOT NULL, request_hash text NOT NULL,
 response_body jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(document_id,actor_id,session_id,command_id)
);
