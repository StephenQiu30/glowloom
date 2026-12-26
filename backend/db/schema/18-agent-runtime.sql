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

-- An operation is linked only after Go verifies the original creation receipt.
-- Its prompt, parameters, media and settlement stay with the execution owner.
CREATE TABLE agent.service_session_operations (
    operation_id uuid PRIMARY KEY,
    session_id uuid NOT NULL REFERENCES agent.service_sessions(id),
    creation_type text NOT NULL CHECK (creation_type IN ('image','video','music','audio','avatar','motion')),
    accepted_at timestamptz NOT NULL
);
CREATE INDEX service_session_operations_history ON agent.service_session_operations(session_id, accepted_at DESC, operation_id DESC);
GRANT SELECT, INSERT ON agent.service_session_operations TO glowloom_agent;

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
CREATE INDEX service_runs_chronology ON agent.service_runs(session_id, created_at DESC, id DESC);
CREATE INDEX service_runs_active_lease ON agent.service_runs(status, lease_until) WHERE status IN ('queued', 'running');

-- Private execution checkpoints. Public events carry only a bounded projection.
CREATE TABLE agent.remote_tasks (
    run_id uuid NOT NULL REFERENCES agent.service_runs(id) ON DELETE CASCADE,
    delegation_id uuid NOT NULL,
    checkpoint jsonb NOT NULL CHECK (jsonb_typeof(checkpoint) = 'object'),
    PRIMARY KEY (run_id, delegation_id)
);
REVOKE ALL ON agent.remote_tasks FROM PUBLIC;
GRANT SELECT, INSERT ON agent.remote_tasks TO glowloom_agent;
GRANT UPDATE (checkpoint) ON agent.remote_tasks TO glowloom_agent;

CREATE TABLE agent.plan_steps (
    run_id uuid NOT NULL REFERENCES agent.service_runs(id) ON DELETE CASCADE,
    plan_id text NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    step_id text NOT NULL,
    ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 5),
    definition jsonb NOT NULL,
    capability_digest text NOT NULL,
    operations jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(operations) = 'object'),
    state text NOT NULL CHECK (state IN ('pending','ready','running','completed','failed','skipped','waiting_approval')),
    output_text text,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (run_id, plan_id, version, step_id),
    UNIQUE (run_id, version, ordinal),
    CHECK ((state = 'completed') = (output_text IS NOT NULL))
);
REVOKE ALL ON agent.plan_steps FROM PUBLIC;
GRANT SELECT, INSERT ON agent.plan_steps TO glowloom_agent;
GRANT UPDATE (state, output_text, operations, updated_at) ON agent.plan_steps TO glowloom_agent;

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
    -- Terminal technical outcome awaiting a Go acknowledgement. The original
    -- attempt owns all counters. A pending report can never reissue a purchase.
    pending_report text CHECK (pending_report IN ('succeeded','failed','unknown','cancelled','failed_pre_send')),
    final_attempt_id uuid,
    error_code text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    completed_at timestamptz,
    CHECK (pending_report IS NULL OR (freeze_id IS NOT NULL AND freeze_id=id AND completed_at IS NOT NULL
       AND (final_attempt_id IS NOT NULL OR (pending_report='failed_pre_send' AND error_code='no_healthy_channel')))),
    UNIQUE (scope_id, idempotency_key)
);
CREATE INDEX gateway_dispatches_report_idx ON agent.gateway_dispatches(updated_at,id) WHERE pending_report IS NOT NULL;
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

