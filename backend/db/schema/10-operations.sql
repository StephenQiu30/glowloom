CREATE TABLE operation.batch (
    id uuid NOT NULL,
    project_id uuid NOT NULL,
    kind text NOT NULL,
    scope jsonb NOT NULL,
    status text NOT NULL,
    paused_reason text,
    total_count integer NOT NULL,
    succeeded_count integer DEFAULT 0 NOT NULL,
    failed_count integer DEFAULT 0 NOT NULL,
    unknown_count integer DEFAULT 0 NOT NULL,
    quote_total_micros bigint NOT NULL,
    workflow_id text,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    cancel_requested_at timestamp with time zone,
    CONSTRAINT batch_failed_count_check CHECK ((failed_count >= 0)),
    CONSTRAINT batch_kind_check CHECK ((kind = ANY (ARRAY['keyframe'::text, 'video'::text, 'tts'::text, 'reference'::text, 'parse'::text, 'storyboard'::text, 'mixed'::text]))),
    CONSTRAINT batch_quote_total_micros_check CHECK ((quote_total_micros >= 0)),
    CONSTRAINT batch_scope_check CHECK ((jsonb_typeof(scope) = 'object'::text)),
    CONSTRAINT batch_status_check CHECK ((status = ANY (ARRAY['quoted'::text, 'confirmed'::text, 'running'::text, 'finished'::text, 'cancelled'::text, 'expired'::text]))),
    CONSTRAINT batch_succeeded_count_check CHECK ((succeeded_count >= 0)),
    CONSTRAINT batch_total_count_check CHECK ((total_count > 0)),
    CONSTRAINT batch_unknown_count_check CHECK ((unknown_count >= 0)),
    CONSTRAINT ck_batch_counts CHECK (((((succeeded_count)::bigint + failed_count) + unknown_count) <= total_count))
);

CREATE TABLE operation.batch_launch (
    operation_id uuid NOT NULL,
    batch_id uuid NOT NULL,
    project_id uuid NOT NULL,
    provider_id uuid,
    state text NOT NULL,
    acquired_at timestamp with time zone DEFAULT now() NOT NULL,
    released_at timestamp with time zone,
    CONSTRAINT batch_launch_state_check CHECK ((state = ANY (ARRAY['active'::text, 'done'::text]))),
    CONSTRAINT ck_batch_launch_release CHECK ((((state = 'active'::text) AND (released_at IS NULL)) OR ((state = 'done'::text) AND (released_at IS NOT NULL))))
);

CREATE TABLE operation.confirmation_request (
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    fingerprint bytea NOT NULL,
    outcome jsonb NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT confirmation_request_fingerprint_check CHECK ((octet_length(fingerprint) = 32)),
    CONSTRAINT confirmation_request_outcome_check CHECK ((jsonb_typeof(outcome) = 'object'::text))
);

