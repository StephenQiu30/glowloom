-- Canvas asset collections and preferences.
ALTER TABLE canvas.document
 ADD COLUMN asset_collection text NOT NULL DEFAULT 'current';
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='canvas.document'::regclass AND conname='document_asset_collection_check') THEN
  ALTER TABLE canvas.document ADD CONSTRAINT document_asset_collection_check CHECK(asset_collection IN ('current','legacy'));
 END IF;
END $$;
CREATE TABLE canvas.asset_preference (
 actor_id uuid NOT NULL REFERENCES identity."user"(id),
 scope_id uuid NOT NULL REFERENCES workspace.creation_scope(id),
 document_id uuid NOT NULL REFERENCES canvas.document(id),
 favorite boolean NOT NULL DEFAULT false,
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_id,scope_id,document_id)
);
GRANT SELECT,INSERT,UPDATE ON canvas.asset_preference TO glowloom_app;
CREATE INDEX ix_canvas_asset_favorites ON canvas.asset_preference(actor_id,scope_id,document_id) WHERE favorite;


-- Personal views never alter operation execution or shared media ownership.
CREATE TABLE operation.personal_history_record (
 actor_id uuid NOT NULL,
 org_id uuid NOT NULL,
 scope_id uuid NOT NULL,
 operation_id uuid NOT NULL REFERENCES operation.operation(id),
 revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),
 deleted_at timestamptz,
 PRIMARY KEY(actor_id,org_id,scope_id,operation_id)
);
CREATE TABLE operation.personal_history_output (
 actor_id uuid NOT NULL,
 org_id uuid NOT NULL,
 scope_id uuid NOT NULL,
 operation_id uuid NOT NULL REFERENCES operation.operation(id),
 output_id uuid NOT NULL REFERENCES operation.operation_output(id),
 revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),
 favorite boolean NOT NULL DEFAULT false,
 deleted_at timestamptz,
 PRIMARY KEY(actor_id,org_id,scope_id,operation_id,output_id)
);
CREATE INDEX personal_history_output_favorite_idx
 ON operation.personal_history_output(actor_id,org_id,scope_id,operation_id) WHERE favorite AND deleted_at IS NULL;
CREATE TABLE operation.personal_history_command_receipt (
 actor_id uuid NOT NULL,
 org_id uuid NOT NULL,
 scope_id uuid NOT NULL,
 request_id uuid NOT NULL,
 request_hash text NOT NULL,
 response jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_id,org_id,scope_id,request_id)
);
GRANT SELECT,INSERT,UPDATE ON operation.personal_history_record,operation.personal_history_output TO glowloom_app;
GRANT SELECT,INSERT ON operation.personal_history_command_receipt TO glowloom_app;


-- Explicitly selected public works; project and sibling results stay private.
CREATE TABLE operation.published_work (
 id uuid PRIMARY KEY,
 actor_id uuid NOT NULL,
 org_id uuid NOT NULL,
 scope_id uuid NOT NULL,
 project_id uuid NOT NULL REFERENCES workspace.project(id),
 operation_id uuid NOT NULL REFERENCES operation.operation(id),
 output_id uuid NOT NULL REFERENCES operation.operation_output(id),
 media_asset_id uuid NOT NULL REFERENCES media.media_asset(id),
 title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
 description text NOT NULL DEFAULT '' CHECK (char_length(description)<=2000),
 prompt text,
 created_at timestamptz NOT NULL DEFAULT now(),
 withdrawn_at timestamptz,
 UNIQUE(actor_id,output_id)
);
CREATE TABLE operation.history_publication_receipt (
 actor_id uuid NOT NULL,
 org_id uuid NOT NULL,
 scope_id uuid NOT NULL,
 request_key uuid NOT NULL,
 request_hash text NOT NULL,
 response jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_id,org_id,scope_id,request_key)
);
GRANT SELECT,INSERT ON operation.published_work,operation.history_publication_receipt TO glowloom_app;

-- SRC-AI-28: separately authenticated Doubao speech service.

