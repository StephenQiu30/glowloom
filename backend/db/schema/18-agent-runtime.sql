-- Agent runtime storage (NestJS + Pi + Kysely service control & context tables).
-- Zero runtime DDL; all schema declarations live exclusively in schema.sql.
CREATE SCHEMA agent;
GRANT USAGE ON SCHEMA agent TO glowloom_agent;

-- Agent service control metadata (managed by Prisma 7 + @prisma/adapter-pg; DDL solely owned by schema.sql).
CREATE TABLE agent.service_sessions (
    id uuid PRIMARY KEY,
    actor_id uuid NOT NULL,
    org_id uuid NOT NULL,
    scope_id uuid NOT NULL,
    project_id uuid NOT NULL,
    canvas_id uuid,
    title text NOT NULL,
    request_id uuid NOT NULL,
    content_hash text NOT NULL,
    execution_revision bigint NOT NULL DEFAULT 0 CHECK (execution_revision >= 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    last_input_at timestamptz,
    pinned boolean NOT NULL DEFAULT false,
    archived_at timestamptz,
    UNIQUE (actor_id, project_id, request_id)
);
CREATE INDEX service_sessions_owner ON agent.service_sessions(actor_id, project_id, created_at DESC, id);
CREATE INDEX service_sessions_input ON agent.service_sessions(actor_id, project_id, last_input_at DESC, id);

CREATE TABLE agent.skill_revisions (
    digest text PRIMARY KEY CHECK (digest ~ '^[a-f0-9]{64}$'),
    bundle jsonb NOT NULL
);
REVOKE ALL ON agent.skill_revisions FROM PUBLIC;
GRANT SELECT, INSERT ON agent.skill_revisions TO glowloom_agent;

CREATE TABLE agent.service_runs (
    id uuid PRIMARY KEY,
    session_id uuid NOT NULL REFERENCES agent.service_sessions(id),
    request_id uuid NOT NULL,
    content_hash text NOT NULL,
    goal text NOT NULL,
    manifest jsonb NOT NULL,
    skill_revisions jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(skill_revisions) = 'array'),
    prompt_revisions jsonb NOT NULL CHECK (jsonb_typeof(prompt_revisions) = 'object'),
    submission_id uuid NOT NULL,
    accepted_revision bigint NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting_approval', 'completed', 'failed', 'cancelled')),
    lease_owner text,
    lease_until timestamptz,
    workflow_run_id text,
    error_code text,
    max_model_requests integer NOT NULL DEFAULT 24 CHECK (max_model_requests > 0),
    used_model_requests integer NOT NULL DEFAULT 0 CHECK (used_model_requests >= 0),
    max_tool_steps integer NOT NULL DEFAULT 32 CHECK (max_tool_steps > 0),
    used_tool_steps integer NOT NULL DEFAULT 0 CHECK (used_tool_steps >= 0),
    input jsonb,
    retry_of_run_id uuid REFERENCES agent.service_runs(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    completed_at timestamptz,
    UNIQUE (session_id, request_id)
);
CREATE INDEX service_runs_history ON agent.service_runs(session_id, accepted_revision DESC, id);
CREATE INDEX service_runs_active_lease ON agent.service_runs(status, lease_until) WHERE status IN ('queued', 'running');

CREATE TABLE agent.service_run_events (
    run_id uuid NOT NULL REFERENCES agent.service_runs(id) ON DELETE CASCADE,
    seq bigint NOT NULL CHECK (seq > 0),
    event_type text NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (run_id, seq)
);

CREATE TABLE agent.service_public_messages (
    run_id uuid NOT NULL REFERENCES agent.service_runs(id) ON DELETE CASCADE,
    seq bigint NOT NULL CHECK (seq > 0),
    part_index integer NOT NULL DEFAULT 0,
    message_id uuid NOT NULL,
    kind text NOT NULL,
    content text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (run_id, seq, part_index)
);
CREATE INDEX service_public_messages_history ON agent.service_public_messages(run_id, seq DESC, part_index DESC);
CREATE INDEX service_public_messages_identity ON agent.service_public_messages(run_id, message_id, part_index);

CREATE TABLE agent.service_control_inbox (
    decision_id uuid PRIMARY KEY,
    root_run_id uuid NOT NULL REFERENCES agent.service_runs(id) ON DELETE CASCADE,
    authorization_revision bigint NOT NULL,
    content_hash text NOT NULL,
    input jsonb NOT NULL,
    receipt jsonb,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (root_run_id, authorization_revision)
);
CREATE INDEX service_control_pending ON agent.service_control_inbox(root_run_id, authorization_revision) WHERE receipt IS NULL;

REVOKE ALL ON agent.service_sessions, agent.service_runs, agent.service_run_events, agent.service_public_messages, agent.service_control_inbox FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON agent.service_sessions, agent.service_runs, agent.service_control_inbox TO glowloom_agent;
GRANT SELECT, INSERT ON agent.service_run_events, agent.service_public_messages TO glowloom_agent;

-- Context engineering persistence: interval compaction summaries, explicit preferences, and per-run context manifests.
CREATE TABLE agent.context_summaries (
    id uuid PRIMARY KEY,
    session_id uuid NOT NULL REFERENCES agent.service_sessions(id) ON DELETE CASCADE,
    actor_id uuid NOT NULL,
    project_id uuid NOT NULL,
    from_seq bigint NOT NULL CHECK (from_seq > 0),
    through_seq bigint NOT NULL CHECK (through_seq >= from_seq),
    input_digest text NOT NULL CHECK (input_digest ~ '^[a-f0-9]{64}$'),
    summary_json jsonb NOT NULL CHECK (jsonb_typeof(summary_json) = 'object'),
    evidence_refs jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(evidence_refs) = 'array'),
    model_key text NOT NULL,
    prompt_digest text NOT NULL CHECK (prompt_digest ~ '^[a-f0-9]{64}$'),
    invalidated_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (session_id, from_seq, through_seq, input_digest)
);
CREATE INDEX context_summaries_active_idx ON agent.context_summaries(session_id, through_seq DESC) WHERE invalidated_at IS NULL;