-- Unified Agent HITL interrupts & policy configurations (Design 58 §3.2).
CREATE TABLE agent.agent_interrupts (
    id uuid PRIMARY KEY,
    run_id uuid NOT NULL REFERENCES agent.service_runs(id) ON DELETE CASCADE,
    session_id uuid NOT NULL REFERENCES agent.service_sessions(id) ON DELETE CASCADE,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    step_id text,
    tool_call_id text,
    kind text NOT NULL CHECK (kind IN ('clarification', 'plan_review', 'action_approval', 'checkpoint_handoff')),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved', 'expired', 'cancelled')),
    title text NOT NULL,
    summary text NOT NULL DEFAULT '',
    schema_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(schema_json) = 'object'),
    payload_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload_json) = 'object'),
    allowed_actions jsonb NOT NULL DEFAULT '["approve","cancel"]' CHECK (jsonb_typeof(allowed_actions) = 'array'),
    checkpoint_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(checkpoint_json) = 'object'),
    decision_id uuid,
    resolution_action text CHECK (resolution_action IS NULL OR resolution_action IN ('approve', 'edit', 'provide_input', 'reject_with_feedback', 'cancel')),
    resolution_payload_json jsonb,
    resolved_by uuid,
    resolved_at timestamptz,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX agent_interrupts_run_status_idx ON agent.agent_interrupts(run_id, status);
CREATE INDEX agent_interrupts_project_idx ON agent.agent_interrupts(project_id, created_at DESC);
CREATE INDEX agent_interrupts_pending_expiry_idx ON agent.agent_interrupts(status, expires_at) WHERE status = 'pending';
CREATE UNIQUE INDEX agent_interrupts_run_decision_uidx ON agent.agent_interrupts(run_id, decision_id) WHERE decision_id IS NOT NULL;

CREATE TABLE agent.hitl_policies (
    id uuid PRIMARY KEY,
    scope_type text NOT NULL CHECK (scope_type IN ('global', 'project', 'session')),
    scope_id text NOT NULL,
    mode text NOT NULL DEFAULT 'balanced' CHECK (mode IN ('strict', 'balanced', 'autonomous')),
    require_plan_review_min_steps integer NOT NULL DEFAULT 3 CHECK (require_plan_review_min_steps >= 1 AND require_plan_review_min_steps <= 20),
    auto_approve_tool_names jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(auto_approve_tool_names) = 'array'),
    force_interrupt_tool_names jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(force_interrupt_tool_names) = 'array'),
    interrupt_timeout_sec integer NOT NULL DEFAULT 1800 CHECK (interrupt_timeout_sec >= 60 AND interrupt_timeout_sec <= 86400),
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (scope_type, scope_id)
);

-- Dynamic zero-hardcoded Evals persistence (Design 58 §3.3).
CREATE TABLE agent.eval_datasets (
    id uuid PRIMARY KEY,
    slug text NOT NULL UNIQUE,
    name text NOT NULL,
    description text NOT NULL DEFAULT '',
    domain text NOT NULL CHECK (domain IN ('ingestion', 'routing', 'retrieval', 'hitl', 'e2e')),
    active boolean NOT NULL DEFAULT true,
    version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE agent.eval_cases (
    id uuid PRIMARY KEY,
    dataset_id uuid NOT NULL REFERENCES agent.eval_datasets(id) ON DELETE CASCADE,
    title text NOT NULL,
    tags jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(tags) = 'array'),
    source_type text NOT NULL DEFAULT 'manual' CHECK (source_type IN ('manual', 'captured_from_run')),
    source_run_id uuid REFERENCES agent.service_runs(id) ON DELETE SET NULL,
    input_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(input_json) = 'object'),
    expectations_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(expectations_json) = 'object'),
    rubric_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(rubric_json) = 'object'),
    active boolean NOT NULL DEFAULT true,
    version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX eval_cases_dataset_active_idx ON agent.eval_cases(dataset_id, active, created_at DESC);