-- Subject-owned Doubao speech sample jobs; no synthetic project identities.
CREATE TABLE subject.voice_job (
 id uuid PRIMARY KEY,
 actor_id uuid NOT NULL REFERENCES identity."user"(id),
 owner_scope_id uuid NOT NULL,
 physical_scope_id uuid NOT NULL,
 personal_scope_id uuid NOT NULL,
 personal_org_id uuid NOT NULL,
 draft_intent_id uuid NOT NULL,
 idem_key uuid NOT NULL,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 20 AND name=btrim(name)),
 text text NOT NULL CHECK(char_length(text) BETWEEN 1 AND 500),
 release_id uuid NOT NULL REFERENCES catalog.model_release(id),
 provider_id uuid NOT NULL REFERENCES catalog.provider(id),
 config_version_id uuid NOT NULL REFERENCES catalog.provider_config_version(id),
 credential_id uuid NOT NULL REFERENCES catalog.provider_credential(id),
 model_version_id uuid NOT NULL REFERENCES catalog.model_profile_version(id),
 price_version_id uuid NOT NULL REFERENCES catalog.price_rule_version(id),
 resource_id text NOT NULL CHECK(resource_id='seed-tts-2.0'),
 voice_key text NOT NULL CHECK(char_length(voice_key) BETWEEN 1 AND 512),
 speech_rate integer NOT NULL DEFAULT 0 CHECK(speech_rate BETWEEN -50 AND 100),
 upstream_cost jsonb NOT NULL CHECK(jsonb_typeof(upstream_cost)='object'),
 moderation text NOT NULL CHECK(moderation='provider'),
 event_id uuid NOT NULL UNIQUE,
 asset_id uuid NOT NULL UNIQUE,
 output_asset_id uuid REFERENCES media.media_asset(id),
 storage_intent_id uuid,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','dispatching','ingesting','succeeded','failed','unknown')),
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
 dispatch_started_at timestamptz,
 execution_id uuid,
 provider_log_id text NOT NULL DEFAULT '' CHECK(char_length(provider_log_id)<=256),
 error_code text NOT NULL DEFAULT '' CHECK(char_length(error_code)<=100),
 audio_location_id uuid,
 manifest_location_id uuid,
 audio_sha256 text CHECK(audio_sha256 IS NULL OR audio_sha256 ~ '^[a-f0-9]{64}$'),
 audio_byte_size bigint CHECK(audio_byte_size IS NULL OR audio_byte_size BETWEEN 1 AND 104857600),
 usage jsonb CHECK(usage IS NULL OR jsonb_typeof(usage)='object'),
 result jsonb CHECK(result IS NULL OR jsonb_typeof(result)='object'),
 created_at timestamptz NOT NULL,
 updated_at timestamptz NOT NULL,
 completed_at timestamptz,
 UNIQUE(actor_id,idem_key),
 FOREIGN KEY(owner_scope_id,physical_scope_id) REFERENCES workspace.creation_scope(id,physical_scope_id),
 FOREIGN KEY(personal_scope_id,personal_org_id) REFERENCES workspace.creation_scope(id,physical_scope_id),
 CHECK((dispatch_started_at IS NULL)=(execution_id IS NULL)),
 CHECK(status NOT IN ('dispatching','ingesting','succeeded','unknown') OR dispatch_started_at IS NOT NULL),
 CHECK((status='succeeded')=(result IS NOT NULL)),
 CHECK((output_asset_id IS NULL) OR output_asset_id=asset_id),
 CHECK(status<>'succeeded' OR (output_asset_id IS NOT NULL AND audio_sha256 IS NOT NULL AND audio_byte_size IS NOT NULL AND completed_at IS NOT NULL))
);
CREATE INDEX voice_job_owner_idx ON subject.voice_job(owner_scope_id,actor_id,created_at,id);
CREATE INDEX voice_job_provider_dispatch_idx ON subject.voice_job(provider_id,dispatch_started_at) WHERE dispatch_started_at IS NOT NULL;
REVOKE UPDATE,DELETE ON subject.voice_job FROM glowloom_app;
GRANT SELECT,INSERT ON subject.voice_job TO glowloom_app;
GRANT UPDATE(status,revision,dispatch_started_at,execution_id,provider_log_id,error_code,audio_location_id,manifest_location_id,audio_sha256,audio_byte_size,usage,result,output_asset_id,updated_at,completed_at) ON subject.voice_job TO glowloom_app;
-- No DELETE or mutation of original actor/scope/intent/key/catalog/voice/cost.


