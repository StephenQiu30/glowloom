-- Agent business authorization.
CREATE SCHEMA agent_business;
CREATE TABLE agent_business.run_authorization (
 root_run_id uuid PRIMARY KEY, session_id uuid NOT NULL, submission_id uuid NOT NULL,
 request_id uuid NOT NULL, content_hash text NOT NULL, scope jsonb NOT NULL,
 budget_micros bigint NOT NULL CHECK(budget_micros>=0), reserved_micros bigint NOT NULL DEFAULT 0 CHECK(reserved_micros>=0),
 authorization_revision bigint NOT NULL DEFAULT 1 CHECK(authorization_revision>0),owner_epoch bigint NOT NULL DEFAULT 0,
 barrier boolean NOT NULL DEFAULT false, terminal boolean NOT NULL DEFAULT false,
 current_decision_id uuid, current_proposal_id uuid, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(session_id,request_id)
);
CREATE TABLE agent_business.execution_grant (
 grant_id uuid PRIMARY KEY,root_run_id uuid NOT NULL REFERENCES agent_business.run_authorization(root_run_id),
 submission_id uuid NOT NULL,owner_epoch bigint NOT NULL,authorization_revision bigint NOT NULL,expires_at timestamptz NOT NULL,
 audience text NOT NULL DEFAULT 'agent-business' CHECK(audience IN ('agent-business','canvas'))
);
CREATE UNIQUE INDEX execution_grant_business_scope_key ON agent_business.execution_grant(root_run_id,submission_id,owner_epoch,authorization_revision)
 WHERE audience='agent-business';
CREATE INDEX execution_grant_canvas_scope_expiry_idx ON agent_business.execution_grant(root_run_id,submission_id,owner_epoch,authorization_revision,expires_at DESC)
 WHERE audience='canvas';
CREATE TABLE agent_business.control_decision (
 decision_id uuid PRIMARY KEY, root_run_id uuid NOT NULL REFERENCES agent_business.run_authorization(root_run_id),
 request_id uuid NOT NULL,input_hash text NOT NULL,authorization_revision bigint NOT NULL,
 action text NOT NULL CHECK(action IN ('approve','reject','pause','resume','stop')),body jsonb NOT NULL,
 delivery_state text NOT NULL DEFAULT 'pending' CHECK(delivery_state IN ('pending','leased','applied','superseded')),
 attempts integer NOT NULL DEFAULT 0,next_attempt_at timestamptz NOT NULL DEFAULT now(),lease_until timestamptz,
 applied_receipt jsonb,UNIQUE(root_run_id,request_id),UNIQUE(root_run_id,authorization_revision)
);
CREATE INDEX agent_business_decision_delivery ON agent_business.control_decision(next_attempt_at) WHERE delivery_state IN ('pending','leased');
CREATE TABLE agent_business.quiesced_receipt (
 decision_id uuid PRIMARY KEY REFERENCES agent_business.control_decision(decision_id),receipt_id uuid NOT NULL UNIQUE,
 root_run_id uuid NOT NULL REFERENCES agent_business.run_authorization(root_run_id),continuation_id uuid NOT NULL,
 owner_epoch bigint NOT NULL,authorization_revision bigint NOT NULL,grant_id uuid NOT NULL REFERENCES agent_business.execution_grant(grant_id),
 UNIQUE(root_run_id,continuation_id)
);
CREATE TABLE agent_business.proposal (
 proposal_id uuid PRIMARY KEY,root_run_id uuid NOT NULL REFERENCES agent_business.run_authorization(root_run_id),
 request_id uuid NOT NULL,input_hash text NOT NULL,candidate_hash text NOT NULL,body jsonb NOT NULL,
 authorization_revision bigint NOT NULL, UNIQUE(root_run_id,request_id)
);
CREATE TABLE agent_business.call_receipt (
 receipt_id uuid PRIMARY KEY,root_run_id uuid NOT NULL REFERENCES agent_business.run_authorization(root_run_id),submission_id uuid NOT NULL,
 task_id text NOT NULL,call_id text NOT NULL,checkpoint_id text NOT NULL,attempt bigint NOT NULL CHECK(attempt>0),contract_version text NOT NULL,
 input_hash text NOT NULL,kind text NOT NULL,name text NOT NULL,max_micros bigint NOT NULL CHECK(max_micros>=0),
 status text NOT NULL CHECK(status IN ('in_flight','completed','failed','unknown')),result jsonb NOT NULL DEFAULT '{}',cost_micros bigint NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(root_run_id,submission_id,task_id,call_id,checkpoint_id,attempt,contract_version)
);
CREATE INDEX agent_canvas_draft_delivery_idx ON agent_business.call_receipt ((result->>'command_id'),(result->>'canvas_id'))
 WHERE name='canvas_append_drafts' AND result->>'status'='written';
