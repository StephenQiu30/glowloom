-- Versioned cloud provider expansion; existing connection snapshots stay pinned.

-- Project recycle retention worker (metadata only until explicitly scheduled).
CREATE TABLE workspace.project_retention_job (
 project_id uuid NOT NULL REFERENCES workspace.project(id),
 org_id uuid NOT NULL,
 owner_scope_id uuid NOT NULL,
 deleted_revision bigint NOT NULL CHECK(deleted_revision>0),
 purge_after timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed','skipped')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 last_error text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 completed_at timestamptz,
 PRIMARY KEY(project_id,deleted_revision)
);
CREATE INDEX project_retention_pending ON workspace.project_retention_job(purge_after,project_id) WHERE status='pending';
CREATE INDEX project_recycle_expiry ON workspace.project(purge_after,id) WHERE is_delete;
GRANT SELECT,INSERT,UPDATE ON workspace.project_retention_job TO glowloom_app;
-- Only the internal retention transaction uses these; media entities and blobs are retained.
GRANT DELETE ON canvas.edge,canvas.node TO glowloom_app;
GRANT UPDATE(response_body) ON canvas.save_receipt TO glowloom_app;
GRANT DELETE ON workspace.prompt_draft TO glowloom_app;
GRANT UPDATE ON workspace.prompt_draft_receipt TO glowloom_app;

\ir canvas/collaboration.sql
\ir canvas/room.sql
GRANT SELECT,INSERT,UPDATE,DELETE ON canvas.room_lease TO glowloom_app;
GRANT SELECT,INSERT,DELETE ON canvas.collab_checkpoint TO glowloom_app;
GRANT SELECT,INSERT,UPDATE ON canvas.collab_field_version TO glowloom_app;
GRANT SELECT,INSERT,UPDATE ON canvas.collab_document TO glowloom_app;
GRANT SELECT,INSERT ON canvas.collab_update,canvas.collab_receipt TO glowloom_app;
GRANT SELECT,INSERT ON canvas.collab_version,canvas.collab_control_receipt TO glowloom_app;

-- Capability only: preview and explicitly select each historical job via the
-- project-copy-primary operator command. Never infer primary IDs in bulk SQL.
CREATE TABLE workspace.project_copy_primary_repair (
 job_id uuid PRIMARY KEY REFERENCES workspace.project_copy_job(id),
 org_id uuid NOT NULL REFERENCES workspace.organization(id),
 target_project_id uuid NOT NULL REFERENCES workspace.project(id),
 source_document_id uuid NOT NULL,
 target_document_id uuid NOT NULL,
 review_hash text NOT NULL CHECK(review_hash ~ '^[0-9a-f]{64}$'),
 before_revision bigint NOT NULL CHECK(before_revision > 0),
 after_revision bigint NOT NULL CHECK(after_revision = before_revision + 1),
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 500),
 operator_name text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON workspace.project_copy_primary_repair FROM PUBLIC, glowloom_app;

ALTER TABLE catalog.model_release ADD CONSTRAINT model_release_onboarding_check_fkey FOREIGN KEY(onboarding_check_id) REFERENCES catalog.provider_check(id);
ALTER TABLE catalog.provider_check ADD CONSTRAINT provider_check_model_fkey FOREIGN KEY(model_id) REFERENCES catalog.model_profile(id);
ALTER TABLE catalog.provider_check ADD CONSTRAINT provider_check_model_version_fkey FOREIGN KEY(model_version_id) REFERENCES catalog.model_profile_version(id);
