-- Database-enforced technical-record ownership and per-domain runtime ACLs.
-- Applying this policy to existing children also protects accidental direct
-- grants. Future offline partitions receive no runtime ACL/default privileges.
DO $$
DECLARE
  target regclass;
  column_names text;
BEGIN
  FOR target IN
    SELECT oid FROM pg_class WHERE oid IN (
      'audit.audit_log'::regclass,'infra.idempotency_record'::regclass,
      'infra.outbox'::regclass,'infra.outbox_dead_letter'::regclass,
      'infra.outbox_dead_letter_audit'::regclass,'infra.processed_event'::regclass,
      'infra.task_work'::regclass
    ) OR oid IN (
      SELECT inhrelid FROM pg_inherits WHERE inhparent IN ('audit.audit_log'::regclass,'infra.outbox'::regclass)
    )
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format('CREATE POLICY owner_isolation ON %s USING (service_owner = infra.runtime_owner()) WITH CHECK (service_owner = infra.runtime_owner())', target);
    -- Preserve the original mutable columns, never grant UPDATE(service_owner).
    IF has_table_privilege('glowloom_app',target,'UPDATE') THEN
      SELECT string_agg(quote_ident(attname),',' ORDER BY attnum) INTO column_names
        FROM pg_attribute WHERE attrelid=target AND attnum>0 AND NOT attisdropped AND attname<>'service_owner';
      EXECUTE format('REVOKE UPDATE ON %s FROM glowloom_app',target);
      EXECUTE format('GRANT UPDATE(%s) ON %s TO glowloom_app',column_names,target);
    END IF;
  END LOOP;
END $$;

-- Reuse the final legacy ACL as the mutation contract, including column-level
-- UPDATE restrictions. This is initialization-time GRANT only, not runtime DDL
-- or role inheritance. No schema-wide business grants and no child-table grants.
DO $$
DECLARE
  owned_table record;
  table_privilege text;
  column_grant record;
  runtime_role text;
BEGIN
  FOR owned_table IN
    SELECT c.oid,n.nspname,c.relname,
      CASE WHEN n.nspname='identity' THEN 'identity'
           WHEN n.nspname IN ('workspace','canvas','script','bible','subject') THEN 'creation'
           WHEN n.nspname IN ('media','mediatool') THEN 'media'
           WHEN n.nspname IN ('operation','catalog','billing') THEN 'execution'
           WHEN n.nspname='agent_business' AND c.relname='operation_commitment' THEN 'execution'
           WHEN n.nspname='agent_business' THEN 'creation'
           ELSE NULL END AS domain_owner
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('identity','workspace','canvas','script','bible','subject','media','mediatool','operation','catalog','billing','agent_business','infra','audit')
      AND c.relkind IN ('r','p','v') AND NOT c.relispartition
  LOOP
    FOREACH runtime_role IN ARRAY CASE WHEN owned_table.domain_owner IS NULL
      THEN ARRAY['glowloom_identity','glowloom_creation','glowloom_media','glowloom_execution']
      ELSE ARRAY['glowloom_' || owned_table.domain_owner] END
    LOOP
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I',owned_table.nspname,runtime_role);
      FOREACH table_privilege IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE'] LOOP
        IF has_table_privilege('glowloom_app',owned_table.oid,table_privilege) THEN
          EXECUTE format('GRANT %s ON %s TO %I',table_privilege,owned_table.oid::regclass,runtime_role);
        END IF;
      END LOOP;
      FOR column_grant IN
        SELECT a.attname,acl.privilege_type
        FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) acl
        WHERE a.attrelid=owned_table.oid AND a.attnum>0 AND NOT a.attisdropped
          AND acl.grantee='glowloom_app'::regrole
          AND acl.privilege_type IN ('SELECT','INSERT','UPDATE')
      LOOP
        EXECUTE format('GRANT %s(%I) ON %s TO %I',column_grant.privilege_type,column_grant.attname,owned_table.oid::regclass,runtime_role);
      END LOOP;
    END LOOP;
  END LOOP;
END $$;

-- Functions are not a cross-owner back door. Keep legacy's existing EXECUTE
-- rights, remove PUBLIC access, and expose only same-domain SECURITY INVOKER
-- functions to the new roles.
DO $$
DECLARE
  owned_function record;
  legacy_execute boolean;
