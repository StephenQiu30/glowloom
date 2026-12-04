CREATE TABLE canvas.command_log (
    op_id uuid,
    client_id uuid,
    base_revision bigint,
    operation_version integer DEFAULT 0 NOT NULL,
    id uuid NOT NULL,
    document_id uuid NOT NULL,
    revision bigint NOT NULL,
    commands jsonb NOT NULL,
    create_by uuid,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL
);

CREATE INDEX canvas_operation_tombstones ON canvas.command_log USING gin(commands jsonb_path_ops) WHERE operation_version=1;

CREATE UNIQUE INDEX canvas_operation_identity ON canvas.command_log(document_id,create_by,op_id) WHERE op_id IS NOT NULL;

CREATE TABLE canvas.document (
    kind text DEFAULT 'canvas' NOT NULL CHECK (kind IN ('canvas','short_drama')),
    schema_version integer DEFAULT 1 NOT NULL CHECK (schema_version > 0),
    operation_version integer DEFAULT 1 NOT NULL CHECK (operation_version IN (0,1)),
    id uuid NOT NULL,
    project_id uuid NOT NULL,
    name text NOT NULL,
    scope jsonb DEFAULT '{}'::jsonb NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    viewport jsonb DEFAULT '{}'::jsonb NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT document_revision_check CHECK ((revision > 0))
);

CREATE TABLE canvas.edge (
    id uuid NOT NULL,
    document_id uuid NOT NULL,
    edge_type text NOT NULL,
    source_node_id uuid NOT NULL,
    target_node_id uuid NOT NULL,
    role text,
    binding jsonb,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT edge_edge_type_check CHECK ((edge_type = ANY (ARRAY['input'::text, 'reference'::text, 'promote'::text, 'annotation'::text])))
);

CREATE TABLE canvas.node (
    content_version bigint DEFAULT 1 NOT NULL CHECK (content_version > 0),
    id uuid NOT NULL,
    document_id uuid NOT NULL,
    node_type text NOT NULL,
    node_action text,
    ref_type text,
    ref_id uuid,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    x double precision NOT NULL,
    y double precision NOT NULL,
    width double precision,
    height double precision,
    parent_id uuid,
    z_index integer DEFAULT 0 NOT NULL,
    last_operation_id uuid,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    title text DEFAULT '备注'::text NOT NULL,
    input_revision bigint,
    CONSTRAINT ck_canvas_node_title CHECK (((char_length(title) >= 1) AND (char_length(title) <= 128))),
    CONSTRAINT node_input_revision_check CHECK ((input_revision > 0)),
    CONSTRAINT node_node_action_check CHECK ((node_action = ANY (ARRAY['resource'::text, 'generate'::text, 'edit'::text, 'tool'::text])))
);

CREATE TABLE canvas.node_input (
    node_id uuid NOT NULL,
    input_revision bigint NOT NULL,
    draft jsonb NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT node_input_draft_check CHECK ((jsonb_typeof(draft) = 'object'::text)),
    CONSTRAINT node_input_input_revision_check CHECK ((input_revision > 0))
);

CREATE TABLE canvas.project_copy_receipt (
    snapshot_id uuid NOT NULL,
    content_sha256 text NOT NULL,
    document_count integer NOT NULL,
    cleared_operation_bindings integer NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_copy_receipt_cleared_operation_bindings_check CHECK ((cleared_operation_bindings >= 0)),
    CONSTRAINT project_copy_receipt_content_sha256_check CHECK ((content_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT project_copy_receipt_document_count_check CHECK ((document_count >= 0))
);

CREATE TABLE canvas.project_copy_snapshot (
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    org_id uuid NOT NULL,
    source_project_id uuid NOT NULL,
    target_project_id uuid NOT NULL,
    manifest_sha256 text NOT NULL,
    document_count integer NOT NULL,
    asset_mapping jsonb NOT NULL,
    documents jsonb NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_copy_snapshot_asset_mapping_check CHECK ((jsonb_typeof(asset_mapping) = 'object'::text)),
    CONSTRAINT project_copy_snapshot_check CHECK ((source_project_id <> target_project_id)),
    CONSTRAINT project_copy_snapshot_document_count_check CHECK (((document_count >= 0) AND (document_count <= 256))),
    CONSTRAINT project_copy_snapshot_documents_check CHECK (((jsonb_typeof(documents) = 'array'::text) AND (octet_length((documents)::text) <= 33554432))),
    CONSTRAINT project_copy_snapshot_manifest_sha256_check CHECK ((manifest_sha256 ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE canvas.save_receipt (
    actor_id uuid NOT NULL,
    idem_key uuid NOT NULL,
    document_id uuid NOT NULL,
    request_hash text NOT NULL,
    status text DEFAULT 'accepted' NOT NULL,
    result_revision bigint,
    response_body jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT save_receipt_request_hash_check CHECK ((request_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT save_receipt_response_body_check CHECK ((jsonb_typeof(response_body) = 'object'::text)),
    CONSTRAINT save_receipt_result_revision_check CHECK ((status='accepted' AND result_revision IS NOT NULL AND result_revision>1) OR (status='rejected' AND result_revision IS NULL))
);

-- Runtime writes may redact only the response payload after project retention
-- expires. Active accepted/rejected receipts and their request identity are immutable.
CREATE FUNCTION canvas.guard_save_receipt() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='UPDATE'
     AND (to_jsonb(NEW)-'response_body')=(to_jsonb(OLD)-'response_body')
     AND NEW.response_body='{"retention_expired":true}'::jsonb
     AND EXISTS (
       SELECT 1 FROM canvas.document d JOIN workspace.project p ON p.id=d.project_id
       WHERE d.id=OLD.document_id AND p.is_delete AND p.purge_after<=statement_timestamp()
     ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'canvas save receipts are immutable' USING ERRCODE='42501';
END $$;

CREATE TRIGGER canvas_save_receipt_immutable BEFORE UPDATE OR DELETE ON canvas.save_receipt
FOR EACH ROW EXECUTE FUNCTION canvas.guard_save_receipt();
