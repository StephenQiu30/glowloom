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

-- Only records introducing an ID can prevent its reuse. Keep this predicate
-- in sync with projectionIdentities so a prepared lookup can use the index.
CREATE INDEX canvas_operation_tombstones ON canvas.command_log USING gin(commands jsonb_path_ops)
    WHERE operation_version=1 AND (
        commands @> '{"operations":[{"type":"create_node"}]}'::jsonb OR
        commands @> '{"operations":[{"type":"connect"}]}'::jsonb
    );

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

ALTER TABLE canvas.node
    ADD CONSTRAINT ck_canvas_node_parent_self CHECK (((parent_id IS NULL) OR (parent_id <> id))) NOT VALID;

ALTER TABLE ONLY canvas.command_log
    ADD CONSTRAINT command_log_pkey PRIMARY KEY (id);

ALTER TABLE ONLY canvas.document
    ADD CONSTRAINT document_id_project_unique UNIQUE (id, project_id);

ALTER TABLE ONLY canvas.document
    ADD CONSTRAINT document_pkey PRIMARY KEY (id);

ALTER TABLE ONLY canvas.edge
    ADD CONSTRAINT edge_pkey PRIMARY KEY (id);

ALTER TABLE ONLY canvas.node
    ADD CONSTRAINT node_document_id_id_key UNIQUE (document_id, id);

ALTER TABLE ONLY canvas.node_input
    ADD CONSTRAINT node_input_pkey PRIMARY KEY (node_id, input_revision);

ALTER TABLE ONLY canvas.node
    ADD CONSTRAINT node_pkey PRIMARY KEY (id);

ALTER TABLE ONLY canvas.project_copy_receipt
    ADD CONSTRAINT project_copy_receipt_pkey PRIMARY KEY (snapshot_id);

ALTER TABLE ONLY canvas.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_job_id_key UNIQUE (job_id);

ALTER TABLE ONLY canvas.project_copy_snapshot
    ADD CONSTRAINT project_copy_snapshot_pkey PRIMARY KEY (id);

ALTER TABLE ONLY canvas.save_receipt
    ADD CONSTRAINT save_receipt_pkey PRIMARY KEY (actor_id, idem_key);

ALTER TABLE ONLY canvas.command_log
    ADD CONSTRAINT uq_canvas_command_rev UNIQUE (document_id, revision);

CREATE INDEX ix_canvas_document_project ON canvas.document USING btree (project_id) WHERE (NOT is_delete);

CREATE INDEX ix_canvas_document_asset_kind ON canvas.document(kind,update_time DESC,id DESC) WHERE NOT is_delete;

CREATE INDEX ix_canvas_node_doc ON canvas.node USING btree (document_id);

ALTER TABLE ONLY canvas.command_log
    ADD CONSTRAINT command_log_document_id_fkey FOREIGN KEY (document_id) REFERENCES canvas.document(id);

ALTER TABLE ONLY canvas.edge
    ADD CONSTRAINT edge_document_id_fkey FOREIGN KEY (document_id) REFERENCES canvas.document(id);

ALTER TABLE ONLY canvas.edge
    ADD CONSTRAINT edge_document_id_source_node_id_fkey FOREIGN KEY (document_id, source_node_id) REFERENCES canvas.node(document_id, id);

ALTER TABLE ONLY canvas.edge
    ADD CONSTRAINT edge_document_id_target_node_id_fkey FOREIGN KEY (document_id, target_node_id) REFERENCES canvas.node(document_id, id);

ALTER TABLE ONLY canvas.node
    ADD CONSTRAINT fk_canvas_node_parent FOREIGN KEY (document_id, parent_id) REFERENCES canvas.node(document_id, id) DEFERRABLE INITIALLY DEFERRED NOT VALID;

ALTER TABLE ONLY canvas.node
    ADD CONSTRAINT node_document_id_fkey FOREIGN KEY (document_id) REFERENCES canvas.document(id);

ALTER TABLE ONLY canvas.node
    ADD CONSTRAINT node_input_head_fk FOREIGN KEY (id, input_revision) REFERENCES canvas.node_input(node_id, input_revision) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY canvas.node_input
    ADD CONSTRAINT node_input_node_id_fkey FOREIGN KEY (node_id) REFERENCES canvas.node(id) ON DELETE CASCADE;

ALTER TABLE ONLY canvas.project_copy_receipt
    ADD CONSTRAINT project_copy_receipt_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES canvas.project_copy_snapshot(id);

ALTER TABLE ONLY canvas.save_receipt
    ADD CONSTRAINT save_receipt_document_id_fkey FOREIGN KEY (document_id) REFERENCES canvas.document(id) ON DELETE CASCADE;