BEGIN
  FOR owned_function IN
    SELECT p.oid,p.prosecdef,n.nspname,
      CASE WHEN n.nspname='identity' THEN 'glowloom_identity'
           WHEN n.nspname IN ('workspace','canvas','script','bible','subject','agent_business') THEN 'glowloom_creation'
           WHEN n.nspname IN ('media','mediatool') THEN 'glowloom_media'
           WHEN n.nspname IN ('operation','catalog','billing') THEN 'glowloom_execution'
           ELSE NULL END AS runtime_role
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname IN ('identity','workspace','canvas','script','bible','subject','agent_business','media','mediatool','operation','catalog','billing','audit')
  LOOP
    legacy_execute := has_function_privilege('glowloom_app',owned_function.oid,'EXECUTE');
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',owned_function.oid::regprocedure);
    IF legacy_execute THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO glowloom_app',owned_function.oid::regprocedure);
      IF owned_function.runtime_role IS NOT NULL AND NOT owned_function.prosecdef THEN
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',owned_function.oid::regprocedure,owned_function.runtime_role);
      END IF;
    END IF;
  END LOOP;
END $$;

-- Identity's journal is not shared owner infrastructure: actual role ACLs, not
-- multi-owner RLS, isolate it. Keep all binding fields immutable and retain every
-- original command. Legacy receives the same minimum for offline compatibility.
-- Grant after the legacy ACL-copy loop; other business owners receive nothing.
GRANT SELECT,INSERT ON TABLE identity.session_revocation TO glowloom_app,glowloom_identity;
GRANT UPDATE(completed_at) ON TABLE identity.session_revocation TO glowloom_app,glowloom_identity;
GRANT SELECT,INSERT ON TABLE identity.session_revocation_request TO glowloom_app,glowloom_identity;
GRANT UPDATE(completed_at) ON TABLE identity.session_revocation_request TO glowloom_app,glowloom_identity;
GRANT SELECT,INSERT ON TABLE identity.session_revocation_request_target TO glowloom_app,glowloom_identity;
GRANT SELECT,INSERT ON TABLE identity.session_revocation_request_proof TO glowloom_app,glowloom_identity;

GRANT INSERT(scope_id) ON billing.wallet_account TO glowloom_execution;
GRANT INSERT(project_id,scope_id) ON billing.project_wallet TO glowloom_execution;

-- Execution acceptance is an immutable local input identity. It does not create
-- an operation, quote, reserve funds or replace the existing confirmation path.
CREATE TABLE operation.frozen_input_acceptance (
    handoff_id uuid PRIMARY KEY,
    command_id uuid NOT NULL UNIQUE,
    command_sha256 text NOT NULL CHECK (command_sha256 ~ '^[0-9a-f]{64}$'),
    snapshot_sha256 text NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
    snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='object' AND octet_length(snapshot::text)<=2097152),
    operation_id uuid NOT NULL UNIQUE,
    submission_id uuid NOT NULL UNIQUE,
    receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt)='object'),
    created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
REVOKE ALL ON operation.frozen_input_acceptance FROM PUBLIC,glowloom_app,glowloom_identity,glowloom_creation,glowloom_media;
GRANT SELECT,INSERT ON operation.frozen_input_acceptance TO glowloom_execution;

-- Accepted registration remains private until both resource owners acknowledge
-- the exact original command. No user, credential or public preparing state is
-- exposed by these internal responsibility records.
CREATE TABLE identity.registration_preparation (
    operation_id uuid PRIMARY KEY,
    account_id uuid NOT NULL UNIQUE,
    organization_id uuid NOT NULL UNIQUE,
    scope_id uuid NOT NULL UNIQUE,
    email_key text NOT NULL UNIQUE CHECK (email_key=lower(btrim(email_key)) AND octet_length(email_key) BETWEEN 3 AND 254),
    input_digest bytea NOT NULL CHECK (octet_length(input_digest)=32),
    user_snapshot jsonb NOT NULL CHECK (jsonb_typeof(user_snapshot)='object' AND octet_length(user_snapshot::text)<=16384),
    creation_ready boolean NOT NULL DEFAULT false,
    wallet_ready boolean NOT NULL DEFAULT false,
    accepted_at timestamptz NOT NULL,
    activated_at timestamptz,
    CHECK (activated_at IS NULL OR (creation_ready AND wallet_ready AND activated_at>=accepted_at))
);
REVOKE ALL ON identity.registration_preparation FROM PUBLIC,glowloom_app,glowloom_creation,glowloom_media,glowloom_execution;
GRANT SELECT,INSERT ON identity.registration_preparation TO glowloom_identity;
GRANT UPDATE(creation_ready,wallet_ready,activated_at) ON identity.registration_preparation TO glowloom_identity;