CREATE TABLE agent.eval_suites (
    id uuid PRIMARY KEY,
    slug text NOT NULL UNIQUE,
    name text NOT NULL,
    description text NOT NULL DEFAULT '',
    dataset_id uuid NOT NULL REFERENCES agent.eval_datasets(id) ON DELETE CASCADE,
    graders_json jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(graders_json) = 'array'),
    thresholds_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(thresholds_json) = 'object'),
    judge_config_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(judge_config_json) = 'object'),
    baseline_run_id uuid,
    active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE agent.eval_runs (
    id uuid PRIMARY KEY,
    suite_id uuid NOT NULL REFERENCES agent.eval_suites(id) ON DELETE CASCADE,
    trigger_source text NOT NULL DEFAULT 'admin_manual' CHECK (trigger_source IN ('admin_manual', 'ci_api', 'scheduled')),
    triggered_by uuid,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'passed', 'failed', 'error')),
    target_snapshot_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(target_snapshot_json) = 'object'),
    baseline_run_id uuid,
    summary_metrics_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(summary_metrics_json) = 'object'),
    gate_result_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(gate_result_json) = 'object'),
    langfuse_run_name text,
    started_at timestamptz,
    finished_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX eval_runs_suite_created_idx ON agent.eval_runs(suite_id, created_at DESC);

CREATE TABLE agent.eval_results (
    id uuid PRIMARY KEY,
    eval_run_id uuid NOT NULL REFERENCES agent.eval_runs(id) ON DELETE CASCADE,
    case_id uuid NOT NULL REFERENCES agent.eval_cases(id) ON DELETE CASCADE,
    case_version integer NOT NULL DEFAULT 1 CHECK (case_version >= 1),
    passed boolean NOT NULL DEFAULT false,
    overall_score double precision NOT NULL DEFAULT 0 CHECK (overall_score >= 0 AND overall_score <= 1),
    grader_scores_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(grader_scores_json) = 'object'),
    actual_output_json jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(actual_output_json) = 'object'),
    latency_ms integer NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
    total_tokens integer NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
    trace_id text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX eval_results_run_idx ON agent.eval_results(eval_run_id, created_at ASC);

REVOKE ALL ON agent.agent_interrupts, agent.hitl_policies, agent.eval_datasets, agent.eval_cases, agent.eval_suites, agent.eval_runs, agent.eval_results FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON agent.agent_interrupts, agent.hitl_policies, agent.eval_datasets, agent.eval_cases, agent.eval_suites, agent.eval_runs, agent.eval_results TO glowloom_agent;