CREATE TABLE agent.user_preferences (
    id uuid PRIMARY KEY,
    actor_id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid,
    scope text NOT NULL CHECK (scope IN ('actor', 'project')),
    pref_key text NOT NULL,
    pref_value text NOT NULL,
    source_run_id uuid REFERENCES agent.service_runs(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    deleted_at timestamptz,
    CHECK ((scope = 'actor' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
);
CREATE UNIQUE INDEX user_preferences_active_actor_idx ON agent.user_preferences(actor_id, org_id, pref_key) WHERE scope = 'actor' AND deleted_at IS NULL;
CREATE UNIQUE INDEX user_preferences_active_project_idx ON agent.user_preferences(actor_id, org_id, project_id, pref_key) WHERE scope = 'project' AND deleted_at IS NULL;

CREATE TABLE agent.context_manifests (
    run_id uuid PRIMARY KEY REFERENCES agent.service_runs(id) ON DELETE CASCADE,
    session_id uuid NOT NULL REFERENCES agent.service_sessions(id) ON DELETE CASCADE,
    model_key text NOT NULL,
    reasoning_effort text NOT NULL DEFAULT 'none' CHECK (reasoning_effort IN ('none', 'low', 'medium', 'high')),
    token_budget jsonb NOT NULL CHECK (jsonb_typeof(token_budget) = 'object'),
    manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'object'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

REVOKE ALL ON agent.context_summaries, agent.user_preferences, agent.context_manifests FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON agent.context_summaries, agent.user_preferences TO glowloom_agent;
GRANT SELECT, INSERT ON agent.context_manifests TO glowloom_agent;

-- Agent AI Runtime Gateway durable idempotency & immutable attempt ledger (Design 54).
CREATE TABLE agent.gateway_dispatches (
    id uuid PRIMARY KEY,
    request_id uuid NOT NULL,
    scope_id uuid NOT NULL,
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    project_id uuid,
    run_id uuid REFERENCES agent.service_runs(id) ON DELETE SET NULL,
    idempotency_key text NOT NULL,
    input_hash text NOT NULL CHECK (input_hash ~ '^[a-f0-9]{64}$'),
    model_key text NOT NULL,
    protocol text NOT NULL,
    model_release_id uuid,
    freeze_id uuid,
    status text NOT NULL DEFAULT 'admitted' CHECK (status IN ('admitted', 'dispatching', 'succeeded', 'failed', 'unknown', 'cancelled')),
    settlement_status text NOT NULL DEFAULT 'pending' CHECK (settlement_status IN ('pending', 'settled', 'reconciliation_required')),
    final_attempt_id uuid,
    error_code text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    completed_at timestamptz,
    UNIQUE (scope_id, idempotency_key)
);
CREATE INDEX gateway_dispatches_run_idx ON agent.gateway_dispatches(run_id, created_at DESC) WHERE run_id IS NOT NULL;
CREATE INDEX gateway_dispatches_recovery_idx ON agent.gateway_dispatches(status, updated_at) WHERE status IN ('admitted', 'dispatching', 'unknown');

CREATE TABLE agent.gateway_attempts (
    id uuid PRIMARY KEY,
    dispatch_id uuid NOT NULL REFERENCES agent.gateway_dispatches(id) ON DELETE CASCADE,
    attempt_no integer NOT NULL CHECK (attempt_no > 0),
    channel_id uuid NOT NULL,
    provider_id text NOT NULL,
    upstream_model_id text NOT NULL,
    credential_version text NOT NULL,
    purchase_revision bigint NOT NULL CHECK (purchase_revision >= 0),
    embedding_vector jsonb CHECK (embedding_vector IS NULL OR jsonb_typeof(embedding_vector)='array'),
    status text NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared', 'dispatched', 'succeeded', 'failed', 'unknown', 'cancelled')),
    provider_request_id text,
    finish_reason text,
    raw_usage jsonb,
    normalized_usage jsonb,
    error_code text,
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    finished_at timestamptz,
    UNIQUE (dispatch_id, attempt_no)
);
CREATE INDEX gateway_attempts_dispatch_idx ON agent.gateway_attempts(dispatch_id, attempt_no DESC);
CREATE INDEX gateway_attempts_unknown_idx ON agent.gateway_attempts(status, started_at) WHERE status IN ('prepared', 'dispatched', 'unknown');

REVOKE ALL ON agent.gateway_dispatches, agent.gateway_attempts FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON agent.gateway_dispatches, agent.gateway_attempts TO glowloom_agent;
