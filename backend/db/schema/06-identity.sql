CREATE TABLE identity.auth_challenge (
    id uuid NOT NULL,
    operation_id uuid NOT NULL,
    purpose text NOT NULL,
    email_key text NOT NULL,
    user_id uuid,
    email_version bigint,
    credential_epoch bigint,
    proof_digest bytea NOT NULL,
    proof_key_id text NOT NULL,
    flow_secret_digest bytea,
    attempts smallint DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    invitation_id uuid,
    invitation_revision bigint,
    CONSTRAINT auth_challenge_attempts_check CHECK (((attempts >= 0) AND (attempts <= 5))),
    CONSTRAINT auth_challenge_check CHECK ((expires_at > created_at)),
    CONSTRAINT auth_challenge_credential_epoch_check CHECK ((credential_epoch > 0)),
    CONSTRAINT auth_challenge_email_version_check CHECK ((email_version > 0)),
    CONSTRAINT auth_challenge_flow_secret_digest_check CHECK ((octet_length(flow_secret_digest) = 32)),
    CONSTRAINT auth_challenge_invitation_revision_check CHECK ((invitation_revision > 0)),
    CONSTRAINT auth_challenge_proof_digest_check CHECK ((octet_length(proof_digest) = 32)),
    CONSTRAINT auth_challenge_purpose_check CHECK ((purpose = ANY (ARRAY['registration_code'::text, 'registration_grant'::text, 'password_reset'::text, 'email_old'::text, 'email_new'::text, 'deletion_confirm'::text, 'migration_bind'::text])))
);

CREATE TABLE identity.auth_event (
    id uuid NOT NULL,
    account_id uuid,
    action text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT auth_event_action_check CHECK ((action = ANY (ARRAY['registered'::text, 'logged_in'::text, 'login_failed'::text, 'logged_out'::text, 'password_changed'::text])))
);

CREATE TABLE identity.authority_proposal (
    id uuid NOT NULL,
    kind text NOT NULL,
    team_id uuid,
    source_user_id uuid NOT NULL,
    target_user_id uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    reason text NOT NULL,
    source_authority_revision bigint NOT NULL,
    target_revision bigint NOT NULL,
    team_revision bigint,
    revision bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    target_email_version bigint DEFAULT 1 NOT NULL,
    target_credential_epoch bigint DEFAULT 1 NOT NULL,
    CONSTRAINT authority_proposal_check CHECK (((kind = 'platform_grant'::text) = (team_id IS NULL))),
    CONSTRAINT authority_proposal_check1 CHECK (((team_id IS NULL) = (team_revision IS NULL))),
    CONSTRAINT authority_proposal_check2 CHECK ((source_user_id <> target_user_id)),
    CONSTRAINT authority_proposal_kind_check CHECK ((kind = ANY (ARRAY['platform_grant'::text, 'team_transfer'::text, 'platform_takeover'::text]))),
    CONSTRAINT authority_proposal_reason_check CHECK (((char_length(reason) >= 5) AND (char_length(reason) <= 500))),
    CONSTRAINT authority_proposal_revision_check CHECK ((revision > 0)),
    CONSTRAINT authority_proposal_source_authority_revision_check CHECK ((source_authority_revision > 0)),
    CONSTRAINT authority_proposal_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text, 'cancelled'::text, 'expired'::text]))),
    CONSTRAINT authority_proposal_target_credential_epoch_check CHECK ((target_credential_epoch > 0)),
    CONSTRAINT authority_proposal_target_email_version_check CHECK ((target_email_version > 0)),
    CONSTRAINT authority_proposal_target_revision_check CHECK ((target_revision > 0))
);