CREATE TABLE operation.operation (
    id uuid NOT NULL,
    project_id uuid NOT NULL,
    batch_id uuid,
    target_type text,
    target_id uuid,
    target_key text,
    target_version_no integer,
    capability text NOT NULL,
    mode text NOT NULL,
    model_profile_version_id uuid,
    price_rule_version_id uuid,
    params jsonb DEFAULT '{}'::jsonb NOT NULL,
    output_count integer DEFAULT 1 NOT NULL,
    input_hash text NOT NULL,
    origin text NOT NULL,
    status text NOT NULL,
    failure_code text,
    failure_message text,
    retryable boolean,
    quote_micros bigint,
    quote_detail jsonb,
    quote_expires_at timestamp with time zone,
    reused_from_id uuid,
    force_regenerate boolean DEFAULT false NOT NULL,
    reservation_id uuid,
    provider_request_key text,
    workflow_id text,
    confirmed_at timestamp with time zone,
    confirmed_by uuid,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    settled_micros bigint,
    cost_estimated boolean DEFAULT false NOT NULL,
    region text,
    trace_id text,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    source_context jsonb,
    prompt_preparation jsonb,
    CONSTRAINT ck_operation_canvas_source CHECK (
        source_context IS NULL OR (
            target_type = 'free' AND origin = 'canvas'
            AND jsonb_typeof(source_context) = 'object'
            AND source_context ?& ARRAY['canvas_id', 'node_id', 'revision']
            AND source_context - ARRAY['canvas_id', 'node_id', 'row_id', 'revision', 'shot_id', 'shot_revision'] = '{}'::jsonb
            AND jsonb_typeof(source_context->'canvas_id') = 'string'
            AND jsonb_typeof(source_context->'node_id') = 'string'
            AND jsonb_typeof(source_context->'revision') = 'number'
            AND (source_context->>'revision')::bigint > 0
            AND (NOT (source_context ? 'row_id') OR jsonb_typeof(source_context->'row_id') = 'string')
            AND ((NOT (source_context ?| ARRAY['shot_id', 'shot_revision'])) OR (
                source_context ?& ARRAY['shot_id', 'shot_revision']
                AND NOT (source_context ? 'row_id')
                AND jsonb_typeof(source_context->'shot_id') = 'string'
                AND source_context->>'shot_id' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
                AND source_context->>'shot_id' <> '00000000-0000-0000-0000-000000000000'
                AND jsonb_typeof(source_context->'shot_revision') = 'number'
                AND (source_context->>'shot_revision')::bigint > 0
            ))
        )
    ),
    CONSTRAINT ck_operation_prompt_preparation CHECK (((prompt_preparation IS NULL) OR (((jsonb_typeof(prompt_preparation) = 'object'::text) AND (octet_length((prompt_preparation)::text) <= 4096) AND ((prompt_preparation - ARRAY['version'::text, 'operation'::text, 'policy'::text, 'template_id'::text, 'template_version'::text, 'customization_id'::text, 'customization_revision'::text, 'request_sha256'::text, 'user_prompt_sha256'::text, 'content_sha256'::text]) = '{}'::jsonb) AND ((prompt_preparation -> 'version'::text) = '1'::jsonb) AND (origin = 'canvas'::text) AND (target_type = 'free'::text) AND ((prompt_preparation ->> 'operation'::text) = ANY (ARRAY['chapter_assets_extract'::text, 'character_extract'::text, 'character_turnaround'::text, 'storyboard_plan'::text, 'storyboard_repair'::text, 'storyboard_first_frame'::text, 'storyboard_video'::text, 'short_drama_outline'::text, 'skill_draft'::text])) AND ((prompt_preparation ->> 'request_sha256'::text) ~ '^[0-9a-f]{64}$'::text) AND ((prompt_preparation ->> 'user_prompt_sha256'::text) ~ '^[0-9a-f]{64}$'::text) AND ((prompt_preparation ->> 'content_sha256'::text) ~ '^[0-9a-f]{64}$'::text) AND ((((prompt_preparation ->> 'operation'::text) = ANY (ARRAY['character_turnaround'::text, 'storyboard_first_frame'::text])) AND (capability = 'image.generate'::text)) OR (((prompt_preparation ->> 'operation'::text) = 'storyboard_video'::text) AND (capability = 'video.generate'::text)) OR (((prompt_preparation ->> 'operation'::text) <> ALL (ARRAY['character_turnaround'::text, 'storyboard_first_frame'::text, 'storyboard_video'::text])) AND (capability = 'text.structured'::text))) AND ((((prompt_preparation ->> 'policy'::text) = 'bypass_video'::text) AND ((prompt_preparation ->> 'operation'::text) = 'storyboard_video'::text) AND (NOT (prompt_preparation ?| ARRAY['template_id'::text, 'template_version'::text, 'customization_id'::text, 'customization_revision'::text])) AND ((prompt_preparation ->> 'content_sha256'::text) = (prompt_preparation ->> 'user_prompt_sha256'::text))) OR (((prompt_preparation ->> 'policy'::text) = 'compiled'::text) AND ((prompt_preparation ->> 'operation'::text) <> 'storyboard_video'::text) AND ((prompt_preparation ->> 'template_id'::text) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text) AND ((prompt_preparation ->> 'template_id'::text) <> '00000000-0000-0000-0000-000000000000'::text) AND ((prompt_preparation -> 'template_version'::text) = '1'::jsonb) AND (((NOT (prompt_preparation ? 'customization_id'::text)) AND (NOT (prompt_preparation ? 'customization_revision'::text))) OR (((prompt_preparation ->> 'customization_id'::text) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text) AND ((prompt_preparation ->> 'customization_id'::text) <> '00000000-0000-0000-0000-000000000000'::text) AND (jsonb_typeof((prompt_preparation -> 'customization_revision'::text)) = 'number'::text) AND ((prompt_preparation ->> 'customization_revision'::text) ~ '^[1-9][0-9]{0,9}$'::text) AND (((prompt_preparation ->> 'customization_revision'::text))::numeric <= (2147483647)::numeric)))))) IS TRUE))),
    CONSTRAINT ck_operation_quote_amount CHECK (((status <> 'quoted'::text) OR ((quote_micros IS NOT NULL) AND (quote_expires_at IS NOT NULL) AND (quote_expires_at > create_time)))),
    CONSTRAINT ck_operation_reuse_self CHECK ((reused_from_id IS DISTINCT FROM id)),
    CONSTRAINT ck_operation_upload CHECK (((origin = 'upload'::text) OR ((region IS NOT NULL) AND (model_profile_version_id IS NOT NULL)))),
    CONSTRAINT operation_capability_check CHECK ((btrim(capability) <> ''::text)),
    CONSTRAINT operation_input_hash_check CHECK ((btrim(input_hash) <> ''::text)),
    CONSTRAINT operation_mode_check CHECK ((btrim(mode) <> ''::text)),
    CONSTRAINT operation_origin_check CHECK ((origin = ANY (ARRAY['pipeline'::text, 'batch'::text, 'canvas'::text, 'agent'::text, 'upload'::text, 'system'::text]))),
    CONSTRAINT operation_output_count_check CHECK (((output_count >= 1) AND (output_count <= 8))),
    CONSTRAINT operation_params_check CHECK ((jsonb_typeof(params) = 'object'::text)),
    CONSTRAINT operation_quote_micros_check CHECK ((quote_micros >= 0)),
    CONSTRAINT operation_region_check CHECK ((region = ANY (ARRAY['domestic'::text, 'overseas'::text]))),
    CONSTRAINT operation_settled_micros_check CHECK ((settled_micros >= 0)),
    CONSTRAINT operation_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'quoted'::text, 'confirmed'::text, 'submitting'::text, 'submitted'::text, 'succeeded'::text, 'ingesting'::text, 'completed'::text, 'failed'::text, 'unknown'::text, 'reconciling'::text, 'manual'::text, 'cancelling'::text, 'cancelled'::text, 'expired'::text]))),
    CONSTRAINT operation_target_type_check CHECK ((target_type = ANY (ARRAY['shot_frame'::text, 'shot_take'::text, 'reference_slot'::text, 'dialogue_audio'::text, 'voice_preview'::text, 'episode_split'::text, 'episode_parse'::text, 'bible_extract'::text, 'scene_storyboard'::text, 'free'::text])))
);

