CREATE TABLE media.library (
    id uuid NOT NULL,
    kind text NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid,
    personal_actor_id uuid,
    revision integer DEFAULT 0 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT library_check CHECK ((((kind = 'project'::text) AND (project_id IS NOT NULL) AND (personal_actor_id IS NULL)) OR ((kind = 'personal'::text) AND (project_id IS NULL) AND (personal_actor_id IS NOT NULL)))),
    CONSTRAINT library_kind_check CHECK ((kind = ANY (ARRAY['project'::text, 'personal'::text]))),
    CONSTRAINT library_revision_check CHECK ((revision >= 0))
);

CREATE TABLE media.library_command (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    library_id uuid NOT NULL,
    idem_key uuid NOT NULL,
    action text NOT NULL,
    request_sha256 text NOT NULL,
    response_body bytea NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT library_command_action_check CHECK ((action = ANY (ARRAY['create_folder'::text, 'update_folder'::text, 'delete_folder'::text, 'create_text'::text, 'update_item'::text, 'move_items'::text, 'recycle_items'::text, 'restore_items'::text, 'remove_items'::text]))),
    CONSTRAINT library_command_request_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT library_command_response_body_check CHECK (((octet_length(response_body) >= 2) AND (octet_length(response_body) <= 1048576)))
);

CREATE TABLE media.library_folder (
    id uuid NOT NULL,
    library_id uuid NOT NULL,
    library_kind text NOT NULL,
    parent_id uuid,
    name text NOT NULL,
    name_key text NOT NULL,
    "position" integer NOT NULL,
    style text DEFAULT ''::text NOT NULL,
    theme text DEFAULT ''::text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT library_folder_check CHECK ((name_key = lower(btrim(name)))),
    CONSTRAINT library_folder_check1 CHECK (((parent_id IS NULL) OR (parent_id <> id))),
    CONSTRAINT library_folder_check2 CHECK ((((library_kind = 'personal'::text) AND (parent_id IS NULL) AND (char_length(name) <= 40) AND (style = ''::text) AND (theme = ''::text)) OR ((library_kind = 'project'::text) AND (style = ANY (ARRAY['glass'::text, 'stacked'::text, 'midnight'::text, 'paper'::text, 'cinema'::text, 'compact'::text])) AND (theme = ANY (ARRAY['aurora'::text, 'obsidian'::text, 'ember'::text, 'pearl'::text]))))),
    CONSTRAINT library_folder_name_check CHECK (((name = btrim(name)) AND ((char_length(name) >= 1) AND (char_length(name) <= 60)))),
    CONSTRAINT library_folder_position_check CHECK (("position" >= 0)),
    CONSTRAINT library_folder_revision_check CHECK ((revision > 0))
);

CREATE TABLE media.library_item (
    id uuid NOT NULL,
    library_id uuid NOT NULL,
    asset_id uuid,
    plain_text text,
    folder_id uuid,
    title text NOT NULL,
    category text NOT NULL,
    tags jsonb DEFAULT '[]'::jsonb NOT NULL,
    source_label text DEFAULT ''::text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    favorite boolean DEFAULT false NOT NULL,
    catalog_state text DEFAULT 'active'::text NOT NULL,
    trashed_at timestamp with time zone,
    "position" integer NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    purged_at timestamp with time zone,
    CONSTRAINT library_item_catalog_state_check CHECK ((catalog_state = ANY (ARRAY['active'::text, 'trashed'::text, 'removed'::text]))),
    CONSTRAINT library_item_category_check CHECK ((category = ANY (ARRAY['character'::text, 'environment'::text, 'prop'::text, 'material'::text, 'other'::text]))),
    CONSTRAINT library_item_check CHECK (((asset_id IS NULL) <> (plain_text IS NULL))),
    CONSTRAINT library_item_check1 CHECK (((asset_id IS NULL) OR (id = asset_id))),
    CONSTRAINT library_item_check2 CHECK (((catalog_state = 'trashed'::text) = (trashed_at IS NOT NULL))),
    CONSTRAINT library_item_note_check CHECK ((char_length(note) <= 8000)),
    CONSTRAINT library_item_plain_text_check CHECK (((plain_text IS NULL) OR (octet_length(plain_text) <= 65536))),
    CONSTRAINT library_item_position_check CHECK (("position" >= 0)),
    CONSTRAINT library_item_purged_check CHECK (((purged_at IS NULL) OR ((catalog_state = 'removed'::text) AND (folder_id IS NULL) AND (trashed_at IS NULL) AND (title = '已永久清理'::text) AND (tags = '[]'::jsonb) AND (source_label = ''::text) AND (note = ''::text) AND (NOT favorite) AND ((plain_text IS NULL) OR (plain_text = ''::text))))),
    CONSTRAINT library_item_revision_check CHECK ((revision > 0)),
    CONSTRAINT library_item_source_label_check CHECK ((char_length(source_label) <= 240)),
    CONSTRAINT library_item_tags_check CHECK (((jsonb_typeof(tags) = 'array'::text) AND (jsonb_array_length(tags) <= 32))),
    CONSTRAINT library_item_title_check CHECK (((char_length(title) >= 1) AND (char_length(title) <= 240) AND (btrim(title) <> ''::text)))
);