CREATE TABLE identity.directory_export (
    id uuid NOT NULL,
    actor_id uuid NOT NULL,
    team_id uuid,
    scope_kind text NOT NULL,
    scope_id uuid NOT NULL,
    request_key uuid NOT NULL,
    actor_session_id uuid NOT NULL,
    credential_epoch bigint NOT NULL,
    platform_epoch bigint NOT NULL,
    team_revision bigint DEFAULT 0 NOT NULL,
    filter_snapshot jsonb NOT NULL,
    snapshot_payload bytea,
    snapshot_key_id text NOT NULL,
    as_of timestamp with time zone NOT NULL,
    status text NOT NULL,
    row_count integer NOT NULL,
    private_object_id uuid,
    storage_location_id uuid,
    storage_intent_id uuid,
    storage_profile_id text,
    storage_bucket text,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    error_category text DEFAULT ''::text NOT NULL,
    CONSTRAINT directory_export_check CHECK ((((scope_kind = 'platform'::text) AND (team_id IS NULL) AND (scope_id = '00000000-0000-0000-0000-000000000000'::uuid)) OR ((scope_kind = 'team'::text) AND (team_id IS NOT NULL) AND (scope_id = team_id)))),
    CONSTRAINT directory_export_storage_identity_check CHECK (((private_object_id IS NULL) AND (storage_location_id IS NULL) AND (storage_intent_id IS NULL) AND (storage_profile_id IS NULL) AND (storage_bucket IS NULL)) OR ((private_object_id IS NOT NULL) AND (storage_location_id IS NOT NULL) AND (storage_intent_id IS NOT NULL) AND (storage_profile_id IS NOT NULL) AND (storage_bucket IS NOT NULL))),
    CONSTRAINT directory_export_row_count_check CHECK (((row_count >= 0) AND (row_count <= 10000))),
    CONSTRAINT directory_export_scope_kind_check CHECK ((scope_kind = ANY (ARRAY['platform'::text, 'team'::text]))),
    CONSTRAINT directory_export_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'running'::text, 'completed'::text, 'failed'::text, 'expired'::text, 'revoked'::text])))
);

CREATE TABLE identity.email_budget (
    bucket_key text NOT NULL,
    sent_at timestamp with time zone[] DEFAULT '{}'::timestamp with time zone[] NOT NULL,
    failed_at timestamp with time zone[] DEFAULT '{}'::timestamp with time zone[] NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    CONSTRAINT email_budget_revision_check CHECK ((revision > 0))
);

CREATE TABLE identity.invitation (
    id uuid NOT NULL,
    kind text NOT NULL,
    team_id uuid,
    email_key text NOT NULL,
    team_role text,
    inviter_id uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    token_hash bytea NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    accepted_user_id uuid,
    membership_revision bigint,
    revision bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    platform_issued boolean DEFAULT false NOT NULL,
    canvas_id uuid,
    project_id uuid,
    scope_id uuid,
    link_key_id text,
    link_secret bytea,
    CONSTRAINT invitation_canvas_target_check CHECK (
        (canvas_id IS NULL AND project_id IS NULL AND scope_id IS NULL) OR
        (canvas_id IS NOT NULL AND project_id IS NOT NULL AND scope_id IS NOT NULL AND kind = 'team' AND team_role = 'member' AND NOT platform_issued)
    ),
    CONSTRAINT invitation_link_secret_check CHECK (
        (link_secret IS NULL AND link_key_id IS NULL) OR
        (link_secret IS NOT NULL AND link_key_id IS NOT NULL AND canvas_id IS NOT NULL AND status = 'pending')
    ),
    CONSTRAINT invitation_check CHECK ((((kind = 'account'::text) AND (team_id IS NULL) AND (team_role IS NULL)) OR ((kind = 'team'::text) AND (team_id IS NOT NULL) AND (team_role IS NOT NULL)))),
    CONSTRAINT invitation_kind_check CHECK ((kind = ANY (ARRAY['account'::text, 'team'::text]))),
    CONSTRAINT invitation_revision_check CHECK ((revision > 0)),
    CONSTRAINT invitation_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text, 'revoked'::text, 'expired'::text]))),
    CONSTRAINT invitation_team_role_check CHECK ((team_role = ANY (ARRAY['member'::text, 'team_admin'::text, 'viewer'::text]))),
    CONSTRAINT invitation_token_hash_check CHECK ((octet_length(token_hash) = 32))
);