-- Asset-entry creation receipt.
CREATE TABLE canvas.asset_creation_receipt (
 actor_id uuid NOT NULL REFERENCES identity."user"(id),
 scope_id uuid NOT NULL REFERENCES workspace.creation_scope(id),
 idem_key uuid NOT NULL,
 request_hash text NOT NULL CHECK(length(request_hash)=64),
 project_id uuid NOT NULL REFERENCES workspace.project(id),
 document_id uuid NOT NULL REFERENCES canvas.document(id),
 response_body jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_id,idem_key)
);
GRANT SELECT,INSERT ON canvas.asset_creation_receipt TO glowloom_app;

-- Physical identities for script sources, versions and copied objects.
ALTER TABLE script.script_source ADD COLUMN original_location_id uuid NOT NULL;
ALTER TABLE script.script_source ADD CONSTRAINT script_source_original_location_id_fkey FOREIGN KEY(original_location_id,original_key) REFERENCES media.object_location(id,object_key);
CREATE TRIGGER keep_original_location_id BEFORE UPDATE ON script.script_source FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('original_location_id');

ALTER TABLE script.script_source ADD COLUMN rich_location_id uuid NOT NULL;
ALTER TABLE script.script_source ADD CONSTRAINT script_source_rich_location_id_fkey FOREIGN KEY(rich_location_id,rich_key) REFERENCES media.object_location(id,object_key);
CREATE TRIGGER keep_rich_location_id BEFORE UPDATE ON script.script_source FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('rich_location_id');

ALTER TABLE script.script_version ADD COLUMN text_location_id uuid NOT NULL;
ALTER TABLE script.script_version ADD CONSTRAINT script_version_text_location_id_fkey FOREIGN KEY(text_location_id,text_key) REFERENCES media.object_location(id,object_key);
CREATE TRIGGER keep_text_location_id BEFORE UPDATE ON script.script_version FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('text_location_id');

ALTER TABLE script.script_version ADD COLUMN rich_location_id uuid NOT NULL;
ALTER TABLE script.script_version ADD CONSTRAINT script_version_rich_location_id_fkey FOREIGN KEY(rich_location_id,rich_key) REFERENCES media.object_location(id,object_key);
CREATE TRIGGER keep_rich_location_id BEFORE UPDATE ON script.script_version FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('rich_location_id');

ALTER TABLE script.copy_object_intent ADD COLUMN source_location_id uuid NOT NULL;
ALTER TABLE script.copy_object_intent ADD CONSTRAINT copy_object_intent_source_location_id_fkey FOREIGN KEY(source_location_id,source_key) REFERENCES media.object_location(id,object_key);
CREATE TRIGGER keep_source_location_id BEFORE UPDATE ON script.copy_object_intent FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('source_location_id');

ALTER TABLE script.copy_object_intent ADD COLUMN target_location_id uuid NOT NULL;
ALTER TABLE script.copy_object_intent ADD CONSTRAINT copy_object_intent_target_location_id_fkey FOREIGN KEY(target_location_id,target_key) REFERENCES media.object_location(id,object_key);
CREATE TRIGGER keep_target_location_id BEFORE UPDATE ON script.copy_object_intent FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('target_location_id');

ALTER TABLE script.copy_object_state ADD COLUMN target_location_id uuid NOT NULL;
ALTER TABLE script.copy_object_state ADD CONSTRAINT copy_object_state_target_location_id_fkey FOREIGN KEY(target_location_id,target_key) REFERENCES media.object_location(id,object_key);
CREATE TRIGGER keep_target_location_id BEFORE UPDATE ON script.copy_object_state FOR EACH ROW EXECUTE FUNCTION media.keep_object_binding('target_location_id');