-- A successful password check creates a private session responsibility first.
-- Original responses remain encrypted and immutable.
CREATE TABLE identity.session_activation (
    request_id uuid PRIMARY KEY CHECK (request_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    account_id uuid NOT NULL CHECK (account_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    session_id uuid NOT NULL UNIQUE CHECK (session_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    coordination_id uuid NOT NULL UNIQUE CHECK (coordination_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    input_digest bytea NOT NULL CHECK (octet_length(input_digest)=32),
    response_key_id text NOT NULL CHECK (octet_length(response_key_id) BETWEEN 1 AND 128 AND response_key_id=btrim(response_key_id)),
    response_ciphertext bytea NOT NULL CHECK (octet_length(response_ciphertext) BETWEEN 1 AND 65536),
    accepted_at timestamptz NOT NULL,
    completed_at timestamptz CHECK (completed_at IS NULL OR completed_at>=accepted_at)
);
REVOKE ALL ON identity.session_activation FROM PUBLIC,glowloom_app,glowloom_creation,glowloom_media,glowloom_execution;
GRANT SELECT,INSERT ON identity.session_activation TO glowloom_identity;
GRANT UPDATE(completed_at) ON identity.session_activation TO glowloom_identity;

-- Original account qualification responsibilities are private to Identity.
CREATE TABLE identity.account_qualification_change (
    request_id uuid PRIMARY KEY CHECK (request_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    actor_id uuid NOT NULL CHECK (actor_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    actor_session_id uuid CHECK (actor_session_id IS NULL OR actor_session_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    proof_operation_id uuid CHECK (proof_operation_id IS NULL OR proof_operation_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    target_id uuid NOT NULL CHECK (target_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    action text NOT NULL CHECK (action IN ('password_change','password_reset','email_change','disable','enable','delete','self_delete','revoke_admin','revoke_sessions','grant_admin')),
    input_digest bytea NOT NULL CHECK (octet_length(input_digest)=32),
    proof_digest bytea NOT NULL CHECK (octet_length(proof_digest)=32),
    candidate jsonb NOT NULL CHECK (jsonb_typeof(candidate)='object' AND octet_length(candidate::text)<=65536),
    close_coordination_id uuid NOT NULL UNIQUE CHECK (close_coordination_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    close_expected_epoch bigint NOT NULL CHECK (close_expected_epoch>0),
    mutation_applied_at timestamptz CHECK (mutation_applied_at IS NULL OR mutation_applied_at>=accepted_at),
    creation_receipt jsonb CHECK (creation_receipt IS NULL OR (jsonb_typeof(creation_receipt)='object' AND octet_length(creation_receipt::text)<=1048576)),
    reopen_coordination_id uuid UNIQUE CHECK (reopen_coordination_id IS NULL OR (reopen_coordination_id<>'00000000-0000-0000-0000-000000000000'::uuid AND reopen_coordination_id<>close_coordination_id)),
    reopen_expected_epoch bigint CHECK (reopen_expected_epoch IS NULL OR reopen_expected_epoch=close_expected_epoch+1),
    reopen_purpose text CHECK (reopen_purpose IS NULL OR reopen_purpose IN ('credential_replacement','restore_rejection','qualification_restore')),
    replacement_session_id uuid UNIQUE CHECK (replacement_session_id IS NULL OR replacement_session_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    replacement_coordination_id uuid UNIQUE CHECK (replacement_coordination_id IS NULL OR replacement_coordination_id<>'00000000-0000-0000-0000-000000000000'::uuid),
    response_key_id text CHECK (response_key_id IS NULL OR (octet_length(response_key_id) BETWEEN 1 AND 128 AND response_key_id=btrim(response_key_id))),
    response_ciphertext bytea CHECK (response_ciphertext IS NULL OR octet_length(response_ciphertext) BETWEEN 1 AND 65536),
    outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending','accepted','rejected_duties')),
    accepted_at timestamptz NOT NULL,
    completed_at timestamptz,
    CHECK ((action='password_reset' AND actor_session_id IS NULL AND proof_operation_id IS NOT NULL AND actor_id=target_id) OR
           (action='self_delete' AND actor_session_id IS NOT NULL AND proof_operation_id IS NOT NULL AND actor_id=target_id) OR
           (action NOT IN ('password_reset','self_delete') AND actor_session_id IS NOT NULL AND proof_operation_id IS NULL)),
    CHECK (outcome<>'accepted' OR action NOT IN ('password_reset','self_delete') OR mutation_applied_at IS NOT NULL),
    CHECK ((reopen_coordination_id IS NULL)=(reopen_expected_epoch IS NULL) AND (reopen_coordination_id IS NULL)=(reopen_purpose IS NULL)),
    CHECK ((replacement_session_id IS NULL)=(replacement_coordination_id IS NULL)),
    CHECK ((response_key_id IS NULL)=(response_ciphertext IS NULL) AND (response_key_id IS NULL)=(replacement_session_id IS NULL)),
    CHECK ((outcome='pending' AND completed_at IS NULL) OR (outcome<>'pending' AND completed_at IS NOT NULL AND completed_at>=accepted_at)),
    CHECK (outcome<>'rejected_duties' OR (reopen_purpose IS NOT NULL AND reopen_purpose='restore_rejection' AND response_ciphertext IS NULL)),
    CHECK (reopen_purpose IS DISTINCT FROM 'restore_rejection' OR outcome<>'accepted'),
    CHECK (reopen_purpose IS DISTINCT FROM 'credential_replacement' OR action IN ('password_change','password_reset','email_change')),
    CHECK (outcome<>'accepted' OR action NOT IN ('disable','enable','delete','self_delete') OR creation_receipt IS NOT NULL)
);
CREATE INDEX account_qualification_pending_target ON identity.account_qualification_change(target_id) WHERE outcome='pending';
CREATE FUNCTION identity.guard_account_qualification_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF (OLD.completed_at IS NOT NULL AND NEW IS DISTINCT FROM OLD)
       OR (OLD.mutation_applied_at IS NOT NULL AND NEW.mutation_applied_at IS DISTINCT FROM OLD.mutation_applied_at)
       OR (OLD.creation_receipt IS NOT NULL AND NEW.creation_receipt IS DISTINCT FROM OLD.creation_receipt)
       OR (OLD.reopen_coordination_id IS NOT NULL AND
           (NEW.reopen_coordination_id IS DISTINCT FROM OLD.reopen_coordination_id OR NEW.reopen_expected_epoch IS DISTINCT FROM OLD.reopen_expected_epoch OR NEW.reopen_purpose IS DISTINCT FROM OLD.reopen_purpose))
       OR (OLD.response_ciphertext IS NOT NULL AND
           (NEW.response_ciphertext IS DISTINCT FROM OLD.response_ciphertext OR NEW.response_key_id IS DISTINCT FROM OLD.response_key_id OR NEW.replacement_session_id IS DISTINCT FROM OLD.replacement_session_id OR NEW.replacement_coordination_id IS DISTINCT FROM OLD.replacement_coordination_id)) THEN
        RAISE EXCEPTION 'account qualification responsibility is immutable' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER account_qualification_lifecycle BEFORE UPDATE ON identity.account_qualification_change
FOR EACH ROW EXECUTE FUNCTION identity.guard_account_qualification_change();
REVOKE ALL ON FUNCTION identity.guard_account_qualification_change() FROM PUBLIC;
REVOKE ALL ON identity.account_qualification_change FROM PUBLIC,glowloom_app,glowloom_creation,glowloom_media,glowloom_execution;
GRANT SELECT,INSERT ON identity.account_qualification_change TO glowloom_identity;
GRANT UPDATE(mutation_applied_at,creation_receipt,reopen_coordination_id,reopen_expected_epoch,reopen_purpose,replacement_session_id,replacement_coordination_id,response_key_id,response_ciphertext,outcome,completed_at) ON identity.account_qualification_change TO glowloom_identity;

-- The session directory needs the exclusion set, not the private activation
-- receipts, account changes or encrypted responses owned by identity.
CREATE VIEW identity.pending_session WITH (security_barrier=true) AS
    SELECT session_id FROM identity.session_activation WHERE completed_at IS NULL
    UNION ALL
    SELECT replacement_session_id FROM identity.account_qualification_change
    WHERE outcome='pending' AND replacement_session_id IS NOT NULL;
REVOKE ALL ON identity.pending_session FROM PUBLIC;
GRANT SELECT ON identity.pending_session TO glowloom_app,glowloom_identity;
