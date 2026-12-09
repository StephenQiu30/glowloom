-- The Canvas-owned binding is reserved and retired by the original operation.
CREATE TABLE canvas.project_registration (
 project_id uuid PRIMARY KEY,
 operation_id uuid NOT NULL UNIQUE,
 canvas_id uuid NOT NULL UNIQUE,
 org_id uuid NOT NULL,
 scope_id uuid NOT NULL,
 name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 128),
 state text NOT NULL CHECK(state IN ('created','aborted')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE canvas.document ADD CONSTRAINT document_project_registration_fk
 FOREIGN KEY (project_id) REFERENCES canvas.project_registration(project_id);

CREATE TABLE canvas.authority_watermark (
 kind text NOT NULL CHECK(kind IN ('account','platform_account','session','membership','scope','project','canvas','agent_run','agent_owner')),
 subject_id uuid NOT NULL,
 revision bigint NOT NULL CHECK(revision>0),
 PRIMARY KEY(kind,subject_id)
);

-- Invalidation remains replayable even after a later event raises its watermark.
CREATE TABLE canvas.authority_invalidation (
 event_id uuid PRIMARY KEY,
 payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE canvas.asset_purge_fence (
 asset_id uuid NOT NULL,
 purge_id uuid NOT NULL,
 revision bigint NOT NULL CHECK(revision>0),
 state text NOT NULL CHECK(state IN ('prepared','cancelled','purged')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(asset_id,purge_id)
);
CREATE UNIQUE INDEX asset_purge_active ON canvas.asset_purge_fence(asset_id)
 WHERE state IN ('prepared','purged');

CREATE TABLE canvas.mcp_call_receipt (
 run_id uuid NOT NULL,
 submission_id uuid NOT NULL,
 call_id uuid NOT NULL,
 actor_id uuid NOT NULL,
 document_id uuid NOT NULL REFERENCES canvas.document(id),
 input_sha256 text NOT NULL CHECK(input_sha256 ~ '^[0-9a-f]{64}$'),
 receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt)='object'),
 PRIMARY KEY(run_id,submission_id,call_id)
);
