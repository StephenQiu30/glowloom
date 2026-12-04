CREATE TABLE bible."character" (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    revision bigint NOT NULL,
    current_version_id uuid NOT NULL,
    confirmed_version_id uuid,
    redirect_id uuid,
    is_delete boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT character_check CHECK (((redirect_id IS NULL) OR (redirect_id <> id))),
    CONSTRAINT character_revision_check CHECK (((revision >= 1) AND (revision <= 2147483647)))
);

CREATE TABLE bible.character_confirmation (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    entry_id uuid NOT NULL,
    version_id uuid NOT NULL,
    revision bigint NOT NULL,
    actor_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT character_confirmation_revision_check CHECK ((revision > 0))
);

CREATE TABLE bible.character_redirect (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    source_id uuid NOT NULL,
    target_id uuid NOT NULL,
    source_version_id uuid NOT NULL,
    target_version_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT character_redirect_check CHECK ((source_id <> target_id))
);

CREATE TABLE bible.character_split (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    source_id uuid NOT NULL,
    source_version_id uuid NOT NULL,
    target_id uuid NOT NULL,
    target_version_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT character_split_check CHECK ((source_id <> target_id))
);

CREATE TABLE bible.character_version (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    entry_id uuid NOT NULL,
    version_no bigint NOT NULL,
    previous_id uuid,
    actor_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    origin text NOT NULL,
    result_source jsonb,
    content jsonb NOT NULL,
    content_sha256 text NOT NULL,
    CONSTRAINT character_version_check CHECK ((((version_no = 1) AND (previous_id IS NULL)) OR ((version_no > 1) AND (previous_id IS NOT NULL)))),
    CONSTRAINT character_version_check1 CHECK ((((origin = 'manual'::text) AND (result_source IS NULL)) OR ((origin = 'ai'::text) AND (jsonb_typeof(result_source) = 'object'::text)))),
    CONSTRAINT character_version_content_check CHECK (((jsonb_typeof(content) = 'object'::text) AND (pg_column_size(content) <= 4194304))),
    CONSTRAINT character_version_content_sha256_check CHECK ((content_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT character_version_origin_check CHECK ((origin = ANY (ARRAY['manual'::text, 'ai'::text]))),
    CONSTRAINT character_version_version_no_check CHECK (((version_no >= 1) AND (version_no <= 2147483647)))
);

CREATE TABLE bible.command (
    actor_id uuid NOT NULL,
    request_id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    kind text NOT NULL,
    action text NOT NULL,
    request_hash text NOT NULL,
    response jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT command_kind_check CHECK ((kind = ANY (ARRAY['character'::text, 'location'::text, 'prop'::text]))),
    CONSTRAINT command_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT command_response_check CHECK (((jsonb_typeof(response) = 'object'::text) AND (pg_column_size(response) <= 16384)))
);

CREATE TABLE bible.copy_cleanup_receipt (
    snapshot_id uuid CONSTRAINT copy_transfer_receipt_snapshot_id_not_null NOT NULL,
    manifest_sha256 text CONSTRAINT copy_transfer_receipt_manifest_sha256_not_null NOT NULL,
    content_sha256 text CONSTRAINT copy_transfer_receipt_content_sha256_not_null NOT NULL,
    created_at timestamp with time zone CONSTRAINT copy_transfer_receipt_created_at_not_null NOT NULL,
    CONSTRAINT copy_transfer_receipt_content_sha256_check CHECK ((content_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT copy_transfer_receipt_manifest_sha256_check CHECK ((manifest_sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE bible.copy_receipt (
    snapshot_id uuid CONSTRAINT copy_transfer_receipt_snapshot_id_not_null NOT NULL,
    manifest_sha256 text CONSTRAINT copy_transfer_receipt_manifest_sha256_not_null NOT NULL,
    content_sha256 text CONSTRAINT copy_transfer_receipt_content_sha256_not_null NOT NULL,
    created_at timestamp with time zone CONSTRAINT copy_transfer_receipt_created_at_not_null NOT NULL,
    CONSTRAINT copy_transfer_receipt_content_sha256_check CHECK ((content_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT copy_transfer_receipt_manifest_sha256_check CHECK ((manifest_sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE bible.copy_snapshot (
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

CREATE TABLE bible.copy_transfer_receipt (
    snapshot_id uuid NOT NULL,
    manifest_sha256 text NOT NULL,
    content_sha256 text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT copy_transfer_receipt_content_sha256_check CHECK ((content_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT copy_transfer_receipt_manifest_sha256_check CHECK ((manifest_sha256 ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE bible.location (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    revision bigint NOT NULL,
    current_version_id uuid NOT NULL,
    confirmed_version_id uuid,
    is_delete boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT location_revision_check CHECK (((revision >= 1) AND (revision <= 2147483647)))
);

CREATE TABLE bible.location_confirmation (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    entry_id uuid NOT NULL,
    version_id uuid NOT NULL,
    revision bigint NOT NULL,
    actor_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT location_confirmation_revision_check CHECK ((revision > 0))
);

CREATE TABLE bible.location_version (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    entry_id uuid NOT NULL,
    version_no bigint NOT NULL,
    previous_id uuid,
    actor_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    origin text NOT NULL,
    result_source jsonb,
    content jsonb NOT NULL,
    content_sha256 text NOT NULL,
    CONSTRAINT location_version_check CHECK ((((version_no = 1) AND (previous_id IS NULL)) OR ((version_no > 1) AND (previous_id IS NOT NULL)))),
    CONSTRAINT location_version_check1 CHECK ((((origin = 'manual'::text) AND (result_source IS NULL)) OR ((origin = 'ai'::text) AND (jsonb_typeof(result_source) = 'object'::text)))),
    CONSTRAINT location_version_content_check CHECK (((jsonb_typeof(content) = 'object'::text) AND (pg_column_size(content) <= 4194304))),
    CONSTRAINT location_version_content_sha256_check CHECK ((content_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT location_version_origin_check CHECK ((origin = ANY (ARRAY['manual'::text, 'ai'::text]))),
    CONSTRAINT location_version_version_no_check CHECK (((version_no >= 1) AND (version_no <= 2147483647)))
);

CREATE TABLE bible.look (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    character_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL
);

CREATE TABLE bible.look_version (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    look_id uuid NOT NULL,
    character_version_id uuid NOT NULL,
    "position" integer NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    is_default boolean NOT NULL,
    applies_to jsonb,
    CONSTRAINT look_version_description_check CHECK ((char_length(description) <= 8192)),
    CONSTRAINT look_version_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 512))),
    CONSTRAINT look_version_position_check CHECK ((("position" >= 0) AND ("position" <= 199)))
);

CREATE TABLE bible.prop (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    revision bigint NOT NULL,
    current_version_id uuid NOT NULL,
    confirmed_version_id uuid,
    is_delete boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT prop_revision_check CHECK (((revision >= 1) AND (revision <= 2147483647)))
);

CREATE TABLE bible.prop_confirmation (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    entry_id uuid NOT NULL,
    version_id uuid NOT NULL,
    revision bigint NOT NULL,
    actor_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT prop_confirmation_revision_check CHECK ((revision > 0))
);

CREATE TABLE bible.prop_version (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    entry_id uuid NOT NULL,
    version_no bigint NOT NULL,
    previous_id uuid,
    actor_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    origin text NOT NULL,
    result_source jsonb,
    content jsonb NOT NULL,
    content_sha256 text NOT NULL,
    CONSTRAINT prop_version_check CHECK ((((version_no = 1) AND (previous_id IS NULL)) OR ((version_no > 1) AND (previous_id IS NOT NULL)))),
    CONSTRAINT prop_version_check1 CHECK ((((origin = 'manual'::text) AND (result_source IS NULL)) OR ((origin = 'ai'::text) AND (jsonb_typeof(result_source) = 'object'::text)))),
    CONSTRAINT prop_version_content_check CHECK (((jsonb_typeof(content) = 'object'::text) AND (pg_column_size(content) <= 4194304))),
    CONSTRAINT prop_version_content_sha256_check CHECK ((content_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT prop_version_origin_check CHECK ((origin = ANY (ARRAY['manual'::text, 'ai'::text]))),
    CONSTRAINT prop_version_version_no_check CHECK (((version_no >= 1) AND (version_no <= 2147483647)))
);

CREATE TABLE bible.reference_version (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    look_version_id uuid NOT NULL,
    "position" integer NOT NULL,
    role text NOT NULL,
    media_asset_id uuid NOT NULL,
    media_revision bigint NOT NULL,
    media_sha256 text NOT NULL,
    media_bytes bigint NOT NULL,
    rendition_id uuid NOT NULL,
    rendition_sha256 text NOT NULL,
    CONSTRAINT reference_version_media_bytes_check CHECK ((media_bytes > 0)),
    CONSTRAINT reference_version_media_revision_check CHECK ((media_revision > 0)),
    CONSTRAINT reference_version_media_sha256_check CHECK ((media_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT reference_version_position_check CHECK ((("position" >= 0) AND ("position" <= 7))),
    CONSTRAINT reference_version_rendition_sha256_check CHECK ((rendition_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT reference_version_role_check CHECK ((role = ANY (ARRAY['primary'::text, 'front'::text, 'side'::text, 'back'::text, 'turnaround_sheet'::text, 'expression_sheet'::text])))
);

CREATE TABLE bible.voice_version (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    character_version_id uuid NOT NULL,
    source_kind text NOT NULL,
    content jsonb NOT NULL,
    CONSTRAINT voice_version_content_check CHECK ((jsonb_typeof(content) = 'object'::text)),
    CONSTRAINT voice_version_source_kind_check CHECK ((source_kind = ANY (ARRAY['catalog'::text, 'sample'::text])))
);