CREATE TABLE identity.login_guard (
    login_key text NOT NULL,
    failure_times timestamp with time zone[] DEFAULT '{}'::timestamp with time zone[] NOT NULL,
    locked_until timestamp with time zone,
    CONSTRAINT login_guard_failure_times_check CHECK ((cardinality(failure_times) <= 5)),
    CONSTRAINT login_guard_login_key_check CHECK ((login_key ~ '^[a-z0-9._-]{1,64}$'::text))
);

CREATE TABLE identity.mail_delivery (
    event_id uuid NOT NULL,
    challenge_id uuid,
    template text NOT NULL,
    recipient text NOT NULL,
    encrypted_payload bytea,
    key_id text,
    status text DEFAULT 'pending'::text NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    lease_until timestamp with time zone,
    provider_message_id text,
    error_category text,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    invitation_id uuid,
    invitation_revision bigint,
    CONSTRAINT mail_delivery_attempt_count_check CHECK ((attempt_count >= 0)),
    CONSTRAINT mail_delivery_check CHECK (((encrypted_payload IS NULL) = (key_id IS NULL))),
    CONSTRAINT mail_delivery_invitation_revision_check CHECK ((invitation_revision > 0)),
    CONSTRAINT mail_delivery_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'leased'::text, 'submitted'::text, 'delivered'::text, 'bounced'::text, 'failed'::text, 'expired'::text])))
);

CREATE TABLE identity.platform_settings (
    singleton boolean DEFAULT true NOT NULL,
    registration_enabled boolean DEFAULT false NOT NULL,
    team_creation_enabled boolean DEFAULT true NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    updated_by uuid,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT platform_settings_revision_check CHECK ((revision > 0)),
    CONSTRAINT platform_settings_singleton_check CHECK (singleton)
);

CREATE TABLE identity.security_event (
    id uuid NOT NULL,
    actor_id uuid,
    target_user_id uuid,
    team_id uuid,
    scope_kind text NOT NULL,
    action text NOT NULL,
    result text NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    request_id text DEFAULT ''::text NOT NULL,
    safe_diff jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT security_event_safe_diff_check CHECK ((jsonb_typeof(safe_diff) = 'object'::text))
);

CREATE TABLE identity.session_refresh_token (
    id uuid NOT NULL,
    session_id uuid NOT NULL,
    generation bigint NOT NULL,
    token_digest bytea NOT NULL,
    issued_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    revoked_at timestamp with time zone,
    rotation_request_id uuid,
    replay_until timestamp with time zone,
    receipt_ciphertext bytea,
    CONSTRAINT session_refresh_token_check CHECK (((consumed_at IS NULL) = (rotation_request_id IS NULL))),
    CONSTRAINT session_refresh_token_check1 CHECK (((replay_until IS NULL) = (receipt_ciphertext IS NULL))),
    CONSTRAINT session_refresh_token_check2 CHECK (((replay_until IS NULL) OR ((consumed_at IS NOT NULL) AND (replay_until > consumed_at) AND (replay_until <= (consumed_at + '00:00:10'::interval)) AND (octet_length(receipt_ciphertext) > 0)))),
    CONSTRAINT session_refresh_token_check3 CHECK (((consumed_at IS NULL) OR (consumed_at >= issued_at))),
    CONSTRAINT session_refresh_token_check4 CHECK (((revoked_at IS NULL) OR (revoked_at >= issued_at))),
    CONSTRAINT session_refresh_token_generation_check CHECK ((generation >= 0)),
    CONSTRAINT session_refresh_token_token_digest_check CHECK ((octet_length(token_digest) = 32))
);

