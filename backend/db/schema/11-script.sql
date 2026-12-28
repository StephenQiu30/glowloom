CREATE TABLE script.action_line (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    scene_id uuid NOT NULL,
    line_key uuid NOT NULL,
    seq_no integer NOT NULL,
    content text NOT NULL,
    span_start integer NOT NULL,
    span_end integer NOT NULL,
    CONSTRAINT action_line_check CHECK ((span_end > span_start)),
    CONSTRAINT action_line_seq_no_check CHECK ((seq_no > 0))
);

CREATE TABLE script.command (
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    action text NOT NULL,
    request_hash text NOT NULL,
    plan jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT command_plan_check CHECK ((jsonb_typeof(plan) = 'object'::text AND octet_length(plan::text) <= 113246208)),
    CONSTRAINT command_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE script.command_result (
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    response jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT command_result_response_check CHECK ((jsonb_typeof(response) = 'object'::text))
);

CREATE TABLE script.command_state (
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    id uuid NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    status text NOT NULL,
    failure_code text DEFAULT ''::text NOT NULL,
    cancellation_requested boolean DEFAULT false NOT NULL,
    needs_reconciliation boolean DEFAULT false NOT NULL,
    io_owner_id uuid,
    io_state text DEFAULT 'idle'::text NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT command_state_io_state_check CHECK ((io_state = ANY (ARRAY['idle'::text, 'running'::text, 'ended'::text, 'unknown'::text]))),
    CONSTRAINT command_state_revision_check CHECK ((revision > 0)),
    CONSTRAINT command_state_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'completed'::text, 'cancelled'::text])))
);