CREATE TABLE media.media_asset (
    id uuid NOT NULL,
    project_id uuid,
    kind text NOT NULL,
    origin text NOT NULL,
    status text NOT NULL,
    object_key text NOT NULL,
    file_name text DEFAULT ''::text NOT NULL,
    mime_type text NOT NULL,
    byte_size bigint NOT NULL,
    sha256 text,
    width integer,
    height integer,
    duration_ms integer,
    fps numeric(6,3),
    audio_channels integer,
    codec text,
    source_operation_id uuid,
    source_ai_request_id uuid,
    provider_key text,
    model_key text,
    region text,
    moderation_status text DEFAULT 'pending'::text NOT NULL,
    moderation_detail jsonb,
    aigc_marked boolean DEFAULT false NOT NULL,
    contains_real_person boolean DEFAULT false NOT NULL,
    consent_record_id uuid,
    upload_id text,
    failure_reason text,
    delete_time timestamp with time zone,
    purge_after timestamp with time zone,
    revision integer DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    personal_org_id uuid,
    personal_actor_id uuid,
    object_location_id uuid NOT NULL,
    CONSTRAINT media_asset_byte_size_check CHECK ((byte_size >= 0)),
    CONSTRAINT media_asset_kind_check CHECK ((kind = ANY (ARRAY['image'::text, 'video'::text, 'audio'::text, 'document'::text, 'model'::text]))),
    CONSTRAINT media_asset_model_facts_check CHECK (((kind <> 'model'::text) OR ((origin = 'upload'::text) AND (((mime_type = 'model/gltf-binary'::text) AND (codec = 'glb2'::text)) OR ((mime_type = 'model/gltf+json'::text) AND (codec = 'gltf2'::text))) AND ((byte_size >= 1) AND (byte_size <= 67108864)) AND (codec IS NOT NULL) AND (width IS NULL) AND (height IS NULL) AND (duration_ms IS NULL) AND (fps IS NULL) AND (audio_channels IS NULL)))),
    CONSTRAINT media_asset_moderation_status_check CHECK ((moderation_status = ANY (ARRAY['pending'::text, 'passed'::text, 'rejected'::text, 'skipped'::text]))),
    CONSTRAINT media_asset_generated_source_check CHECK (
 (origin='generated' AND num_nonnulls(source_operation_id,source_ai_request_id)=1 AND provider_key IS NOT NULL AND model_key IS NOT NULL AND region IS NOT NULL)
 OR (origin<>'generated' AND source_operation_id IS NULL AND source_ai_request_id IS NULL)),
    CONSTRAINT media_asset_origin_check CHECK ((origin = ANY (ARRAY['upload'::text, 'generated'::text, 'system'::text]))),
    CONSTRAINT media_asset_ownership_check CHECK ((((project_id IS NOT NULL) AND (project_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND (personal_org_id IS NULL) AND (personal_actor_id IS NULL)) OR ((project_id IS NULL) AND (personal_org_id IS NOT NULL) AND (personal_actor_id IS NOT NULL) AND (personal_org_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND (personal_actor_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND (origin = ANY (ARRAY['upload'::text, 'system'::text])) AND (source_operation_id IS NULL) AND (source_ai_request_id IS NULL) AND (provider_key IS NULL) AND (model_key IS NULL) AND (region IS NULL)))),
    CONSTRAINT media_asset_region_check CHECK ((region = ANY (ARRAY['domestic'::text, 'overseas'::text]))),
    CONSTRAINT media_asset_revision_check CHECK ((revision > 0)),
    CONSTRAINT media_asset_status_check CHECK ((status = ANY (ARRAY['uploading'::text, 'processing'::text, 'ready'::text, 'rejected'::text, 'failed'::text])))
);

CREATE TABLE media.object_location (
    id uuid NOT NULL,
    profile_id text NOT NULL,
    bucket text NOT NULL,
    object_key text NOT NULL,
    state text DEFAULT 'reserved'::text NOT NULL,
    byte_size bigint,
    sha256 text,
    mime_type text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    owner_session_id uuid,
    owner_intent_id uuid,
    write_until timestamp with time zone,
    CONSTRAINT object_location_byte_size_check CHECK ((byte_size >= 0)),
    CONSTRAINT object_location_object_key_check CHECK ((((octet_length(object_key) >= 1) AND (octet_length(object_key) <= 696)) AND (object_key !~ '[[:cntrl:]\\]'::text) AND (object_key !~ '(^|/)(\.|\.\.|)(/|$)'::text))),
    CONSTRAINT object_location_sha256_check CHECK ((sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT object_location_single_owner_check CHECK ((num_nonnulls(owner_session_id, owner_intent_id) <= 1)),
    CONSTRAINT object_location_state_check CHECK ((state = ANY (ARRAY['reserved'::text, 'present'::text, 'accepted'::text, 'delete_pending'::text, 'deleted'::text, 'unknown'::text])))
);

CREATE TABLE media.package_command (
    actor_id uuid NOT NULL,
    org_id uuid NOT NULL,
    idem_key uuid NOT NULL,
    job_id uuid NOT NULL,
    action text NOT NULL,
    request_sha256 text NOT NULL,
    response bytea NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT package_command_action_check CHECK ((action = ANY (ARRAY['import'::text, 'reconcile'::text, 'cancel'::text]))),
    CONSTRAINT package_command_request_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT package_command_response_check CHECK (((octet_length(response) >= 2) AND (octet_length(response) <= 1048576)))
);

CREATE TABLE media.package_job (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    library_id uuid NOT NULL,
    library_kind text NOT NULL,
    project_id uuid,
    idem_key uuid NOT NULL,
    request_sha256 text NOT NULL,
    archive_sha256 text NOT NULL,
    archive_bytes bigint NOT NULL,
    frozen bytea NOT NULL,
    frozen_sha256 text NOT NULL,
    status text NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    library_revision integer NOT NULL,
    project_revision integer NOT NULL,
    result bytea,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT package_job_archive_bytes_check CHECK (((archive_bytes >= 1) AND (archive_bytes <= 524288000))),
    CONSTRAINT package_job_archive_sha256_check CHECK ((archive_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT package_job_check CHECK (((library_kind = 'project'::text) = (project_id IS NOT NULL))),
    CONSTRAINT package_job_check1 CHECK (((status = 'succeeded'::text) = (result IS NOT NULL))),
    CONSTRAINT package_job_frozen_check CHECK (((octet_length(frozen) >= 2) AND (octet_length(frozen) <= 33554432))),
    CONSTRAINT package_job_frozen_sha256_check CHECK ((frozen_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT package_job_library_kind_check CHECK ((library_kind = ANY (ARRAY['personal'::text, 'project'::text]))),
    CONSTRAINT package_job_library_revision_check CHECK ((library_revision >= 0)),
    CONSTRAINT package_job_project_revision_check CHECK ((project_revision >= 0)),
    CONSTRAINT package_job_request_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT package_job_result_check CHECK (((result IS NULL) OR ((octet_length(result) >= 2) AND (octet_length(result) <= 1048576)))),
    CONSTRAINT package_job_revision_check CHECK ((revision > 0)),
    CONSTRAINT package_job_status_check CHECK ((status = ANY (ARRAY['needs_reconciliation'::text, 'succeeded'::text, 'cancelled'::text])))
);

CREATE TABLE media.package_object (
    job_id uuid NOT NULL,
    object_index integer NOT NULL,
    object_key text NOT NULL,
    byte_size bigint NOT NULL,
    content_type text NOT NULL,
    sha256 text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    object_location_id uuid NOT NULL,
    CONSTRAINT package_object_byte_size_check CHECK (((byte_size >= 1) AND (byte_size <= '2147483648'::bigint))),
    CONSTRAINT package_object_object_index_check CHECK (((object_index >= 0) AND (object_index <= 14999))),
    CONSTRAINT package_object_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT package_object_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'verified'::text, 'removed'::text])))
);

CREATE TABLE media.project_copy_object (
    snapshot_id uuid NOT NULL,
    target_asset_id uuid NOT NULL,
    rendition_kind text DEFAULT ''::text NOT NULL,
    source_object_key text NOT NULL,
    target_object_key text NOT NULL,
    byte_size bigint,
    content_type text NOT NULL,
    source_verified boolean DEFAULT false NOT NULL,
    write_started boolean DEFAULT false NOT NULL,
    sha256 text,
    status text DEFAULT 'pending'::text NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    source_location_id uuid NOT NULL,
    target_location_id uuid NOT NULL,
    CONSTRAINT project_copy_object_byte_size_check CHECK ((byte_size > 0)),
    CONSTRAINT project_copy_object_check CHECK ((source_object_key <> target_object_key)),
    CONSTRAINT project_copy_object_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT project_copy_object_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'verified'::text, 'removed'::text])))
);

CREATE TABLE media.project_copy_receipt (
    snapshot_id uuid NOT NULL,
    content_sha256 text NOT NULL,
    asset_count integer NOT NULL,
    rendition_count integer NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_copy_receipt_asset_count_check CHECK ((asset_count >= 0)),
    CONSTRAINT project_copy_receipt_content_sha256_check CHECK ((content_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT project_copy_receipt_rendition_count_check CHECK ((rendition_count >= 0))
);

CREATE TABLE media.project_copy_snapshot (
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    org_id uuid NOT NULL,
    source_project_id uuid NOT NULL,
    target_project_id uuid NOT NULL,
    manifest_sha256 text NOT NULL,
    asset_count integer NOT NULL,
    rendition_count integer NOT NULL,
    content jsonb NOT NULL,
    asset_mapping jsonb NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_copy_snapshot_asset_count_check CHECK ((asset_count >= 0)),
    CONSTRAINT project_copy_snapshot_asset_mapping_check CHECK ((jsonb_typeof(asset_mapping) = 'object'::text)),
    CONSTRAINT project_copy_snapshot_check CHECK ((source_project_id <> target_project_id)),
    CONSTRAINT project_copy_snapshot_content_check CHECK (((jsonb_typeof(content) = 'object'::text) AND (octet_length((content)::text) <= 33554432))),
    CONSTRAINT project_copy_snapshot_manifest_sha256_check CHECK ((manifest_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT project_copy_snapshot_rendition_count_check CHECK ((rendition_count >= 0))
);

CREATE TABLE media.purge_command (
    actor_id uuid NOT NULL,
    org_id uuid NOT NULL,
    idem_key uuid NOT NULL,
    job_id uuid NOT NULL,
    action text NOT NULL,
    request_sha256 text NOT NULL,
    response_body bytea NOT NULL,
    event_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT purge_command_action_check CHECK ((action = ANY (ARRAY['create'::text, 'cancel'::text, 'reconcile'::text]))),
    CONSTRAINT purge_command_request_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT purge_command_response_body_check CHECK (((octet_length(response_body) >= 2) AND (octet_length(response_body) <= 1048576)))
);

CREATE TABLE media.purge_item (
    job_id uuid NOT NULL,
    item_index integer NOT NULL,
    item_id uuid NOT NULL,
    asset_id uuid,
    frozen bytea NOT NULL,
    status text NOT NULL,
    failure_code text,
    canvas_fence_required boolean NOT NULL DEFAULT false,
    canvas_fence_state text CHECK(canvas_fence_state IN ('prepared','cancelled','purged')),
    CONSTRAINT purge_item_canvas_fence_check CHECK ((canvas_fence_required OR canvas_fence_state IS NULL)
      AND (NOT canvas_fence_required OR asset_id IS NOT NULL)),
    CONSTRAINT purge_item_failure_code_check CHECK ((failure_code = ANY (ARRAY['in_use'::text, 'source_unavailable'::text, 'source_changed'::text, 'object_missing'::text, 'object_mismatch'::text, 'object_remove_unknown'::text, 'object_receipt_unknown'::text, 'worker_interrupted'::text, 'cancelled'::text]))),
    CONSTRAINT purge_item_frozen_check CHECK (((octet_length(frozen) >= 2) AND (octet_length(frozen) <= 1048576))),
    CONSTRAINT purge_item_item_index_check CHECK (((item_index >= 0) AND (item_index <= 199))),
    CONSTRAINT purge_item_status_check CHECK ((status = ANY (ARRAY['blocked'::text, 'queued'::text, 'running'::text, 'needs_reconciliation'::text, 'succeeded'::text, 'cancelled'::text])))
);

CREATE TABLE media.purge_job (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    library_id uuid NOT NULL,
    scope_kind text NOT NULL,
    project_id uuid,
    item_count integer NOT NULL,
    status text NOT NULL,
    stage text NOT NULL,
    attempt integer DEFAULT 1 NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    cancellation_requested boolean DEFAULT false NOT NULL,
    needs_reconciliation boolean DEFAULT false NOT NULL,
    execution_unconfirmed boolean DEFAULT false NOT NULL,
    execution_id uuid,
    worker_fence uuid,
    lease_until timestamp with time zone,
    process_ended boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT purge_job_attempt_check CHECK ((attempt > 0)),
    CONSTRAINT purge_job_check CHECK (((scope_kind = 'project'::text) = (project_id IS NOT NULL))),
    CONSTRAINT purge_job_check1 CHECK ((((execution_id IS NULL) AND (worker_fence IS NULL) AND (lease_until IS NULL) AND process_ended) OR ((execution_id IS NOT NULL) AND (worker_fence IS NOT NULL) AND (lease_until IS NOT NULL)))),
    CONSTRAINT purge_job_item_count_check CHECK (((item_count >= 1) AND (item_count <= 200))),
    CONSTRAINT purge_job_revision_check CHECK ((revision > 0)),
    CONSTRAINT purge_job_scope_kind_check CHECK ((scope_kind = ANY (ARRAY['personal'::text, 'project'::text]))),
    CONSTRAINT purge_job_stage_check CHECK ((stage = ANY (ARRAY['frozen'::text, 'verifying'::text, 'removing'::text, 'completed'::text]))),
    CONSTRAINT purge_job_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'needs_reconciliation'::text, 'succeeded'::text, 'partial_failed'::text, 'failed'::text, 'cancel_requested'::text, 'cancelled'::text])))
);

CREATE TABLE media.purge_object (
    job_id uuid NOT NULL,
    item_index integer NOT NULL,
    object_key text NOT NULL,
    rendition_kind text NOT NULL,
    byte_size bigint,
    sha256 text,
    verified boolean DEFAULT false NOT NULL,
    removal_started boolean DEFAULT false NOT NULL,
    removed boolean DEFAULT false NOT NULL,
    object_location_id uuid NOT NULL,
    CONSTRAINT purge_object_byte_size_check CHECK (((byte_size >= 1) AND (byte_size <= '2147483648'::bigint))),
    CONSTRAINT purge_object_check CHECK (((NOT removal_started) OR (verified AND (sha256 IS NOT NULL) AND (byte_size IS NOT NULL)))),
    CONSTRAINT purge_object_check1 CHECK (((NOT removed) OR removal_started)),
    CONSTRAINT purge_object_rendition_kind_check CHECK ((rendition_kind = ANY (ARRAY[''::text, 'thumb_256'::text, 'thumb_640'::text, 'poster'::text, 'proxy_720p'::text, 'waveform'::text, 'audio_preview'::text]))),
    CONSTRAINT purge_object_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text))
);

