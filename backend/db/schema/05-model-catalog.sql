CREATE TABLE catalog.capability (
    id uuid NOT NULL,
    key text NOT NULL,
    output_type text NOT NULL,
    modes text[] NOT NULL,
    input_roles text[] NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT capability_key_check CHECK ((btrim(key) <> ''::text)),
    CONSTRAINT capability_modes_check CHECK ((cardinality(modes) > 0)),
    CONSTRAINT capability_output_type_check CHECK ((output_type = ANY (ARRAY['json'::text, 'image'::text, 'video'::text, 'audio'::text, 'none'::text])))
);

CREATE TABLE catalog.capability_default (
    capability text NOT NULL,
    release_id uuid NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT capability_default_revision_check CHECK ((revision > 0))
);

CREATE TABLE catalog.config_request (
    actor_id uuid NOT NULL,
    action text NOT NULL,
    target_id uuid NOT NULL,
    request_id uuid NOT NULL,
    fingerprint text NOT NULL,
    result jsonb NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE catalog.model_candidate (
    id uuid NOT NULL,
    check_id uuid NOT NULL,
    provider_model_id text NOT NULL,
    display_name text NOT NULL,
    capability text NOT NULL,
    metadata jsonb NOT NULL
);

CREATE TABLE catalog.model_profile (
    id uuid NOT NULL,
    model_key text NOT NULL,
    provider_id uuid NOT NULL,
    capability text NOT NULL,
    display_name text NOT NULL,
    status text DEFAULT 'disabled'::text NOT NULL,
    current_version_id uuid,
    revision integer DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    active_release_id uuid,
    candidate_snapshot jsonb,
    CONSTRAINT model_profile_candidate_snapshot_check CHECK (candidate_snapshot IS NULL OR (jsonb_typeof(candidate_snapshot) = 'object' AND octet_length(candidate_snapshot::text) <= 8192)),
    CONSTRAINT model_profile_display_name_check CHECK ((btrim(display_name) <> ''::text)),
    CONSTRAINT model_profile_model_key_check CHECK ((btrim(model_key) <> ''::text)),
    CONSTRAINT model_profile_revision_check CHECK ((revision > 0)),
    CONSTRAINT model_profile_status_check CHECK ((status = ANY (ARRAY['active'::text, 'disabled'::text, 'archived'::text])))
);

CREATE TABLE catalog.model_profile_version (
    id uuid NOT NULL,
    model_profile_id uuid NOT NULL,
    version_no integer NOT NULL,
    provider_model_id text NOT NULL,
    modes text[] NOT NULL,
    limits jsonb NOT NULL,
    param_schema jsonb NOT NULL,
    supports_query boolean NOT NULL,
    supports_cancel boolean NOT NULL,
    supports_callback boolean NOT NULL,
    expected_max_ms integer NOT NULL,
    moderation text DEFAULT 'provider'::text NOT NULL,
    queue text DEFAULT 'agent'::text NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    create_by uuid,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT model_profile_version_expected_max_ms_check CHECK ((expected_max_ms > 0)),
    CONSTRAINT model_profile_version_limits_check CHECK ((jsonb_typeof(limits) = 'object'::text)),
    CONSTRAINT model_profile_version_moderation_check CHECK ((moderation = ANY (ARRAY['provider'::text, 'platform'::text, 'both'::text]))),
    CONSTRAINT model_profile_version_modes_check CHECK ((cardinality(modes) > 0)),
    CONSTRAINT model_profile_version_param_schema_check CHECK ((jsonb_typeof(param_schema) = 'array'::text)),
    CONSTRAINT model_profile_version_provider_model_id_check CHECK ((btrim(provider_model_id) <> ''::text)),
    CONSTRAINT model_profile_version_queue_check CHECK ((btrim(queue) <> ''::text)),
    CONSTRAINT model_profile_version_version_no_check CHECK ((version_no > 0))
);

CREATE TABLE catalog.model_release (
    onboarding_check_id uuid,
    id uuid NOT NULL,
    model_id uuid NOT NULL,
    model_version_id uuid NOT NULL,
    price_version_id uuid NOT NULL,
    config_version_id uuid NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    upstream_cost jsonb NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    activated_at timestamp with time zone,
    CONSTRAINT model_release_revision_check CHECK ((revision > 0)),
    CONSTRAINT model_release_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'active'::text, 'retired'::text]))),
    CONSTRAINT model_release_upstream_cost_check CHECK ((jsonb_typeof(upstream_cost) = 'object'::text))
);

CREATE TABLE catalog.model_validation (
    id uuid NOT NULL,
    release_id uuid NOT NULL,
    credential_id uuid NOT NULL,
    adapter_version text NOT NULL,
    mode text NOT NULL,
    input_digest text NOT NULL,
    operation_id uuid NOT NULL,
    status text NOT NULL,
    evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT model_validation_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'running'::text, 'succeeded'::text, 'failed'::text, 'unknown'::text])))
);

CREATE TABLE catalog.price_rule_version (
    source_url text,
    reviewed_at timestamp with time zone,
    id uuid NOT NULL,
    model_profile_id uuid NOT NULL,
    version_no integer NOT NULL,
    unit text NOT NULL,
    rule jsonb NOT NULL,
    currency character(3) DEFAULT 'CNY'::bpchar NOT NULL,
    fx_rate_to_cny numeric(12,6),
    effective_from timestamp with time zone NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    create_by uuid,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT ck_price_rule_foreign_exchange CHECK (((currency = 'CNY'::bpchar) OR (fx_rate_to_cny IS NOT NULL))),
    CONSTRAINT price_rule_version_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT price_rule_version_fx_rate_to_cny_check CHECK ((fx_rate_to_cny > (0)::numeric)),
    CONSTRAINT price_rule_version_rule_check CHECK ((jsonb_typeof(rule) = 'object'::text)),
    CONSTRAINT price_rule_version_unit_check CHECK ((unit = ANY (ARRAY['per_image'::text, 'per_second'::text, 'per_request'::text, 'per_1k_tokens'::text, 'per_1k_chars'::text]))),
    CONSTRAINT price_rule_version_version_no_check CHECK ((version_no > 0))
);