CREATE TABLE operation.operation_event (
    id uuid NOT NULL,
    operation_id uuid NOT NULL,
    from_status text,
    to_status text NOT NULL,
    reason text,
    detail jsonb,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT operation_event_detail_check CHECK (((detail IS NULL) OR (jsonb_typeof(detail) = 'object'::text)))
);

CREATE TABLE operation.operation_input (
    id uuid NOT NULL,
    operation_id uuid NOT NULL,
    seq_no integer NOT NULL,
    role text NOT NULL,
    ref_type text NOT NULL,
    ref_id uuid,
    ref_version text,
    text_value text,
    media_asset_id uuid,
    mask_asset_id uuid,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT operation_input_ref_type_check CHECK ((btrim(ref_type) <> ''::text)),
    CONSTRAINT operation_input_subject_binding_check CHECK (ref_type <> 'subject_media' OR (ref_id IS NOT NULL AND ref_version IS NOT NULL AND ref_version ~ '^[a-f0-9]{64}$' AND media_asset_id IS NOT NULL AND text_value IS NULL AND mask_asset_id IS NULL AND role <> 'prompt')),
    CONSTRAINT operation_input_role_check CHECK ((btrim(role) <> ''::text)),
    CONSTRAINT operation_input_seq_no_check CHECK ((seq_no >= 0))
);