CREATE TABLE identity."user" (
    id uuid NOT NULL,
    org_id uuid NOT NULL,
    login_name public.citext NOT NULL,
    display_name text NOT NULL,
    role text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    password_hash text NOT NULL,
    must_change_password boolean DEFAULT true NOT NULL,
    password_changed_at timestamp with time zone,
    failed_login_count integer DEFAULT 0 NOT NULL,
    locked_until timestamp with time zone,
    session_epoch integer DEFAULT 1 NOT NULL,
    last_login_at timestamp with time zone,
    revision integer DEFAULT 1 NOT NULL,
    create_time timestamp with time zone DEFAULT now() NOT NULL,
    update_time timestamp with time zone DEFAULT now() NOT NULL,
    is_delete boolean DEFAULT false NOT NULL,
    email_key text,
    email_verified_at timestamp with time zone,
    email_version bigint DEFAULT 1 NOT NULL,
    platform_role text DEFAULT 'creator'::text NOT NULL,
    platform_epoch bigint DEFAULT 1 NOT NULL,
    avatar_asset_id uuid,
    terms_version text,
    terms_accepted_at timestamp with time zone,
    theme text DEFAULT 'dark'::text NOT NULL,
    prompt_suffix text DEFAULT ''::text NOT NULL,
    bio text DEFAULT '' NOT NULL,
    canvas_background text DEFAULT 'dots' NOT NULL,
    CONSTRAINT user_bio_check CHECK (char_length(bio) <= 100),
    CONSTRAINT user_canvas_background_check CHECK (canvas_background IN ('dots','lines','blank')),
    deleted_at timestamp with time zone,
    CONSTRAINT user_display_name_check CHECK (((char_length(display_name) >= 1) AND (char_length(display_name) <= 50))),
    CONSTRAINT user_email_key_check CHECK (((email_key IS NULL) OR (((octet_length(email_key) >= 3) AND (octet_length(email_key) <= 254)) AND (email_key = lower(btrim(email_key))) AND (email_key !~ '[^\x21-\x7e]'::text) AND (email_key ~ '^[^@]+@[^@]+$'::text)))),
    CONSTRAINT user_email_proof_check CHECK (((email_key IS NULL) = (email_verified_at IS NULL))),
    CONSTRAINT user_email_version_check CHECK ((email_version > 0)),
    CONSTRAINT user_failed_login_count_check CHECK ((failed_login_count >= 0)),
    CONSTRAINT user_platform_epoch_check CHECK ((platform_epoch > 0)),
    CONSTRAINT user_platform_role_check CHECK ((platform_role = ANY (ARRAY['creator'::text, 'platform_admin'::text]))),
    CONSTRAINT user_prompt_suffix_check CHECK ((char_length(prompt_suffix) <= 2000)),
    CONSTRAINT user_revision_check CHECK ((revision > 0)),
    CONSTRAINT user_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'producer'::text]))),
    CONSTRAINT user_session_epoch_check CHECK ((session_epoch > 0)),
    CONSTRAINT user_status_check CHECK ((status = ANY (ARRAY['active'::text, 'disabled'::text]))),
    CONSTRAINT user_terms_check CHECK (((terms_version IS NULL) = (terms_accepted_at IS NULL))),
    CONSTRAINT user_theme_check CHECK ((theme = ANY (ARRAY['light'::text, 'dark'::text, 'system'::text])))
);