-- Official @earendil-works/pi-durable partitioned PostgreSQL storage (13-method Storage contract).
-- Pi partitions use a Run ID plus the resume decision when present. Public history remains session-scoped.
-- and multi-replica horizontal scaling. Zero runtime DDL; mirrored in agent/prisma/schema.prisma.
CREATE TABLE agent.pi_durable_metadata (
    partition_key text PRIMARY KEY,
    next_id bigint NOT NULL DEFAULT 2 CHECK (next_id >= 2),
    next_seq bigint NOT NULL DEFAULT 1 CHECK (next_seq >= 1),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE agent.pi_record_ids (
    partition_key text NOT NULL,
    id bigint NOT NULL,
    record_type text NOT NULL CHECK (record_type IN ('conversation', 'entry', 'task', 'submission', 'document')),
    PRIMARY KEY (partition_key, id)
);

CREATE TABLE agent.pi_conversations (
    partition_key text NOT NULL,
    id bigint NOT NULL,
    owner_conversation_id bigint,
    owner_task_id bigint,
    record text NOT NULL,
    PRIMARY KEY (partition_key, id)
);
CREATE INDEX pi_conversations_by_owner_conv ON agent.pi_conversations (partition_key, owner_conversation_id, id);
CREATE INDEX pi_conversations_by_owner_task ON agent.pi_conversations (partition_key, owner_task_id, id);

CREATE TABLE agent.pi_entries (
    partition_key text NOT NULL,
    id bigint NOT NULL,
    conversation_id bigint NOT NULL,
    head bigint,
    commit_seq bigint NOT NULL,
    record text NOT NULL,
    PRIMARY KEY (partition_key, id)
);
CREATE INDEX pi_entries_by_conv ON agent.pi_entries (partition_key, conversation_id, id DESC);
CREATE INDEX pi_entries_heads_by_conv ON agent.pi_entries (partition_key, conversation_id, id DESC) WHERE head IS NOT NULL;

CREATE TABLE agent.pi_tasks (
    partition_key text NOT NULL,
    id bigint NOT NULL,
    conversation_id bigint NOT NULL,
    kind text NOT NULL,
    status text NOT NULL CHECK (status IN ('pending', 'running', 'waiting', 'sleeping', 'completing', 'terminal')),
    abort_requested boolean NOT NULL DEFAULT false,
    background boolean NOT NULL DEFAULT false,
    record text NOT NULL,
    PRIMARY KEY (partition_key, id)
);
CREATE INDEX pi_tasks_by_status ON agent.pi_tasks (partition_key, status, id);
CREATE INDEX pi_tasks_by_conv ON agent.pi_tasks (partition_key, conversation_id, id);
CREATE INDEX pi_tasks_by_kind ON agent.pi_tasks (partition_key, kind, id);
CREATE INDEX pi_tasks_by_abort ON agent.pi_tasks (partition_key, abort_requested, id);
CREATE INDEX pi_tasks_by_bg ON agent.pi_tasks (partition_key, background, id);

CREATE TABLE agent.pi_submissions (
    partition_key text NOT NULL,
    id bigint NOT NULL,
    conversation_id bigint NOT NULL,
    request_id text,
    status text NOT NULL CHECK (status IN ('queued', 'placed', 'done', 'unanswered')),
    record text NOT NULL,
    PRIMARY KEY (partition_key, id)
);
CREATE INDEX pi_submissions_by_request ON agent.pi_submissions (partition_key, conversation_id, request_id);
CREATE INDEX pi_submissions_by_conv ON agent.pi_submissions (partition_key, conversation_id, id);
CREATE INDEX pi_submissions_by_status ON agent.pi_submissions (partition_key, status, id);

CREATE TABLE agent.pi_documents (
    partition_key text NOT NULL,
    id bigint NOT NULL,
    kind text NOT NULL,
    family boolean NOT NULL DEFAULT false,
    key_value text NOT NULL,
    scope_kind text NOT NULL CHECK (scope_kind IN ('session', 'conversation', 'task')),
    owner_id bigint NOT NULL,
    created_at bigint NOT NULL,
    retired_at bigint,
    record text NOT NULL,
    PRIMARY KEY (partition_key, id)
);
CREATE INDEX pi_documents_by_address
    ON agent.pi_documents (partition_key, kind, scope_kind, owner_id, family, key_value, created_at DESC, retired_at);
CREATE INDEX pi_documents_by_scope ON agent.pi_documents (partition_key, scope_kind, owner_id, id);
CREATE INDEX pi_documents_by_scope_kind ON agent.pi_documents (partition_key, scope_kind, owner_id, kind, id);

CREATE TABLE agent.pi_document_revisions (
    partition_key text NOT NULL,
    document_id bigint NOT NULL,
    seq bigint NOT NULL,
    kind text NOT NULL CHECK (kind IN ('base', 'delta')),
    version integer NOT NULL,
    content text NOT NULL,
    PRIMARY KEY (partition_key, document_id, seq)
);
CREATE INDEX pi_doc_revisions_by_kind ON agent.pi_document_revisions (partition_key, document_id, kind, seq DESC);

REVOKE ALL ON agent.pi_durable_metadata, agent.pi_record_ids, agent.pi_conversations, agent.pi_entries, agent.pi_tasks, agent.pi_submissions, agent.pi_documents, agent.pi_document_revisions FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON agent.pi_durable_metadata, agent.pi_record_ids, agent.pi_conversations, agent.pi_entries, agent.pi_tasks, agent.pi_submissions, agent.pi_documents, agent.pi_document_revisions TO glowloom_agent;
