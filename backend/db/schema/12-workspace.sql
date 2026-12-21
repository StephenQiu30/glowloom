CREATE TABLE workspace.creation_scope (
    id uuid NOT NULL,
    kind text NOT NULL,
    owner_user_id uuid,
    team_id uuid,
    physical_scope_id uuid NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT creation_scope_check CHECK ((((kind = 'personal'::text) AND (owner_user_id IS NOT NULL) AND (team_id IS NULL)) OR ((kind = 'team'::text) AND (owner_user_id IS NULL) AND (team_id IS NOT NULL)))),
    CONSTRAINT creation_scope_kind_check CHECK ((kind = ANY (ARRAY['personal'::text, 'team'::text]))),
    CONSTRAINT creation_scope_revision_check CHECK ((revision > 0))
);

CREATE TABLE workspace.organization (
    id uuid NOT NULL,
    name text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    CONSTRAINT organization_status_check CHECK ((status = ANY (ARRAY['active'::text, 'disabled'::text])))
);

CREATE TABLE workspace.project (
    owner_id uuid,
    initial_canvas_id uuid,
    style_key text,
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    aspect_ratio text NOT NULL,
    style_type text NOT NULL,
    style_subtype text,
    style_preset_id uuid,
    resolution text DEFAULT '1080p'::text NOT NULL,
    allow_overseas_models boolean DEFAULT false NOT NULL,
    default_models jsonb DEFAULT '{}'::jsonb NOT NULL,
    aigc_mark_style jsonb DEFAULT '{"preset": "bottom_right"}'::jsonb NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    archived_at timestamp with time zone,
    delete_time timestamp with time zone,
    purge_after timestamp with time zone,
    revision integer DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    cover_asset_id uuid,
    owner_scope_id uuid,
    CONSTRAINT ck_project_style CHECK (((style_type = 'stylized'::text) = (style_subtype IS NOT NULL))),
    CONSTRAINT project_aspect_ratio_check CHECK ((aspect_ratio = ANY (ARRAY['9:16'::text, '16:9'::text, '1:1'::text, '3:4'::text, '4:3'::text, '21:9'::text]))),
    CONSTRAINT project_cover_nonzero CHECK (((cover_asset_id IS NULL) OR (cover_asset_id <> '00000000-0000-0000-0000-000000000000'::uuid))),
    CONSTRAINT project_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 50))),
    CONSTRAINT project_resolution_check CHECK ((resolution = '1080p'::text)),
    CONSTRAINT project_revision_check CHECK ((revision > 0)),
    CONSTRAINT project_status_check CHECK (status IN ('active','archived','copying','provisioning')),
    CONSTRAINT project_style_key_check CHECK (((style_key IS NULL) OR ((char_length(btrim(style_key)) >= 1) AND (char_length(btrim(style_key)) <= 50)))),
    CONSTRAINT project_style_subtype_check CHECK ((style_subtype = ANY (ARRAY['anime_jp'::text, 'guofeng_xianxia'::text, 'cartoon_3d'::text, 'manhwa'::text]))),
    CONSTRAINT project_style_type_check CHECK ((style_type = ANY (ARRAY['realistic'::text, 'stylized'::text])))
);

CREATE TABLE workspace.project_activity (
    project_id uuid NOT NULL,
    modified_at timestamp with time zone NOT NULL,
    basis text NOT NULL,
    CONSTRAINT project_activity_basis_check CHECK ((basis = ANY (ARRAY['created'::text, 'metadata'::text, 'content'::text, 'legacy_metadata'::text])))
);

CREATE TABLE workspace.project_change_command (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    idem_key uuid NOT NULL,
    action text NOT NULL,
    request_sha256 text NOT NULL,
    status_code smallint NOT NULL,
    response_body jsonb NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_change_command_action_check CHECK ((action = ANY (ARRAY['patch'::text, 'archive'::text, 'unarchive'::text, 'delete'::text, 'restore'::text]))),
    CONSTRAINT project_change_command_request_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT project_change_command_response_body_check CHECK ((jsonb_typeof(response_body) = 'object'::text)),
    CONSTRAINT project_change_command_status_code_check CHECK ((status_code = 200))
);