CREATE TABLE operation.operation_output (
    id uuid NOT NULL,
    project_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    seq_no integer NOT NULL,
    kind text NOT NULL,
    media_asset_id uuid,
    json_payload jsonb,
    moderation_status text DEFAULT 'pending'::text NOT NULL,
    moderation_reason text,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT ck_operation_output_content CHECK ((((kind = 'media'::text) AND (media_asset_id IS NOT NULL) AND (json_payload IS NULL)) OR ((kind = 'json'::text) AND (media_asset_id IS NULL) AND (json_payload IS NOT NULL) AND (jsonb_typeof(json_payload) = 'object'::text)))),
    CONSTRAINT operation_output_kind_check CHECK ((kind = ANY (ARRAY['media'::text, 'json'::text]))),
    CONSTRAINT operation_output_moderation_status_check CHECK ((moderation_status = ANY (ARRAY['pending'::text, 'passed'::text, 'rejected'::text, 'skipped'::text]))),
    CONSTRAINT operation_output_seq_no_check CHECK ((seq_no >= 0))
);

CREATE TABLE operation.prompt_resolution_receipt (
    actor_id uuid NOT NULL,
    request_key uuid NOT NULL,
    request_hash text NOT NULL,
    response jsonb NOT NULL
);

CREATE TABLE operation.prompt_submission (
    id uuid NOT NULL,
    actor_id uuid NOT NULL,
    project_id uuid NOT NULL,
    owner_key text NOT NULL,
    epoch bigint NOT NULL,
    operation_id uuid NOT NULL,
    confirm_key uuid NOT NULL,
    input_source jsonb NOT NULL,
    target_content_version bigint,
    CONSTRAINT ck_submission_result_target CHECK ((target_content_version IS NOT NULL) = (input_source->>'kind' IS NOT DISTINCT FROM 'canvas_input') AND target_content_version > 0),
    snapshot jsonb NOT NULL,
    quote jsonb NOT NULL,
    state text NOT NULL,
    resolution text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT prompt_submission_epoch_check CHECK ((epoch > 0)),
    CONSTRAINT prompt_submission_state_check CHECK ((state = ANY (ARRAY['quoted'::text, 'accepted'::text, 'closed'::text])))
);

CREATE TABLE operation.prompt_submission_slot (
    actor_id uuid NOT NULL,
    project_id uuid NOT NULL,
    owner_key text NOT NULL,
    epoch bigint DEFAULT 0 NOT NULL,
    submission_id uuid,
    CONSTRAINT prompt_submission_slot_epoch_check CHECK ((epoch >= 0))
);