CREATE TABLE script.copy_object_intent (
    target_key text NOT NULL,
    snapshot_id uuid NOT NULL,
    source_key text NOT NULL,
    sha256 text NOT NULL,
    byte_size bigint NOT NULL,
    mime text NOT NULL,
    CONSTRAINT copy_object_intent_byte_size_check CHECK (((byte_size >= 0) AND (byte_size <= 37748736))),
    CONSTRAINT copy_object_intent_check CHECK ((source_key <> target_key)),
    CONSTRAINT copy_object_intent_sha256_check CHECK ((sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE script.copy_object_state (
    target_key text NOT NULL,
    put_started boolean NOT NULL,
    confirmed boolean NOT NULL,
    removed boolean NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE script.copy_receipt (
    snapshot_id uuid NOT NULL,
    receipt jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT copy_receipt_receipt_check CHECK ((jsonb_typeof(receipt) = 'object'::text))
);

CREATE TABLE script.copy_snapshot (
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    org_id uuid NOT NULL,
    source_project_id uuid NOT NULL,
    target_project_id uuid NOT NULL,
    manifest jsonb NOT NULL,
    manifest_sha256 text NOT NULL,
    content_sha256 text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT copy_snapshot_check CHECK ((source_project_id <> target_project_id)),
    CONSTRAINT copy_snapshot_content_sha256_check CHECK ((content_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT copy_snapshot_manifest_check CHECK ((jsonb_typeof(manifest) = 'object'::text)),
    CONSTRAINT copy_snapshot_manifest_sha256_check CHECK ((manifest_sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE script.dialogue_line (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    scene_id uuid NOT NULL,
    line_key uuid NOT NULL,
    seq_no integer NOT NULL,
    kind text NOT NULL,
    content text NOT NULL,
    speaker_text text NOT NULL,
    character_id uuid,
    emotion text NOT NULL,
    content_hash text NOT NULL,
    span_start integer NOT NULL,
    span_end integer NOT NULL,
    character_version_id uuid,
    CONSTRAINT dialogue_character_version_pair CHECK (((character_version_id IS NULL) OR (character_id IS NOT NULL))),
    CONSTRAINT dialogue_line_check CHECK ((span_end > span_start)),
    CONSTRAINT dialogue_line_content_hash_check CHECK ((content_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT dialogue_line_kind_check CHECK ((kind = ANY (ARRAY['dialogue'::text, 'voiceover'::text, 'inner'::text]))),
    CONSTRAINT dialogue_line_seq_no_check CHECK ((seq_no > 0))
);

CREATE TABLE script.episode (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    script_version_id uuid NOT NULL,
    split_set_id uuid NOT NULL,
    seq_no integer NOT NULL,
    title text NOT NULL,
    span_start integer NOT NULL,
    span_end integer NOT NULL,
    revision bigint NOT NULL,
    current_structure_id uuid,
    confirmed_structure_id uuid,
    previous_episode_id uuid,
    inherit_status text DEFAULT 'not_inherited'::text NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT episode_check CHECK ((span_end > span_start)),
    CONSTRAINT episode_inherit_status_check CHECK ((inherit_status = ANY (ARRAY['not_inherited'::text, 'pending'::text, 'inherited'::text]))),
    CONSTRAINT episode_revision_check CHECK ((revision > 0)),
    CONSTRAINT episode_seq_no_check CHECK ((seq_no > 0)),
    CONSTRAINT episode_span_start_check CHECK ((span_start >= 0)),
    CONSTRAINT episode_title_check CHECK (((char_length(title) >= 1) AND (char_length(title) <= 512)))
);

CREATE TABLE script.episode_structure (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    episode_id uuid NOT NULL,
    version_no bigint NOT NULL,
    source_hash text NOT NULL,
    document jsonb NOT NULL,
    actor_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT episode_structure_document_check CHECK ((jsonb_typeof(document) = 'object'::text)),
    CONSTRAINT episode_structure_source_hash_check CHECK ((source_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT episode_structure_version_no_check CHECK ((version_no > 0))
);

CREATE TABLE script.import_attempt (
    job_id uuid NOT NULL,
    attempt integer NOT NULL,
    expected_script_revision bigint NOT NULL,
    base_version_id uuid,
    publication_key uuid NOT NULL,
    positions integer[] NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT import_attempt_attempt_check CHECK (((attempt >= 1) AND (attempt <= 100))),
    CONSTRAINT import_attempt_expected_script_revision_check CHECK ((expected_script_revision >= 0))
);

CREATE TABLE script.import_command (
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    job_id uuid NOT NULL,
    action text NOT NULL,
    request_hash text NOT NULL,
    expected_revision bigint NOT NULL,
    event_id uuid NOT NULL,
    event_action text NOT NULL,
    event_attempt integer NOT NULL,
    response jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT import_command_action_check CHECK ((action = ANY (ARRAY['create'::text, 'cancel'::text, 'retry'::text, 'reconcile'::text]))),
    CONSTRAINT import_command_event_action_check CHECK ((event_action = ANY (ARRAY['start'::text, 'cancel'::text, 'reconcile'::text]))),
    CONSTRAINT import_command_expected_revision_check CHECK ((expected_revision >= 0)),
    CONSTRAINT import_command_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT import_command_response_check CHECK ((jsonb_typeof(response) = 'object'::text))
);

CREATE TABLE script.import_file (
    job_id uuid NOT NULL,
    "position" integer NOT NULL,
    source_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    project_id uuid NOT NULL,
    media_revision bigint NOT NULL,
    sha256 text NOT NULL,
    byte_size bigint NOT NULL,
    mime text NOT NULL,
    file_name text NOT NULL,
    CONSTRAINT import_file_byte_size_check CHECK (((byte_size >= 0) AND (byte_size <= 20971520))),
    CONSTRAINT import_file_media_revision_check CHECK ((media_revision > 0)),
    CONSTRAINT import_file_mime_check CHECK ((mime = ANY (ARRAY['text/plain'::text, 'text/markdown'::text, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'::text]))),
    CONSTRAINT import_file_position_check CHECK ((("position" >= 0) AND ("position" <= 199))),
    CONSTRAINT import_file_sha256_check CHECK ((sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE script.import_file_result (
    job_id uuid NOT NULL,
    attempt integer NOT NULL,
    "position" integer NOT NULL,
    result jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT import_file_result_result_check CHECK ((jsonb_typeof(result) = 'object'::text))
);

CREATE TABLE script.import_job (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    actor_role text,
    request_id uuid NOT NULL,
    request_hash text NOT NULL,
    expected_script_revision bigint NOT NULL,
    base_version_id uuid,
    rights_confirmed_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT import_job_actor_role_check CHECK ((actor_role = ANY (ARRAY['admin'::text, 'producer'::text]))),
    CONSTRAINT import_job_expected_script_revision_check CHECK ((expected_script_revision >= 0)),
    CONSTRAINT import_job_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE script.import_publication (
    job_id uuid NOT NULL,
    attempt integer NOT NULL,
    response jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT import_publication_response_check CHECK ((jsonb_typeof(response) = 'object'::text))
);

CREATE TABLE script.import_state (
    job_id uuid NOT NULL,
    revision bigint NOT NULL,
    attempt integer NOT NULL,
    status text NOT NULL,
    stage text NOT NULL,
    latest_script_revision bigint NOT NULL,
    latest_version_id uuid,
    cancellation_requested boolean DEFAULT false NOT NULL,
    reconciliation_requested boolean DEFAULT false NOT NULL,
    needs_reconciliation boolean DEFAULT false NOT NULL,
    failure_code text DEFAULT ''::text NOT NULL,
    io_owner_id uuid,
    io_state text NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT import_state_attempt_check CHECK (((attempt >= 1) AND (attempt <= 100))),
    CONSTRAINT import_state_io_state_check CHECK ((io_state = ANY (ARRAY['idle'::text, 'running'::text, 'ended'::text, 'unknown'::text]))),
    CONSTRAINT import_state_latest_script_revision_check CHECK ((latest_script_revision >= 0)),
    CONSTRAINT import_state_revision_check CHECK ((revision > 0)),
    CONSTRAINT import_state_stage_check CHECK ((stage = ANY (ARRAY['queued'::text, 'extracting'::text, 'normalizing'::text, 'storing'::text, 'committing'::text, 'completed'::text, 'failed'::text, 'cancelling'::text, 'awaiting_reconciliation'::text]))),
    CONSTRAINT import_state_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'partial'::text, 'succeeded'::text, 'failed'::text, 'cancel_requested'::text, 'cancelled'::text])))
);

CREATE TABLE script.object_intent (
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    object_key text NOT NULL,
    sha256 text NOT NULL,
    byte_size bigint NOT NULL,
    mime text NOT NULL,
    object_location_id uuid NOT NULL,
    CONSTRAINT object_intent_byte_size_check CHECK (((byte_size >= 0) AND (byte_size <= 37748736))),
    CONSTRAINT object_intent_sha256_check CHECK ((sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE script.object_state (
    object_key text NOT NULL,
    put_started boolean DEFAULT false NOT NULL,
    confirmed boolean DEFAULT false NOT NULL,
    removed boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    object_location_id uuid NOT NULL
);

CREATE TABLE script.project_state (
    project_id uuid NOT NULL,
    org_id uuid NOT NULL,
    revision bigint NOT NULL,
    draft_version_id uuid NOT NULL,
    adopted_version_id uuid,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT project_state_revision_check CHECK ((revision > 0))
);

CREATE TABLE script.request (
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    action text NOT NULL,
    request_hash text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT request_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE script.review_command (
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    action text NOT NULL,
    request_hash text NOT NULL,
    response jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT review_command_action_check CHECK ((action = ANY (ARRAY['resplit'::text, 'confirm_split'::text, 'save_structure'::text, 'confirm_structure'::text, 'adopt'::text]))),
    CONSTRAINT review_command_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT review_command_response_check CHECK ((jsonb_typeof(response) = 'object'::text))
);

CREATE TABLE script.scene (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    episode_structure_id uuid NOT NULL,
    scene_key uuid NOT NULL,
    seq_no integer NOT NULL,
    heading text NOT NULL,
    location_text text NOT NULL,
    time_of_day text NOT NULL,
    span_start integer NOT NULL,
    span_end integer NOT NULL,
    CONSTRAINT scene_check CHECK ((span_end > span_start)),
    CONSTRAINT scene_seq_no_check CHECK ((seq_no > 0))
);

CREATE TABLE script.script_source (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    source_lineage_id uuid NOT NULL,
    previous_source_id uuid,
    source_revision bigint NOT NULL,
    origin text NOT NULL,
    source_kind text NOT NULL,
    title text NOT NULL,
    status text NOT NULL,
    rights_actor_id uuid NOT NULL,
    rights_confirmed_at timestamp with time zone NOT NULL,
    media_asset_id uuid,
    media_revision bigint,
    media_sha256 text,
    original_key text NOT NULL,
    original_sha256 text NOT NULL,
    original_bytes bigint NOT NULL,
    original_mime text NOT NULL,
    rich_key text NOT NULL,
    rich_sha256 text NOT NULL,
    rich_bytes bigint NOT NULL,
    content_hash text NOT NULL,
    char_count integer NOT NULL,
    provenance jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT script_source_char_count_check CHECK (((char_count >= 0) AND (char_count <= 1500000))),
    CONSTRAINT script_source_check CHECK ((((media_asset_id IS NULL) AND (media_revision IS NULL) AND (media_sha256 IS NULL)) OR ((origin = 'file'::text) AND (media_asset_id IS NOT NULL) AND (media_revision > 0) AND (media_sha256 ~ '^[a-f0-9]{64}$'::text)))),
    CONSTRAINT script_source_check1 CHECK ((((source_revision = 1) AND (previous_source_id IS NULL) AND (source_lineage_id = id)) OR ((source_revision > 1) AND (previous_source_id IS NOT NULL)))),
    CONSTRAINT script_source_content_hash_check CHECK ((content_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT script_source_origin_check CHECK ((origin = ANY (ARRAY['manual'::text, 'beeftv'::text, 'file'::text]))),
    CONSTRAINT script_source_original_bytes_check CHECK (((original_bytes >= 0) AND (original_bytes <= 20971520))),
    CONSTRAINT script_source_original_sha256_check CHECK ((original_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT script_source_provenance_check CHECK ((jsonb_typeof(provenance) = 'object'::text)),
    CONSTRAINT script_source_rich_bytes_check CHECK (((rich_bytes >= 0) AND (rich_bytes <= 8388608))),
    CONSTRAINT script_source_rich_sha256_check CHECK ((rich_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT script_source_source_kind_check CHECK ((source_kind = ANY (ARRAY['chapter'::text, 'episode'::text, 'document'::text]))),
    CONSTRAINT script_source_source_revision_check CHECK ((source_revision > 0)),
    CONSTRAINT script_source_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'ready'::text, 'completed'::text]))),
    CONSTRAINT script_source_title_check CHECK (((char_length(title) >= 1) AND (char_length(title) <= 512)))
);

CREATE TABLE script.script_version (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    version_no bigint NOT NULL,
    source_ids uuid[] NOT NULL,
    source_spans jsonb NOT NULL,
    text_key text NOT NULL,
    text_sha256 text NOT NULL,
    text_bytes bigint NOT NULL,
    rich_key text NOT NULL,
    rich_sha256 text NOT NULL,
    rich_bytes bigint NOT NULL,
    content_hash text NOT NULL,
    document_sha256 text NOT NULL,
    source_manifest_sha256 text NOT NULL,
    char_count integer NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT script_version_char_count_check CHECK (((char_count >= 0) AND (char_count <= 1500000))),
    CONSTRAINT script_version_check CHECK ((content_hash = text_sha256)),
    CONSTRAINT script_version_check1 CHECK ((document_sha256 = rich_sha256)),
    CONSTRAINT script_version_rich_bytes_check CHECK (((rich_bytes >= 0) AND (rich_bytes <= 33554432))),
    CONSTRAINT script_version_rich_sha256_check CHECK ((rich_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT script_version_source_manifest_sha256_check CHECK ((source_manifest_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT script_version_source_spans_check CHECK ((jsonb_typeof(source_spans) = 'array'::text)),
    CONSTRAINT script_version_text_bytes_check CHECK (((text_bytes >= 0) AND (text_bytes <= 6000000))),
    CONSTRAINT script_version_text_sha256_check CHECK ((text_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT script_version_version_no_check CHECK ((version_no > 0))
);

CREATE TABLE script.source_control (
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    intent_id uuid NOT NULL,
    action text NOT NULL,
    expected_revision bigint NOT NULL,
    request_hash text NOT NULL,
    response jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT source_control_action_check CHECK ((action = ANY (ARRAY['cancel'::text, 'reconcile'::text]))),
    CONSTRAINT source_control_expected_revision_check CHECK ((expected_revision > 0)),
    CONSTRAINT source_control_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT source_control_response_check CHECK ((jsonb_typeof(response) = 'object'::text))
);

CREATE TABLE script.split_confirmation (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    version_id uuid NOT NULL,
    candidate_set_id uuid NOT NULL,
    formal_set_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    revision bigint NOT NULL,
    preface jsonb,
    episodes jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT split_confirmation_episodes_check CHECK ((jsonb_typeof(episodes) = 'array'::text)),
    CONSTRAINT split_confirmation_revision_check CHECK ((revision > 0))
);

CREATE TABLE script.split_set (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    version_id uuid NOT NULL,
    kind text NOT NULL,
    origin text NOT NULL,
    preface jsonb,
    boundaries jsonb NOT NULL,
    warnings jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT split_set_boundaries_check CHECK ((jsonb_typeof(boundaries) = 'array'::text)),
    CONSTRAINT split_set_kind_check CHECK ((kind = ANY (ARRAY['candidate'::text, 'formal'::text]))),
    CONSTRAINT split_set_origin_check CHECK ((origin = ANY (ARRAY['sources'::text, 'rules'::text, 'manual'::text]))),
    CONSTRAINT split_set_warnings_check CHECK ((jsonb_typeof(warnings) = 'array'::text))
);

CREATE TABLE script.version_head (
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    version_id uuid NOT NULL,
    split_revision bigint DEFAULT 0 NOT NULL,
    candidate_split_set_id uuid NOT NULL,
    confirmed_split_set_id uuid,
    CONSTRAINT version_head_split_revision_check CHECK ((split_revision >= 0))
);

CREATE TABLE script.version_source (
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    version_id uuid NOT NULL,
    source_id uuid NOT NULL,
    "position" integer NOT NULL,
    CONSTRAINT version_source_position_check CHECK (("position" >= 0))
);