CREATE TABLE workspace.project_copy_command (
    id uuid NOT NULL,
    copy_job_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    idem_key uuid NOT NULL,
    request_sha256 text NOT NULL,
    response_body jsonb NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_copy_command_request_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT project_copy_command_response_body_check CHECK ((jsonb_typeof(response_body) = 'object'::text))
);

CREATE TABLE workspace.project_copy_job (
    owner_scope_id uuid,
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    request_id uuid DEFAULT gen_random_uuid() NOT NULL,
    idem_key uuid NOT NULL,
    request_sha256 text NOT NULL,
    admission_response jsonb NOT NULL,
    source_project_id uuid NOT NULL,
    source_revision integer NOT NULL,
    target_project_id uuid NOT NULL,
    target_name text NOT NULL,
    status text NOT NULL,
    stage text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    attempt integer DEFAULT 0 NOT NULL,
    worker_id uuid,
    started_at timestamp with time zone,
    manifest jsonb NOT NULL,
    workspace_snapshot jsonb NOT NULL,
    media_receipt jsonb,
    canvas_receipt jsonb,
    failure_code text DEFAULT ''::text NOT NULL,
    retryable boolean DEFAULT false NOT NULL,
    needs_reconciliation boolean DEFAULT false NOT NULL,
    cancellation_requested boolean DEFAULT false NOT NULL,
    reconciliation_requested boolean DEFAULT false NOT NULL,
    execution_unconfirmed boolean DEFAULT false NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    script_receipt jsonb,
    bible_receipt jsonb,
    execution_actor_id uuid,
    CONSTRAINT project_copy_job_admission_response_check CHECK ((jsonb_typeof(admission_response) = 'object'::text)),
    CONSTRAINT project_copy_job_attempt_check CHECK ((attempt >= 0)),
    CONSTRAINT project_copy_job_bible_receipt_check CHECK (((bible_receipt IS NULL) OR (jsonb_typeof(bible_receipt) = 'object'::text))),
    CONSTRAINT project_copy_job_check CHECK ((source_project_id <> target_project_id)),
    CONSTRAINT project_copy_job_check1 CHECK ((NOT (retryable AND needs_reconciliation))),
    CONSTRAINT project_copy_job_manifest_check CHECK ((jsonb_typeof(manifest) = 'object'::text)),
    CONSTRAINT project_copy_job_request_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT project_copy_job_revision_check CHECK ((revision > 0)),
    CONSTRAINT project_copy_job_script_receipt_check CHECK (((script_receipt IS NULL) OR (jsonb_typeof(script_receipt) = 'object'::text))),
    CONSTRAINT project_copy_job_source_revision_check CHECK ((source_revision > 0)),
    CONSTRAINT project_copy_job_stage_check CHECK ((stage = ANY (ARRAY['media'::text, 'bible'::text, 'script'::text, 'canvases'::text, 'finalizing'::text, 'cleanup'::text, 'complete'::text]))),
    CONSTRAINT project_copy_job_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'running'::text, 'failed'::text, 'cancel_requested'::text, 'cancelled'::text, 'succeeded'::text]))),
    CONSTRAINT project_copy_job_target_name_check CHECK (((char_length(target_name) >= 1) AND (char_length(target_name) <= 50))),
    CONSTRAINT project_copy_job_workspace_snapshot_check CHECK ((jsonb_typeof(workspace_snapshot) = 'object'::text))
);