CREATE TABLE operation.provider_binding (
    operation_id uuid NOT NULL,
    release_id uuid NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE operation.provider_call (
    id uuid NOT NULL,
    project_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    attempt integer NOT NULL,
    action text NOT NULL,
    provider_key text NOT NULL,
    provider_task_id text,
    request_summary jsonb NOT NULL,
    response_summary jsonb,
    http_status integer,
    outcome text NOT NULL,
    usage jsonb,
    cost_micros bigint,
    latency_ms integer,
    region text NOT NULL,
    run_id uuid,
    call_seq integer,
    request_key text,
    model_profile_version_id uuid,
    price_rule_version_id uuid,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    dispatch_started_at timestamp with time zone,
    receipt jsonb,
    CONSTRAINT ck_provider_call_receipt CHECK (((receipt IS NULL) OR COALESCE(((jsonb_typeof(receipt) = 'object'::text) AND (octet_length((receipt)::text) <= 4096) AND ((receipt - ARRAY['version'::text, 'identity'::text, 'manifest_sha256'::text, 'outputs'::text]) = '{}'::jsonb) AND (jsonb_typeof((receipt -> 'version'::text)) = 'number'::text) AND ((receipt ->> 'version'::text) = '1'::text) AND (jsonb_typeof((receipt -> 'manifest_sha256'::text)) = 'string'::text) AND ((receipt ->> 'manifest_sha256'::text) ~ '^[0-9a-f]{64}$'::text) AND (jsonb_typeof((receipt -> 'identity'::text)) = 'object'::text) AND (((receipt -> 'identity'::text) - ARRAY['project_id'::text, 'operation_id'::text, 'action'::text, 'attempt'::text, 'request_key'::text, 'model_profile_version_id'::text, 'price_rule_version_id'::text]) = '{}'::jsonb) AND (jsonb_typeof((receipt #> '{identity,project_id}'::text[])) = 'string'::text) AND ((receipt #>> '{identity,project_id}'::text[]) = (project_id)::text) AND (jsonb_typeof((receipt #> '{identity,operation_id}'::text[])) = 'string'::text) AND ((receipt #>> '{identity,operation_id}'::text[]) = (operation_id)::text) AND (jsonb_typeof((receipt #> '{identity,action}'::text[])) = 'string'::text) AND ((receipt #>> '{identity,action}'::text[]) = 'submit'::text) AND (action = 'submit'::text) AND (jsonb_typeof((receipt #> '{identity,attempt}'::text[])) = 'number'::text) AND ((receipt #>> '{identity,attempt}'::text[]) = (attempt)::text) AND (jsonb_typeof((receipt #> '{identity,request_key}'::text[])) = 'string'::text) AND ((receipt #>> '{identity,request_key}'::text[]) = request_key) AND ((octet_length((receipt #>> '{identity,request_key}'::text[])) >= 1) AND (octet_length((receipt #>> '{identity,request_key}'::text[])) <= 256)) AND (btrim((receipt #>> '{identity,request_key}'::text[])) = (receipt #>> '{identity,request_key}'::text[])) AND (jsonb_typeof((receipt #> '{identity,model_profile_version_id}'::text[])) = 'string'::text) AND ((receipt #>> '{identity,model_profile_version_id}'::text[]) = (model_profile_version_id)::text) AND (jsonb_typeof((receipt #> '{identity,price_rule_version_id}'::text[])) = 'string'::text) AND ((receipt #>> '{identity,price_rule_version_id}'::text[]) = (price_rule_version_id)::text) AND
CASE
    WHEN (jsonb_typeof((receipt -> 'outputs'::text)) = 'array'::text) THEN (jsonb_array_length((receipt -> 'outputs'::text)) = 1)
    ELSE false
END AND (jsonb_typeof((receipt #> '{outputs,0}'::text[])) = 'object'::text) AND (((receipt #> '{outputs,0}'::text[]) - ARRAY['sequence'::text, 'size_bytes'::text, 'mime_type'::text, 'sha256'::text]) = '{}'::jsonb) AND (jsonb_typeof((receipt #> '{outputs,0,sequence}'::text[])) = 'number'::text) AND ((receipt #>> '{outputs,0,sequence}'::text[]) = '1'::text) AND
CASE
    WHEN ((jsonb_typeof((receipt #> '{outputs,0,size_bytes}'::text[])) = 'number'::text) AND ((receipt #>> '{outputs,0,size_bytes}'::text[]) ~ '^[0-9]+$'::text)) THEN ((((receipt #>> '{outputs,0,size_bytes}'::text[]))::numeric >= (1)::numeric) AND (((receipt #>> '{outputs,0,size_bytes}'::text[]))::numeric <= (33554432)::numeric))
    ELSE false
END AND (jsonb_typeof((receipt #> '{outputs,0,mime_type}'::text[])) = 'string'::text) AND ((receipt #>> '{outputs,0,mime_type}'::text[]) = ANY (ARRAY['image/png'::text, 'image/jpeg'::text, 'image/webp'::text])) AND (jsonb_typeof((receipt #> '{outputs,0,sha256}'::text[])) = 'string'::text) AND ((receipt #>> '{outputs,0,sha256}'::text[]) ~ '^[0-9a-f]{64}$'::text) AND (dispatch_started_at IS NOT NULL) AND ((request_summary ->> 'dispatch_contract'::text) = 'v1'::text) AND (outcome = 'ok'::text) AND ((response_summary ->> 'state'::text) = 'completed'::text) AND (provider_task_id IS NULL)), false))),
    CONSTRAINT provider_call_action_check CHECK ((action = ANY (ARRAY['submit'::text, 'query'::text, 'cancel'::text, 'callback'::text, 'moderate'::text, 'llm'::text]))),
    CONSTRAINT provider_call_attempt_check CHECK ((attempt > 0)),
    CONSTRAINT provider_call_call_seq_check CHECK (((call_seq IS NULL) OR (call_seq > 0))),
    CONSTRAINT provider_call_cost_micros_check CHECK (((cost_micros IS NULL) OR (cost_micros >= 0))),
    CONSTRAINT provider_call_latency_ms_check CHECK (((latency_ms IS NULL) OR (latency_ms >= 0))),
    CONSTRAINT provider_call_outcome_check CHECK ((outcome = ANY (ARRAY['ok'::text, 'error'::text, 'timeout'::text, 'unknown'::text]))),
    CONSTRAINT provider_call_provider_key_check CHECK ((btrim(provider_key) <> ''::text)),
    CONSTRAINT provider_call_region_check CHECK ((region = ANY (ARRAY['domestic'::text, 'overseas'::text]))),
    CONSTRAINT provider_call_request_summary_check CHECK ((jsonb_typeof(request_summary) = 'object'::text)),
    CONSTRAINT provider_call_response_summary_check CHECK (((response_summary IS NULL) OR (jsonb_typeof(response_summary) = 'object'::text))),
    CONSTRAINT provider_call_usage_check CHECK (((usage IS NULL) OR (jsonb_typeof(usage) = 'object'::text)))
)
PARTITION BY RANGE (create_time);

CREATE TABLE operation.provider_credential_binding (
    operation_id uuid NOT NULL,
    credential_id uuid NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE operation.provider_result (
    operation_id uuid NOT NULL,
    result jsonb NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT provider_result_result_check CHECK (((jsonb_typeof(result) = 'object'::text) AND (octet_length((result)::text) <= 2097152)))
);

CREATE TABLE operation.provider_trial (
    operation_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    max_charge_micros bigint NOT NULL,
    supplier_max_micros bigint NOT NULL,
    supplier_currency text NOT NULL,
    CONSTRAINT provider_trial_max_charge_micros_check CHECK ((max_charge_micros >= 0)),
    CONSTRAINT provider_trial_supplier_currency_check CHECK ((supplier_currency = ANY (ARRAY['CNY'::text, 'USD'::text]))),
    CONSTRAINT provider_trial_supplier_max_micros_check CHECK (((supplier_max_micros >= 0) AND (supplier_max_micros <= 1000000000)))
);

CREATE TABLE operation.quote_request (
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    fingerprint bytea NOT NULL,
    result jsonb NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT quote_request_fingerprint_check CHECK ((octet_length(fingerprint) = 32)),
    CONSTRAINT quote_request_result_check CHECK ((jsonb_typeof(result) = 'object'::text))
);