-- Storage schema version checked at runtime.
CREATE TABLE media.storage_schema_version (
 version integer PRIMARY KEY,
 applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO media.storage_schema_version(version) VALUES (2) ON CONFLICT (version) DO NOTHING;
GRANT SELECT ON TABLE media.storage_schema_version TO glowloom_app;

CREATE TABLE media.storage_idempotency_lock (
 namespace text NOT NULL CHECK (namespace IN ('purge','package','transfer','upload','personal_upload','library')),
 actor_id uuid NOT NULL,
 request_key uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (namespace, actor_id, request_key)
);
GRANT SELECT, INSERT, UPDATE ON TABLE media.storage_idempotency_lock TO glowloom_app;

-- Measured empty deployment proof (no invented legacy profile).
-- Empty deployment proof contains a measured closed inventory, not a provider claim.
-- Execute explicitly in one transaction. It does not prove a live cloud bucket.
CREATE TABLE media.storage_empty_deployment_evidence (
 config_sha256 text PRIMARY KEY CHECK(config_sha256 ~ '^[a-f0-9]{64}$'),
 evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[a-f0-9]{64}$'),
 inventory jsonb NOT NULL CHECK(jsonb_typeof(inventory)='object'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER keep_storage_evidence BEFORE UPDATE OR DELETE ON media.storage_empty_deployment_evidence FOR EACH ROW EXECUTE FUNCTION media.keep_storage_evidence();
GRANT SELECT ON media.storage_empty_deployment_evidence TO glowloom_app;

-- Script copy admission freezes its own output work in the caller transaction.
ALTER TABLE script.copy_snapshot ADD COLUMN storage_intent_id uuid REFERENCES media.storage_work_intent(id);

-- Private canvas assistant history; generation drafts and tasks keep their owners.
CREATE TABLE canvas.assistant_session (
 id uuid PRIMARY KEY,
 canvas_id uuid NOT NULL REFERENCES canvas.document(id),
 project_id uuid NOT NULL REFERENCES workspace.project(id),
 actor_id uuid NOT NULL REFERENCES identity."user"(id),
 title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 128),
 revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
 turns jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(turns)='array' AND jsonb_array_length(turns)<=64 AND octet_length(turns::text)<=65536),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX assistant_session_owner ON canvas.assistant_session(canvas_id,actor_id,updated_at DESC,id);
GRANT SELECT,INSERT,UPDATE ON canvas.assistant_session TO glowloom_app;

-- Portable timeline artifacts, including native draft ZIPs.
CREATE TABLE mediatool.export_artifact (
 id uuid PRIMARY KEY,
 job_id uuid NOT NULL REFERENCES mediatool.export_job(id),
 project_id uuid NOT NULL,
 attempt integer NOT NULL CHECK(attempt BETWEEN 1 AND 100),
 format text NOT NULL CHECK(format IN ('media_bundle','fcpxml','xmeml','jianying')),
 format_version text NOT NULL,
 file_name text NOT NULL CHECK(file_name ~ '^timeline-[a-f0-9-]{36}\.zip$'),
 mime_type text NOT NULL CHECK(mime_type='application/zip'),
 byte_size bigint NOT NULL CHECK(byte_size BETWEEN 1 AND 524288000),
 sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 object_key text NOT NULL,
 object_location_id uuid NOT NULL REFERENCES media.object_location(id),
 created_at timestamptz NOT NULL,
 UNIQUE(id,job_id,project_id,attempt),
 UNIQUE(job_id,attempt),
 CHECK((format='media_bundle' AND format_version='1') OR (format='fcpxml' AND format_version='1.10') OR (format='xmeml' AND format_version='5') OR (format='jianying' AND format_version='134.0.0')),
 CHECK(object_key ~ '^projects/[a-f0-9-]{36}/exports/[0-9]{4}/[0-9]{2}/[a-f0-9-]{36}\.zip$')
);
ALTER TABLE mediatool.export_job ADD CONSTRAINT export_job_artifact_identity_fkey FOREIGN KEY(artifact_id,id,project_id,attempt) REFERENCES mediatool.export_artifact(id,job_id,project_id,attempt);
GRANT SELECT,INSERT ON mediatool.export_artifact TO glowloom_app;
GRANT UPDATE(artifact_id) ON mediatool.export_job TO glowloom_app;

-- Volcengine creation presets.

-- Private director recovery does not alter the authoritative Yjs document.
CREATE SEQUENCE canvas.director_recovery_revision AS integer NO CYCLE;
GRANT USAGE ON SEQUENCE canvas.director_recovery_revision TO glowloom_app;
CREATE TABLE canvas.director_recovery (
 actor_id uuid NOT NULL,
 document_id uuid NOT NULL REFERENCES canvas.document(id) ON DELETE CASCADE,
 node_id uuid NOT NULL,
 revision bigint NOT NULL CHECK(revision BETWEEN 1 AND 2147483647),
 epoch uuid NOT NULL,
 base_fingerprint text NOT NULL CHECK(base_fingerprint ~ '^[0-9a-f]{64}$'),
 director jsonb NOT NULL CHECK(octet_length(director::text)<=600000),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(actor_id,document_id,node_id)
);
GRANT SELECT,INSERT,UPDATE,DELETE ON canvas.director_recovery TO glowloom_app;

-- A new immutable preset version; existing connection snapshots stay unchanged.

-- Private reference voices; supplier training is a separate, explicit operation.
CREATE TABLE media.voice_profile (
 id uuid PRIMARY KEY,
 project_id uuid NOT NULL REFERENCES workspace.project(id) ON DELETE CASCADE,
 actor_id uuid NOT NULL REFERENCES identity."user"(id) ON DELETE CASCADE,
 request_id uuid NOT NULL,
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
 request_name text NOT NULL CHECK(length(request_name) BETWEEN 1 AND 60),
 asset_id uuid NOT NULL REFERENCES media.media_asset(id) ON DELETE CASCADE,
 asset_revision bigint NOT NULL CHECK(asset_revision>0),
 consent_at timestamptz NOT NULL,
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
 favorite boolean NOT NULL DEFAULT false,
 is_delete boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(project_id,actor_id,request_id)
);
CREATE INDEX voice_profile_owner ON media.voice_profile(project_id,actor_id,id) WHERE NOT is_delete;
GRANT SELECT,INSERT,UPDATE ON media.voice_profile TO glowloom_app;

CREATE TABLE media.voice_favorite (
 project_id uuid NOT NULL REFERENCES workspace.project(id) ON DELETE CASCADE,
 actor_id uuid NOT NULL REFERENCES identity."user"(id) ON DELETE CASCADE,
 speaker text NOT NULL CHECK(length(speaker) BETWEEN 1 AND 128),
 favorite boolean NOT NULL,
 PRIMARY KEY(project_id,actor_id,speaker)
);
GRANT SELECT,INSERT,UPDATE ON media.voice_favorite TO glowloom_app;

ALTER TABLE media.voice_profile ADD COLUMN gender text NOT NULL DEFAULT '未标注' CHECK(gender IN ('未标注','男声','女声'));
ALTER TABLE media.voice_profile ADD COLUMN age text NOT NULL DEFAULT '未标注' CHECK(age IN ('未标注','儿童','青年','中年','老年'));
ALTER TABLE media.voice_profile ADD COLUMN language text NOT NULL DEFAULT '未标注' CHECK(language IN ('未标注','中文','英文','日文','其他'));
ALTER TABLE media.voice_profile ADD COLUMN style text NOT NULL DEFAULT '未标注' CHECK(style IN ('未标注','自然','温柔','活泼','沉稳','旁白'));

-- Native-app capability: private signed envelope, fixed expiry and no re-signing.
CREATE TABLE mediatool.export_launch (
 token_hash text PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 job_id uuid NOT NULL REFERENCES mediatool.export_job(id) ON DELETE CASCADE,
 artifact_id uuid NOT NULL REFERENCES mediatool.export_artifact(id) ON DELETE CASCADE,
 project_id uuid NOT NULL, revision bigint NOT NULL CHECK(revision>0),
 actor jsonb NOT NULL, envelope jsonb NOT NULL CHECK(octet_length(envelope::text)<=16384),
 expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(expires_at>created_at AND expires_at<=created_at+interval '10 minutes')
);
CREATE INDEX export_launch_expiry_idx ON mediatool.export_launch(expires_at);
GRANT SELECT,INSERT,DELETE ON mediatool.export_launch TO glowloom_app;