CREATE TABLE workspace.project_creation_receipt (
    actor_id uuid NOT NULL,
    idem_key uuid NOT NULL,
    request_hash text NOT NULL,
    project_id uuid NOT NULL,
    response_body jsonb NOT NULL,
    canvas_operation_id uuid UNIQUE,
    canvas_provision_state text CHECK(canvas_provision_state IN ('pending','aborting','created','failed')),
    canvas_execution jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_creation_receipt_request_hash_check CHECK ((request_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT project_creation_receipt_response_body_check CHECK ((jsonb_typeof(response_body) = 'object'::text)),
    CONSTRAINT project_creation_canvas_execution_check CHECK (
      (canvas_operation_id IS NULL AND canvas_provision_state IS NULL AND canvas_execution IS NULL) OR
      (canvas_operation_id IS NOT NULL AND canvas_provision_state IS NOT NULL AND canvas_execution IS NOT NULL AND jsonb_typeof(canvas_execution) = 'object'))
);

CREATE TABLE workspace.project_folder (
    owner_scope_id uuid,
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    name text NOT NULL,
    cover_project_id uuid,
    cover_asset_id uuid,
    revision integer DEFAULT 1 NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    delete_time timestamp with time zone,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_folder_check CHECK (((cover_project_id IS NULL) = (cover_asset_id IS NULL))),
    CONSTRAINT project_folder_check1 CHECK ((is_delete = (delete_time IS NOT NULL))),
    CONSTRAINT project_folder_name_check CHECK (((char_length(btrim(name)) >= 1) AND (char_length(btrim(name)) <= 160))),
    CONSTRAINT project_folder_revision_check CHECK ((revision > 0))
);

CREATE TABLE workspace.project_folder_command (
    owner_scope_id uuid,
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    idem_key uuid NOT NULL,
    action text NOT NULL,
    request_sha256 text NOT NULL,
    response_body jsonb NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_folder_command_action_check CHECK ((action = ANY (ARRAY['create'::text, 'patch'::text, 'move'::text, 'recycle'::text]))),
    CONSTRAINT project_folder_command_request_sha256_check CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT project_folder_command_response_body_check CHECK ((jsonb_typeof(response_body) = 'object'::text))
);

CREATE TABLE workspace.project_folder_placement (
    owner_scope_id uuid,
    org_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    project_id uuid NOT NULL,
    folder_id uuid,
    revision integer DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT project_folder_placement_revision_check CHECK ((revision > 0))
);

CREATE TABLE workspace.prompt_customization (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    operation text NOT NULL,
    mode text NOT NULL,
    content text NOT NULL,
    base_template_id uuid NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_prompt_customization_content CHECK ((((mode = 'inherit'::text) AND (content = ''::text)) OR ((mode = ANY (ARRAY['append'::text, 'rewrite'::text])) AND (btrim(content) <> ''::text)))),
    CONSTRAINT prompt_customization_content_check CHECK ((char_length(content) <= 12000)),
    CONSTRAINT prompt_customization_mode_check CHECK ((mode = ANY (ARRAY['inherit'::text, 'append'::text, 'rewrite'::text]))),
    CONSTRAINT prompt_customization_operation_check CHECK ((btrim(operation) <> ''::text)),
    CONSTRAINT prompt_customization_revision_check CHECK ((revision > 0))
);

CREATE TABLE workspace.prompt_draft (
    id uuid NOT NULL,
    project_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    revision bigint NOT NULL,
    draft jsonb NOT NULL,
    draft_hash text NOT NULL,
    input_hash text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT prompt_draft_draft_check CHECK (((jsonb_typeof(draft) = 'object'::text) AND (octet_length((draft)::text) <= 1048576))),
    CONSTRAINT prompt_draft_draft_hash_check CHECK ((draft_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT prompt_draft_input_hash_check CHECK ((input_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT prompt_draft_revision_check CHECK (((revision >= 1) AND (revision <= 2147483647)))
);

CREATE TABLE workspace.prompt_draft_receipt (
    actor_id uuid NOT NULL,
    request_key uuid NOT NULL,
    project_id uuid NOT NULL,
    request_hash text NOT NULL,
    response jsonb NOT NULL
);

CREATE TABLE workspace.style_preset (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    project_id uuid,
    owner_user_id uuid,
    library_category text CHECK (library_category IN ('realistic','2d','3d')),
    revision bigint DEFAULT 1 NOT NULL CHECK (revision BETWEEN 1 AND 2147483647),
    name text NOT NULL,
    style_type text NOT NULL,
    style_subtype text,
    prompt_fragment text DEFAULT ''::text NOT NULL,
    negative_prompt text DEFAULT ''::text NOT NULL,
    reference_asset_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    owner_scope_id uuid,
    CONSTRAINT style_preset_style_subtype_check CHECK ((style_subtype = ANY (ARRAY['anime_jp'::text, 'guofeng_xianxia'::text, 'cartoon_3d'::text, 'manhwa'::text]))),
    CONSTRAINT style_preset_style_type_check CHECK ((style_type = ANY (ARRAY['realistic'::text, 'stylized'::text])))
);

CREATE TABLE workspace.style_preset_command (
    actor_id uuid NOT NULL,
    idem_key uuid NOT NULL,
    org_id uuid NOT NULL,
    owner_scope_id uuid NOT NULL,
    preset_id uuid NOT NULL,
    action text NOT NULL CHECK (action IN ('create','patch','delete')),
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
    response_body jsonb NOT NULL CHECK (jsonb_typeof(response_body)='object'),
    create_time timestamptz DEFAULT now() NOT NULL,
    PRIMARY KEY (actor_id,idem_key)
);

-- Keep every adopted image pinned after edits and soft deletion.
CREATE TABLE workspace.style_preset_reference (
    preset_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    PRIMARY KEY(preset_id,asset_id)
);
CREATE INDEX style_preset_library_idx ON workspace.style_preset(owner_scope_id,owner_user_id,name,id) WHERE NOT is_delete AND project_id IS NULL;
CREATE INDEX style_preset_reference_asset_idx ON workspace.style_preset_reference(asset_id);
CREATE INDEX style_preset_media_refs_idx ON workspace.style_preset USING gin(reference_asset_ids);


CREATE TABLE workspace.team (
    id uuid NOT NULL,
    name text NOT NULL,
    avatar_asset_id uuid,
    created_by uuid NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    resume_status text,
    governance_blocked boolean DEFAULT false NOT NULL,
    auth_epoch bigint DEFAULT 1 NOT NULL,
    invitation_enabled boolean DEFAULT true NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT team_auth_epoch_check CHECK ((auth_epoch > 0)),
    CONSTRAINT team_check CHECK (((status = 'suspended'::text) = (resume_status IS NOT NULL))),
    CONSTRAINT team_name_check CHECK (((char_length(name) >= 2) AND (char_length(name) <= 50))),
    CONSTRAINT team_resume_status_check CHECK ((resume_status = ANY (ARRAY['active'::text, 'archived'::text]))),
    CONSTRAINT team_revision_check CHECK ((revision > 0)),
    CONSTRAINT team_status_check CHECK ((status = ANY (ARRAY['active'::text, 'archived'::text, 'suspended'::text])))
);

CREATE TABLE workspace.team_member (
    team_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role text NOT NULL,
    status text NOT NULL,
    auth_epoch bigint DEFAULT 1 NOT NULL,
    joined_at timestamp with time zone NOT NULL,
    joined_by uuid,
    source text NOT NULL,
    last_team_activity_at timestamp with time zone,
    revision bigint DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT team_member_auth_epoch_check CHECK ((auth_epoch > 0)),
    CONSTRAINT team_member_revision_check CHECK ((revision > 0)),
    CONSTRAINT team_member_role_check CHECK ((role = ANY (ARRAY['team_owner'::text, 'team_admin'::text, 'member'::text, 'viewer'::text]))),
    CONSTRAINT team_member_source_check CHECK ((source = ANY (ARRAY['created'::text, 'invited'::text, 'migrated'::text, 'transferred'::text]))),
    CONSTRAINT team_member_status_check CHECK ((status = ANY (ARRAY['active'::text, 'suspended'::text, 'removed'::text])))
);