CREATE INDEX agent_canvas_draft_nodes_idx ON agent_business.call_receipt ((result->>'canvas_id'))
 WHERE name='canvas_append_drafts' AND result->>'status'='written';
CREATE TABLE agent_business.canvas_field_decision (
 receipt_id uuid PRIMARY KEY REFERENCES agent_business.call_receipt(receipt_id),
 decision text NOT NULL CHECK (decision IN ('adopted','discarded')),
 content_revision bigint, commit_seq bigint, decided_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((decision='adopted' AND content_revision IS NOT NULL AND commit_seq IS NOT NULL)
     OR (decision='discarded' AND content_revision IS NULL AND commit_seq IS NULL))
);
-- Author-reviewed, source-ordered production settings for one formal episode.
CREATE TABLE agent_business.episode_production (
 episode_id uuid PRIMARY KEY REFERENCES script.episode(id),
 revision bigint NOT NULL CHECK (revision > 0),
 structure_id uuid REFERENCES script.episode_structure(id),
 continuity text NOT NULL CHECK (continuity ~ '^[0-9a-f]{64}$'),
 definitions jsonb NOT NULL CHECK (jsonb_typeof(definitions)='array'),
 scenes jsonb NOT NULL CHECK (jsonb_typeof(scenes)='array')
);
-- A source publication retains its original call/grant identity across I/O and restarts.
CREATE TABLE agent_business.source_authorization (
 receipt_id uuid PRIMARY KEY REFERENCES agent_business.call_receipt(receipt_id) ON DELETE CASCADE,
 grant_id uuid NOT NULL REFERENCES agent_business.execution_grant(grant_id),
 source_hash text NOT NULL CHECK(source_hash ~ '^[a-f0-9]{64}$')
);
CREATE TABLE agent_business.skill_version (
 skill_id uuid NOT NULL,version text NOT NULL,resource_hash text NOT NULL,owner_actor_id uuid NOT NULL,org_id uuid NOT NULL,scope_id uuid NOT NULL,
 name text NOT NULL,description text NOT NULL,body text NOT NULL,resources jsonb NOT NULL DEFAULT '{}',enabled boolean NOT NULL DEFAULT true,
 PRIMARY KEY(skill_id,version),CHECK(length(body)<=262144)
);
REVOKE ALL ON SCHEMA agent_business FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA agent_business FROM PUBLIC;
-- Application roles must already exist; this fragment never creates login credentials.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='glowloom_app') THEN
  GRANT USAGE ON SCHEMA agent_business TO glowloom_app;
  GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA agent_business TO glowloom_app;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='glowloom_agent') THEN
  REVOKE ALL ON SCHEMA agent_business FROM glowloom_agent;
  REVOKE ALL ON ALL TABLES IN SCHEMA agent_business FROM glowloom_agent;
 END IF;
END $$;
-- Durable import identity is separate from immutable resource identity.
ALTER TABLE agent_business.skill_version ADD COLUMN request_id uuid;
ALTER TABLE agent_business.skill_version ADD COLUMN source_kind text NOT NULL DEFAULT 'private' CHECK (source_kind IN ('builtin', 'marketplace', 'team', 'project', 'private'));
ALTER TABLE agent_business.skill_version ADD COLUMN project_id uuid;
ALTER TABLE agent_business.skill_version ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object');
ALTER TABLE agent_business.skill_version ADD COLUMN published_at timestamptz;
ALTER TABLE agent_business.skill_version ADD COLUMN revoked_at timestamptz;
CREATE UNIQUE INDEX agent_business_skill_import_request ON agent_business.skill_version(owner_actor_id,org_id,scope_id,request_id);
CREATE INDEX agent_business_skill_catalog_idx ON agent_business.skill_version(source_kind, enabled, name) WHERE revoked_at IS NULL;
-- Immutable authorized Skill pins are business scope, not Harness execution state.
ALTER TABLE agent_business.run_authorization ADD COLUMN skill_pins jsonb NOT NULL DEFAULT '[]';
-- Go freezes the admitted model selection independently of Node's manifest.
ALTER TABLE agent_business.run_authorization ADD COLUMN model_selection jsonb NOT NULL DEFAULT '{}';