CREATE TABLE identity.user_session (
    id uuid NOT NULL,
    account_id uuid NOT NULL,
    token_hash bytea NOT NULL,
    credential_revision bigint NOT NULL,
    created_at timestamp with time zone NOT NULL,
    last_active_at timestamp with time zone NOT NULL,
    absolute_expires_at timestamp with time zone NOT NULL,
    persistent boolean NOT NULL,
    protocol_version smallint DEFAULT 1 NOT NULL,
    idle_timeout_seconds integer DEFAULT 43200 NOT NULL,
    refresh_generation bigint DEFAULT 0 NOT NULL,
    revoked_at timestamp with time zone,
    device_summary text DEFAULT ''::text NOT NULL,
    reauth_at timestamp with time zone,
    reauth_epoch bigint,
    csrf_hash bytea,
    CONSTRAINT user_session_check CHECK (((last_active_at >= created_at) AND (absolute_expires_at > created_at))),
    CONSTRAINT user_session_credential_revision_check CHECK ((credential_revision > 0)),
    CONSTRAINT user_session_csrf_hash_check CHECK ((octet_length(csrf_hash) = 32)),
    CONSTRAINT user_session_device_summary_check CHECK ((char_length(device_summary) <= 256)),
    CONSTRAINT user_session_idle_timeout_seconds_check CHECK ((idle_timeout_seconds > 0)),
    CONSTRAINT user_session_protocol_version_check CHECK ((protocol_version = ANY (ARRAY[1, 2]))),
    CONSTRAINT user_session_reauth_check CHECK (((reauth_at IS NULL) = (reauth_epoch IS NULL))),
    CONSTRAINT user_session_reauth_epoch_check CHECK ((reauth_epoch > 0)),
    CONSTRAINT user_session_refresh_generation_check CHECK ((refresh_generation >= 0)),
    CONSTRAINT user_session_token_hash_check CHECK ((octet_length(token_hash) = 32))
);

-- Identity-owned original revocation commands outlive account/session cleanup.
-- No account/session FK: the source transaction validates ownership while holding
-- the account, actor-session and target-session policy locks. Recovery binds only
-- to these durable IDs; deleting a session must never erase source responsibility
-- or permit that session's revocation history to be recreated under a new command.
CREATE TABLE identity.session_revocation (
    session_id uuid PRIMARY KEY CHECK (session_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    account_id uuid NOT NULL CHECK (account_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    request_session_id uuid NOT NULL CHECK (request_session_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    coordination_id uuid NOT NULL UNIQUE CHECK (coordination_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    expected_epoch bigint NOT NULL CHECK (expected_epoch >= 0),
    requested_at timestamptz NOT NULL,
    completed_at timestamptz CHECK (completed_at >= requested_at)
);

-- Accepted public intents and their original evidence outlive ordinary credential
-- cleanup. Only same-owner durable journals are referenced; no account/session FK
-- can erase or prevent recovery of a previously committed responsibility.
CREATE TABLE identity.session_revocation_request (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'::uuid),
    idem_key uuid NOT NULL CHECK (idem_key <> '00000000-0000-0000-0000-000000000000'::uuid),
    account_id uuid NOT NULL CHECK (account_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    request_session_id uuid NOT NULL CHECK (request_session_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    action text NOT NULL CHECK (action IN ('revoke_session','revoke_others','refresh_reuse')),
    target_session_id uuid CHECK (target_session_id <> '00000000-0000-0000-0000-000000000000'::uuid),
    requested_at timestamptz NOT NULL,
    completed_at timestamptz CHECK (completed_at >= requested_at),
    UNIQUE (account_id,request_session_id,idem_key),
    CHECK ((action='revoke_session' AND target_session_id IS NOT NULL) OR
           (action='revoke_others' AND target_session_id IS NULL) OR
           (action='refresh_reuse' AND target_session_id IS NOT NULL AND target_session_id=request_session_id))
);

CREATE TABLE identity.session_revocation_request_target (
    request_id uuid NOT NULL REFERENCES identity.session_revocation_request(id),
    session_id uuid NOT NULL REFERENCES identity.session_revocation(session_id),
    PRIMARY KEY (request_id,session_id)
);

CREATE TABLE identity.session_revocation_request_proof (
    request_id uuid NOT NULL REFERENCES identity.session_revocation_request(id),
    kind text NOT NULL CHECK (kind IN ('legacy','access','refresh')),
    token_digest bytea NOT NULL CHECK (octet_length(token_digest)=32),
    csrf_hash bytea NOT NULL CHECK (octet_length(csrf_hash)=32),
    PRIMARY KEY (request_id,kind)
);
CREATE INDEX session_revocation_request_proof_digest_idx
    ON identity.session_revocation_request_proof(kind,token_digest);