CREATE TABLE catalog.provider (
    logo_asset_id uuid,
    id uuid NOT NULL,
    key text NOT NULL,
    name text NOT NULL,
    adapter_key text NOT NULL,
    region text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    concurrency_limit integer DEFAULT 10 NOT NULL,
    rate_limit_per_min integer DEFAULT 60 NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    current_config_version_id uuid,
    CONSTRAINT provider_adapter_key_check CHECK ((btrim(adapter_key) <> ''::text)),
    CONSTRAINT provider_concurrency_limit_check CHECK ((concurrency_limit > 0)),
    CONSTRAINT provider_key_check CHECK ((btrim(key) <> ''::text)),
    CONSTRAINT provider_name_check CHECK ((btrim(name) <> ''::text)),
    CONSTRAINT provider_rate_limit_per_min_check CHECK ((rate_limit_per_min > 0)),
    CONSTRAINT provider_region_check CHECK ((region = ANY (ARRAY['domestic'::text, 'overseas'::text]))),
    CONSTRAINT provider_revision_check CHECK ((revision > 0)),
    CONSTRAINT provider_status_check CHECK ((status = ANY (ARRAY['active'::text, 'disabled'::text, 'archived'::text])))
);

CREATE TABLE catalog.provider_check (
    model_id uuid,
    model_version_id uuid,
    model_result text DEFAULT '' NOT NULL,
    task_id text DEFAULT '' NOT NULL,
    dispatch_started_at timestamp with time zone,
    id uuid NOT NULL,
    actor_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    config_version_id uuid NOT NULL,
    credential_id uuid,
    request_id uuid,
    network_result text NOT NULL DEFAULT '',
    http_status integer NOT NULL DEFAULT 0,
    elapsed_ms bigint NOT NULL DEFAULT 0,
    attempts integer NOT NULL DEFAULT 0,
    parent_check_id uuid,
    tracking_ended_at timestamp with time zone,
    tracking_note text NOT NULL DEFAULT '',
    kind text NOT NULL,
    status text NOT NULL,
    auth_result text DEFAULT 'unknown'::text NOT NULL,
    adapter_result text DEFAULT 'unknown'::text NOT NULL,
    discovery_result text DEFAULT 'unknown'::text NOT NULL,
    error_code text,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT provider_check_kind_check CHECK ((kind = ANY (ARRAY['connectivity'::text, 'credential_auth'::text, 'reachability'::text, 'model_query'::text, 'discovery'::text, 'model_access'::text]))),
    CONSTRAINT provider_check_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'running'::text, 'completed'::text, 'failed'::text])))
);

CREATE TABLE catalog.provider_config_version (
    id uuid NOT NULL,
    provider_id uuid NOT NULL,
    preset_version_id uuid,
    version_no integer NOT NULL,
    config jsonb NOT NULL,
    content_hash text NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT provider_config_version_config_check CHECK ((jsonb_typeof(config) = 'object'::text)),
    CONSTRAINT provider_config_version_content_hash_check CHECK ((length(content_hash) = 64)),
    CONSTRAINT provider_config_version_version_no_check CHECK ((version_no > 0))
);

CREATE TABLE catalog.provider_credential (
    id uuid NOT NULL,
    provider_id uuid NOT NULL,
    label text NOT NULL,
    ciphertext bytea NOT NULL,
    key_id text NOT NULL,
    last4 text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    last_tested_at timestamp with time zone,
    last_test_result text,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT provider_credential_ciphertext_check CHECK ((octet_length(ciphertext) > 0)),
    CONSTRAINT provider_credential_key_id_check CHECK ((btrim(key_id) <> ''::text)),
    CONSTRAINT provider_credential_label_check CHECK ((btrim(label) <> ''::text)),
    CONSTRAINT provider_credential_last4_check CHECK ((char_length(last4) = 4)),
    CONSTRAINT provider_credential_last_test_result_check CHECK ((last_test_result = ANY (ARRAY['ok'::text, 'auth_failed'::text, 'unreachable'::text, 'timeout'::text, 'unsupported'::text]))),
    CONSTRAINT provider_credential_status_check CHECK ((status = ANY (ARRAY['active'::text, 'draining'::text, 'disabled'::text])))
);

CREATE TABLE catalog.provider_preset (
    id uuid NOT NULL,
    slug text NOT NULL,
    origin text NOT NULL,
    parent_id uuid,
    archived boolean DEFAULT false NOT NULL,
    emergency_disabled boolean DEFAULT false NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT provider_preset_origin_check CHECK ((origin = ANY (ARRAY['builtin'::text, 'custom'::text]))),
    CONSTRAINT provider_preset_revision_check CHECK ((revision > 0)),
    CONSTRAINT provider_preset_slug_check CHECK ((slug ~ '^[a-z][a-z0-9_-]{0,63}$'::text))
);

CREATE TABLE catalog.provider_preset_version (
    id uuid NOT NULL,
    preset_id uuid NOT NULL,
    version_no integer NOT NULL,
    payload jsonb NOT NULL,
    content_hash text NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT provider_preset_version_content_hash_check CHECK ((length(content_hash) = 64)),
    CONSTRAINT provider_preset_version_payload_check CHECK ((jsonb_typeof(payload) = 'object'::text)),
    CONSTRAINT provider_preset_version_version_no_check CHECK ((version_no > 0))
);