CREATE TABLE media.rendition (
    id uuid NOT NULL,
    media_asset_id uuid NOT NULL,
    kind text NOT NULL,
    object_key text NOT NULL,
    width integer,
    height integer,
    byte_size bigint,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    object_location_id uuid NOT NULL,
    CONSTRAINT rendition_kind_check CHECK ((kind = ANY (ARRAY['thumb_256'::text, 'thumb_640'::text, 'poster'::text, 'proxy_720p'::text, 'waveform'::text, 'audio_preview'::text])))
);

CREATE TABLE media.storage_bucket_evidence (
    id uuid NOT NULL,
    profile_id text NOT NULL,
    resource_identity text NOT NULL,
    config_sha256 text NOT NULL,
    evidence_sha256 text NOT NULL,
    contract text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT storage_bucket_evidence_config_sha256_check CHECK ((config_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT storage_bucket_evidence_contract_check CHECK ((contract = 'private-flat-never-versioned-standard-v1'::text)),
    CONSTRAINT storage_bucket_evidence_evidence_sha256_check CHECK ((evidence_sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE media.storage_config_revision (
    revision text NOT NULL,
    config_sha256 text NOT NULL,
    profile_id text NOT NULL,
    upload_policy jsonb NOT NULL,
    session_ttl_seconds bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT storage_config_revision_config_sha256_check CHECK ((config_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT storage_config_revision_session_ttl_seconds_check CHECK (((session_ttl_seconds >= 60) AND (session_ttl_seconds <= 604800))),
    CONSTRAINT storage_config_revision_upload_policy_check CHECK ((jsonb_typeof(upload_policy) = 'object'::text))
);

CREATE TABLE media.storage_probe_evidence (
    id uuid NOT NULL,
    profile_id text NOT NULL,
    resource_identity text NOT NULL,
    config_sha256 text NOT NULL,
    evidence_sha256 text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT storage_probe_evidence_config_sha256_check CHECK ((config_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT storage_probe_evidence_evidence_sha256_check CHECK ((evidence_sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE media.storage_probe_intent (
    id uuid NOT NULL,
    profile_id text NOT NULL,
    bucket text NOT NULL,
    config_sha256 text NOT NULL,
    sentinel_key text NOT NULL,
    removal_key text,
    mode text NOT NULL,
    state text DEFAULT 'running'::text NOT NULL,
    evidence_sha256 text,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT storage_probe_intent_check CHECK ((((mode = 'read_write'::text) AND (removal_key = (sentinel_key || '.remove'::text))) OR ((mode = 'read_only'::text) AND (removal_key IS NULL)))),
    CONSTRAINT storage_probe_intent_config_sha256_check CHECK ((config_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT storage_probe_intent_evidence_sha256_check CHECK ((evidence_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT storage_probe_intent_mode_check CHECK ((mode = ANY (ARRAY['read_only'::text, 'read_write'::text]))),
    CONSTRAINT storage_probe_intent_state_check CHECK ((state = ANY (ARRAY['running'::text, 'complete'::text, 'cleaning'::text, 'cleaned'::text])))
);

CREATE TABLE media.storage_profile (
    id text NOT NULL,
    provider text NOT NULL,
    endpoint text NOT NULL,
    signing_endpoint text NOT NULL,
    region text NOT NULL,
    bucket text NOT NULL,
    addressing_style text NOT NULL,
    resource_identity text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT storage_profile_id_check CHECK ((id ~ '^[a-z][a-z0-9-]{0,62}$'::text)),
    CONSTRAINT storage_profile_provider_check CHECK (provider = 'cos'),
    CONSTRAINT storage_profile_resource_identity_check CHECK ((resource_identity ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE media.storage_route (
    singleton integer DEFAULT 1 NOT NULL,
    revision text NOT NULL,
    profile_id text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT storage_route_revision_check CHECK ((revision ~ '^[1-9][0-9]{0,19}$'::text)),
    CONSTRAINT storage_route_singleton_check CHECK ((singleton = 1))
);

CREATE TABLE media.storage_route_lock (
    singleton integer NOT NULL,
    CONSTRAINT storage_route_lock_singleton_check CHECK ((singleton = 1))
);

INSERT INTO media.storage_route_lock(singleton) VALUES (1);

CREATE TABLE media.storage_work_intent (
    id uuid NOT NULL,
    kind text NOT NULL,
    owner_id uuid NOT NULL,
    work_id uuid NOT NULL,
    profile_id text NOT NULL,
    bucket text NOT NULL,
    config_revision text NOT NULL,
    state text DEFAULT 'open'::text NOT NULL,
    closed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT storage_work_intent_check CHECK ((((state = 'open'::text) AND (closed_at IS NULL)) OR ((state <> 'open'::text) AND (closed_at IS NOT NULL)))),
    CONSTRAINT storage_work_intent_kind_check CHECK ((kind = ANY (ARRAY['operation'::text, 'script'::text, 'export'::text, 'depth'::text, 'transcription'::text, 'package'::text, 'transfer'::text, 'project-copy'::text, 'subject-voice'::text, 'avatar'::text]))),
    CONSTRAINT storage_work_intent_owner_id_check CHECK ((owner_id <> '00000000-0000-0000-0000-000000000000'::uuid)),
    CONSTRAINT storage_work_intent_state_check CHECK ((state = ANY (ARRAY['open'::text, 'accepted'::text, 'cancelled'::text]))),
    CONSTRAINT storage_work_intent_work_id_check CHECK ((work_id <> '00000000-0000-0000-0000-000000000000'::uuid))
);

CREATE TABLE media.transfer_command (
    actor_id uuid NOT NULL,
    org_id uuid NOT NULL,
    idem_key uuid NOT NULL,
    job_id uuid NOT NULL,
    action text NOT NULL,
    request_sha256 text NOT NULL,
    response_body bytea NOT NULL,
    event_id uuid,
    event_action text,
    event_attempt integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT transfer_command_action_check CHECK ((action = ANY (ARRAY['create'::text, 'cancel'::text, 'retry'::text, 'reconcile'::text]))),
    CONSTRAINT transfer_command_check CHECK ((((event_id IS NULL) AND (event_action IS NULL) AND (event_attempt IS NULL)) OR ((event_id IS NOT NULL) AND (event_action IS NOT NULL) AND (event_attempt IS NOT NULL)))),
    CONSTRAINT transfer_command_event_action_check CHECK ((event_action = ANY (ARRAY['start'::text, 'cancel'::text, 'reconcile'::text]))),
    CONSTRAINT transfer_command_event_attempt_check CHECK ((event_attempt > 0)),
    CONSTRAINT transfer_command_request_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT transfer_command_response_body_check CHECK (((octet_length(response_body) >= 2) AND (octet_length(response_body) <= 1048576)))
);

CREATE TABLE media.transfer_item (
    job_id uuid NOT NULL,
    item_index integer NOT NULL,
    source_item_id uuid NOT NULL,
    target_item_id uuid NOT NULL,
    source_asset_id uuid,
    target_asset_id uuid,
    frozen bytea NOT NULL,
    status text NOT NULL,
    failure_code text,
    CONSTRAINT transfer_item_check CHECK (((source_asset_id IS NULL) = (target_asset_id IS NULL))),
    CONSTRAINT transfer_item_check1 CHECK (((target_asset_id IS NULL) OR (target_asset_id = target_item_id))),
    CONSTRAINT transfer_item_failure_code_check CHECK ((failure_code = ANY (ARRAY['source_changed'::text, 'source_unavailable'::text, 'target_folder_changed'::text, 'object_missing'::text, 'object_mismatch'::text, 'object_write_unknown'::text, 'object_receipt_unknown'::text, 'object_cleanup_unknown'::text, 'registration_failed'::text, 'worker_interrupted'::text, 'cancelled'::text]))),
    CONSTRAINT transfer_item_frozen_check CHECK (((octet_length(frozen) >= 2) AND (octet_length(frozen) <= 1048576))),
    CONSTRAINT transfer_item_item_index_check CHECK (((item_index >= 0) AND (item_index <= 199))),
    CONSTRAINT transfer_item_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'succeeded'::text, 'failed'::text, 'needs_reconciliation'::text, 'cancelled'::text])))
);

CREATE TABLE media.transfer_job (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    source_scope_id uuid,
    target_scope_id uuid,
    source_org_id uuid,
    target_org_id uuid,
    source_library_id uuid NOT NULL,
    target_library_id uuid NOT NULL,
    source_kind text NOT NULL,
    target_kind text NOT NULL,
    source_project_id uuid,
    target_project_id uuid,
    target_folder_id uuid,
    target_folder_revision integer NOT NULL,
    source_revision integer NOT NULL,
    target_revision integer NOT NULL,
    project_revision integer NOT NULL,
    manifest_sha256 text NOT NULL,
    item_count integer NOT NULL,
    status text NOT NULL,
    stage text NOT NULL,
    attempt integer DEFAULT 1 NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    needs_reconciliation boolean DEFAULT false NOT NULL,
    cancellation_requested boolean DEFAULT false NOT NULL,
    execution_unconfirmed boolean DEFAULT false NOT NULL,
    execution_id uuid,
    worker_fence uuid,
    lease_until timestamp with time zone,
    process_ended boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT transfer_job_attempt_check CHECK ((attempt > 0)),
    CONSTRAINT transfer_job_check CHECK (((source_library_id <> target_library_id) AND (source_kind <> target_kind))),
    CONSTRAINT transfer_job_check1 CHECK (((source_kind = 'project'::text) = (source_project_id IS NOT NULL))),
    CONSTRAINT transfer_job_check2 CHECK (((target_kind = 'project'::text) = (target_project_id IS NOT NULL))),
    CONSTRAINT transfer_job_check3 CHECK ((((target_folder_id IS NULL) AND (target_folder_revision = 0)) OR ((target_folder_id IS NOT NULL) AND (target_folder_revision > 0)))),
    CONSTRAINT transfer_job_check4 CHECK ((((execution_id IS NULL) AND (worker_fence IS NULL) AND (lease_until IS NULL) AND process_ended) OR ((execution_id IS NOT NULL) AND (worker_fence IS NOT NULL) AND (lease_until IS NOT NULL)))),
    CONSTRAINT transfer_job_item_count_check CHECK (((item_count >= 1) AND (item_count <= 200))),
    CONSTRAINT transfer_job_manifest_sha256_check CHECK ((manifest_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT transfer_job_project_revision_check CHECK ((project_revision > 0)),
    CONSTRAINT transfer_job_revision_check CHECK ((revision > 0)),
    CONSTRAINT transfer_job_source_kind_check CHECK ((source_kind = ANY (ARRAY['personal'::text, 'project'::text]))),
    CONSTRAINT transfer_job_source_revision_check CHECK ((source_revision >= 0)),
    CONSTRAINT transfer_job_stage_check CHECK ((stage = ANY (ARRAY['frozen'::text, 'copying'::text, 'registering'::text, 'cleanup'::text, 'completed'::text]))),
    CONSTRAINT transfer_job_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'needs_reconciliation'::text, 'succeeded'::text, 'partial_failed'::text, 'failed'::text, 'cancel_requested'::text, 'cancelled'::text]))),
    CONSTRAINT transfer_job_target_folder_revision_check CHECK ((target_folder_revision >= 0)),
    CONSTRAINT transfer_job_target_kind_check CHECK ((target_kind = ANY (ARRAY['personal'::text, 'project'::text]))),
    CONSTRAINT transfer_job_target_revision_check CHECK ((target_revision >= 0))
);

CREATE TABLE media.transfer_object (
    output_attempt integer NOT NULL CHECK (output_attempt > 0),
    job_id uuid NOT NULL,
    item_index integer NOT NULL,
    rendition_kind text DEFAULT ''::text NOT NULL,
    source_object_key text NOT NULL,
    target_object_key text NOT NULL,
    byte_size bigint,
    content_type text NOT NULL,
    sha256 text,
    source_verified boolean DEFAULT false NOT NULL,
    write_started boolean DEFAULT false NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    source_location_id uuid NOT NULL,
    target_location_id uuid NOT NULL,
    CONSTRAINT transfer_object_byte_size_check CHECK (((byte_size >= 1) AND (byte_size <= '2147483648'::bigint))),
    CONSTRAINT transfer_object_rendition_kind_check CHECK ((rendition_kind = ANY (ARRAY[''::text, 'thumb_256'::text, 'thumb_640'::text, 'poster'::text, 'proxy_720p'::text, 'waveform'::text, 'audio_preview'::text]))),
    CONSTRAINT transfer_object_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT transfer_object_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'verified'::text, 'removed'::text])))
);

CREATE TABLE media.upload_admission (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    scope_id uuid NOT NULL,
    scope_kind text NOT NULL,
    request_key uuid NOT NULL,
    profile_id text NOT NULL,
    bucket text NOT NULL,
    config_revision text NOT NULL,
    policy jsonb NOT NULL,
    accepted_asset_id uuid,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT upload_admission_policy_check CHECK ((jsonb_typeof(policy) = 'object'::text)),
    CONSTRAINT upload_admission_scope_kind_check CHECK ((scope_kind = ANY (ARRAY['project'::text, 'personal'::text])))
);

CREATE TABLE media.upload_request (
    project_id uuid,
    principal_id uuid NOT NULL,
    request_key uuid NOT NULL,
    sha256 text NOT NULL,
    file_name text NOT NULL,
    source_kind text DEFAULT 'local'::text NOT NULL,
    byte_size bigint NOT NULL,
    asset_id uuid NOT NULL,
    response jsonb NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    personal_org_id uuid,
    CONSTRAINT upload_request_byte_size_check CHECK (((byte_size >= 1) AND (byte_size <= 524288000))),
    CONSTRAINT upload_request_file_name_check CHECK (((octet_length(file_name) >= 1) AND (octet_length(file_name) <= 255))),
    CONSTRAINT upload_request_source_kind_check CHECK ((source_kind IN ('local','video_link')) AND (source_kind <> 'video_link' OR project_id IS NULL)),
    CONSTRAINT upload_request_request_key_check CHECK ((request_key <> '00000000-0000-0000-0000-000000000000'::uuid)),
    CONSTRAINT upload_request_response_check CHECK (((jsonb_typeof(response) = 'object'::text) AND (octet_length((response)::text) <= 4096))),
    CONSTRAINT upload_request_scope_check CHECK ((((project_id IS NOT NULL) AND (project_id <> '00000000-0000-0000-0000-000000000000'::uuid) AND (personal_org_id IS NULL)) OR ((project_id IS NULL) AND (personal_org_id IS NOT NULL) AND (personal_org_id <> '00000000-0000-0000-0000-000000000000'::uuid)))),
    CONSTRAINT upload_request_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text))
);
