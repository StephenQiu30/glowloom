-- Rebuilt AI business boundary. These facts do not depend on operation/billing.
CREATE SCHEMA ai;
REVOKE ALL ON SCHEMA ai FROM PUBLIC;
CREATE TABLE ai.account (
 scope_id uuid PRIMARY KEY REFERENCES workspace.creation_scope(id),
 available bigint NOT NULL DEFAULT 0 CHECK(available>=0),
 held bigint NOT NULL DEFAULT 0 CHECK(held>=0),
 version bigint NOT NULL DEFAULT 1 CHECK(version>0)
);
-- The spendable account and its notification commit or roll back together.
CREATE FUNCTION ai.publish_wallet_change() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE eid uuid := gen_random_uuid();
BEGIN
 INSERT INTO infra.outbox(id,topic,partition_key,payload)
 VALUES(eid,'glowloom.ai.wallet_changed',NEW.scope_id::text,
 jsonb_build_object('event_type','glowloom.ai.wallet_changed','event_id',eid,
 'scope_id',NEW.scope_id,'version',NEW.version,'occurred_at',transaction_timestamp()));
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION ai.publish_wallet_change() FROM PUBLIC;
CREATE TRIGGER ai_wallet_changed AFTER UPDATE OF version ON ai.account
 FOR EACH ROW WHEN (NEW.version > OLD.version)
 EXECUTE FUNCTION ai.publish_wallet_change();
CREATE TABLE ai.model (
 id uuid PRIMARY KEY,name text NOT NULL CHECK(length(name) BETWEEN 1 AND 160),
 document jsonb NOT NULL CHECK(jsonb_typeof(document)='object'),
 enabled boolean NOT NULL DEFAULT false,draft boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),CHECK(NOT (enabled AND draft))
);
CREATE UNIQUE INDEX ai_model_published_name ON ai.model(name,(document->>'protocol')) WHERE enabled;
CREATE TABLE ai.model_sale (
 model_id uuid NOT NULL REFERENCES ai.model(id),version bigint NOT NULL CHECK(version>0),
 price jsonb NOT NULL CHECK(jsonb_typeof(price)='object'),actor_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(model_id,version)
);
CREATE VIEW ai.model_current AS
SELECT m.id,m.name,m.enabled,m.draft,
       CASE WHEN sale.version IS NULL THEN m.document
            ELSE m.document || jsonb_build_object('price',sale.price,'sale_version',sale.version)
       END AS document
FROM ai.model m
LEFT JOIN LATERAL (SELECT version,price FROM ai.model_sale WHERE model_id=m.id ORDER BY version DESC LIMIT 1) sale ON true;
GRANT SELECT,INSERT ON ai.model_sale TO glowloom_app,glowloom_execution;
GRANT SELECT ON ai.model_current TO glowloom_app,glowloom_execution;

CREATE TABLE ai.quota (
 name text PRIMARY KEY CHECK(length(name) BETWEEN 1 AND 160),
 concurrency integer NOT NULL CHECK(concurrency BETWEEN 1 AND 1000),
 requests_per_minute integer NOT NULL CHECK(requests_per_minute>0),
 cooldown_until timestamptz
);
CREATE TABLE ai.credential (
 id uuid PRIMARY KEY,supplier_id uuid NOT NULL,key_id text NOT NULL,
 ciphertext bytea NOT NULL CHECK(octet_length(ciphertext) BETWEEN 1 AND 16384),
 state text NOT NULL DEFAULT 'disabled' CHECK(state IN ('active','draining','disabled','revoked'))
);
CREATE TABLE ai.route (
 id uuid PRIMARY KEY,model_id uuid NOT NULL REFERENCES ai.model(id),
 credential_id uuid NOT NULL REFERENCES ai.credential(id),
 quota_group text NOT NULL REFERENCES ai.quota(name),priority integer NOT NULL CHECK(priority>=0),
 document jsonb NOT NULL CHECK(jsonb_typeof(document)='object'),enabled boolean NOT NULL DEFAULT false,
 deleted_at timestamptz,deleted_by uuid,
 CHECK ((deleted_at IS NULL)=(deleted_by IS NULL)),CHECK (deleted_at IS NULL OR NOT enabled)
);
-- Managed accounts share one sealed credential and one quota across their bindings.
CREATE TABLE ai.supplier_account (
 id uuid PRIMARY KEY, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 provider text NOT NULL, base_url text NOT NULL,
 credential_id uuid UNIQUE NOT NULL REFERENCES ai.credential(id),
 quota_group text NOT NULL REFERENCES ai.quota(name),
 fingerprint text UNIQUE NOT NULL, model_grants jsonb NOT NULL CHECK(jsonb_typeof(model_grants)='array'),
 verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE ai.supplier_binding (
 account_id uuid NOT NULL REFERENCES ai.supplier_account(id),preset_key text NOT NULL,
 route_id uuid UNIQUE REFERENCES ai.route(id),state text NOT NULL
 CHECK(state IN ('active','permission_pending','configuration_required','price_changed')),
 CHECK((state='active')=(route_id IS NOT NULL)),PRIMARY KEY(account_id,preset_key)
);
GRANT SELECT,INSERT,UPDATE ON ai.supplier_account,ai.supplier_binding TO glowloom_app,glowloom_execution;
CREATE INDEX ai_route_model ON ai.route(model_id,priority);
CREATE TABLE ai.route_purchase (
 route_id uuid NOT NULL REFERENCES ai.route(id),version bigint NOT NULL CHECK(version>0),
 price jsonb NOT NULL CHECK(jsonb_typeof(price)='object'),actor_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(route_id,version)
);
CREATE VIEW ai.route_current AS
SELECT r.id,r.model_id,r.credential_id,r.quota_group,r.priority,r.enabled,r.deleted_at,
       CASE WHEN purchase.version IS NULL THEN r.document
            ELSE r.document || jsonb_build_object('purchase',purchase.price,'purchase_version',purchase.version)
       END AS document
FROM ai.route r
LEFT JOIN LATERAL (SELECT version,price FROM ai.route_purchase WHERE route_id=r.id ORDER BY version DESC LIMIT 1) purchase ON true;
GRANT SELECT,INSERT ON ai.route_purchase TO glowloom_app,glowloom_execution;
GRANT SELECT ON ai.route_current TO glowloom_app,glowloom_execution;


-- Project consumers discover only published cloud products with a usable route.
CREATE VIEW ai.available_model AS
SELECT m.id,m.name,m.document,route.id AS route_id,route.credential_id,
       CASE WHEN m.document->>'protocol' IN ('media','ark_embedding') THEN m.document->>'capability'
            ELSE 'text.generate' END AS capability
FROM ai.model_current m
JOIN LATERAL (SELECT r.id,r.credential_id FROM ai.route r JOIN ai.credential k ON k.id=r.credential_id
              WHERE r.model_id=m.id AND r.enabled AND k.state='active'
              ORDER BY r.priority,r.id LIMIT 1) route ON true
WHERE m.enabled AND m.document->>'protocol'<>'local';
GRANT SELECT ON ai.available_model TO glowloom_app,glowloom_execution;

CREATE TABLE ai.request (
 id uuid PRIMARY KEY,scope_id uuid NOT NULL REFERENCES workspace.creation_scope(id),actor_id uuid NOT NULL,
 project_id uuid,run_id uuid,origin text NOT NULL,
 idempotency_key text NOT NULL CHECK(length(idempotency_key) BETWEEN 1 AND 160),
 input_hash text NOT NULL CHECK(length(input_hash)=64),model_id uuid NOT NULL,release_id uuid,
 legacy_model_id uuid GENERATED ALWAYS AS (CASE WHEN release_id IS NULL THEN model_id END) STORED REFERENCES ai.model(id),
 UNIQUE (id,release_id),
 contract jsonb NOT NULL,stream boolean NOT NULL,deadline timestamptz NOT NULL,
 state text NOT NULL CHECK(state IN ('sending','pending','unknown','received','settled','released')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(scope_id,idempotency_key),UNIQUE(project_id,id)
);
CREATE INDEX ai_request_settled_model_history ON ai.request(model_id,created_at DESC) WHERE state='settled';
CREATE TABLE ai.hold (
 request_id uuid PRIMARY KEY REFERENCES ai.request(id),amount bigint NOT NULL CHECK(amount>=0),
 charged bigint NOT NULL DEFAULT 0 CHECK(charged>=0),released bigint NOT NULL DEFAULT 0 CHECK(released>=0),
 -- Historical closed holds can lack an authorization snapshot. All new
 -- reservations bind the payer's maximum before a dispatch can be sent.
 authorized bigint CHECK(authorized BETWEEN amount AND 92233720368547),
 extra_charged bigint NOT NULL DEFAULT 0 CHECK(extra_charged>=0),
 sale_micros bigint CHECK(sale_micros>=0),overage bigint NOT NULL DEFAULT 0 CHECK(overage>=0),
 closed boolean NOT NULL DEFAULT false,
 CHECK(charged<=coalesce(authorized,amount) AND extra_charged=greatest(charged-amount,0)),
 CHECK((NOT closed AND authorized IS NOT NULL AND charged=0 AND released=0 AND sale_micros IS NULL)
    OR (closed AND charged+released=amount+extra_charged)),
 CHECK((sale_micros IS NULL AND overage=0 AND (charged=0 OR authorized IS NULL))
    OR (sale_micros IS NOT NULL AND closed AND ceil(sale_micros::numeric/100000)=charged+overage
        AND (overage=0 OR charged=authorized)))
);
CREATE TABLE ai.attempt (
 id uuid PRIMARY KEY,request_id uuid NOT NULL REFERENCES ai.request(id),number integer NOT NULL CHECK(number BETWEEN 1 AND 2),
 route_id uuid NOT NULL,credential_id uuid NOT NULL,quota_group text NOT NULL,contract jsonb NOT NULL,release_id uuid,
 legacy_route_id uuid GENERATED ALWAYS AS (CASE WHEN release_id IS NULL THEN route_id END) STORED REFERENCES ai.route(id),
 legacy_credential_id uuid GENERATED ALWAYS AS (CASE WHEN release_id IS NULL THEN credential_id END) STORED REFERENCES ai.credential(id),
 legacy_quota_group text GENERATED ALWAYS AS (CASE WHEN release_id IS NULL THEN quota_group END) STORED REFERENCES ai.quota(name),
 FOREIGN KEY (request_id,release_id) REFERENCES ai.request(id,release_id),
 state text NOT NULL CHECK(state IN ('ready','sending','pending','unknown','not_sent','received','reconciled')),
 transport_failed boolean NOT NULL DEFAULT false CHECK(NOT transport_failed OR state='not_sent'),
 claimed_at timestamptz,received_at timestamptz,receipt jsonb,digest text,output_duration_evidence jsonb CHECK (output_duration_evidence IS NULL OR jsonb_typeof(output_duration_evidence)='object'),started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(request_id,number),CHECK((receipt IS NULL)=(digest IS NULL))
);
CREATE INDEX ai_attempt_capacity ON ai.attempt(quota_group,state,started_at);
CREATE TABLE ai.money_event (
 id uuid PRIMARY KEY,scope_id uuid NOT NULL REFERENCES ai.account(scope_id),
 actor_id uuid NOT NULL, source_reference text NOT NULL DEFAULT '',
 request_id uuid REFERENCES ai.request(id),event_key text NOT NULL,kind text NOT NULL CHECK(kind IN ('grant','freeze','settle','release','correction')),
 available_delta bigint NOT NULL,held_delta bigint NOT NULL,spent_delta bigint NOT NULL CHECK((kind='correction')=(spent_delta<0)),
 -- A null flag means the original budget application has not been verified.
 charged_project boolean,charged_run boolean,
 CHECK((charged_project IS NULL AND charged_run IS NULL) OR
       (kind='settle' AND charged_project IS NOT NULL AND charged_run IS NOT NULL)),
 source_hash text NOT NULL CHECK(length(source_hash)=64),created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(scope_id,event_key),CHECK(request_id IS NOT NULL OR kind='grant')
);
CREATE INDEX ai_money_request ON ai.money_event(request_id);
CREATE UNIQUE INDEX ai_money_settlement_once ON ai.money_event(request_id,kind) WHERE kind IN ('settle','correction');
CREATE INDEX ai_money_member ON ai.money_event(scope_id,actor_id,created_at DESC) INCLUDE (spent_delta,held_delta);
CREATE INDEX ai_money_page ON ai.money_event(scope_id,created_at DESC,id DESC);
CREATE FUNCTION ai.immutable_fact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'AI immutable fact cannot be rewritten'; END $$;
CREATE TRIGGER ai_money_immutable BEFORE UPDATE OR DELETE ON ai.money_event FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
-- A correction never rewrites a provider receipt, original hold or settlement.
CREATE TABLE ai.credit_correction (
 request_id uuid PRIMARY KEY REFERENCES ai.request(id),
 settlement_id uuid NOT NULL UNIQUE REFERENCES ai.money_event(id),
 event_id uuid NOT NULL UNIQUE REFERENCES ai.money_event(id),
 operator_id uuid NOT NULL REFERENCES identity."user"(id),
 command_id uuid NOT NULL, reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 5 AND 500),
 UNIQUE(operator_id,command_id), CHECK(settlement_id<>event_id)
);
CREATE TRIGGER ai_credit_correction_immutable BEFORE UPDATE OR DELETE ON ai.credit_correction FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.credit_correction TO glowloom_app;
GRANT SELECT ON ai.credit_correction TO glowloom_execution;
-- Historical usage belongs to the date of the original sale. Audit views always use money_event directly.
CREATE VIEW ai.credit_activity WITH (security_invoker=true) AS
 SELECT e.* FROM ai.money_event e
 WHERE e.kind <> 'correction' AND (e.kind <> 'settle' OR NOT EXISTS (
  SELECT 1 FROM ai.money_event c WHERE c.request_id=e.request_id AND c.kind='correction'
 ));
GRANT SELECT ON ai.credit_activity TO glowloom_app,glowloom_execution;
-- A revision controls future spending only. The latest row survives membership changes.
-- Money and holds exist only in ai.account and ai.money_event.
CREATE TABLE ai.member_credit_change (
 scope_id uuid NOT NULL REFERENCES ai.account(scope_id),actor_id uuid NOT NULL,
 revision bigint NOT NULL CHECK(revision>0),
 ceiling bigint CHECK(ceiling BETWEEN 0 AND 92233720368547),paused boolean NOT NULL,
 operator_id uuid NOT NULL CHECK(operator_id<>actor_id),command_id uuid NOT NULL,
 command_hash text NOT NULL CHECK(length(command_hash)=64),
 action text NOT NULL CHECK(action IN ('set','add','clear','pause','resume')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 5 AND 500),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(scope_id,actor_id,revision),UNIQUE(scope_id,operator_id,command_id)
);
CREATE TRIGGER ai_member_credit_immutable BEFORE UPDATE OR DELETE ON ai.member_credit_change FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.member_credit_change TO glowloom_app;
GRANT SELECT ON ai.member_credit_change TO glowloom_execution;
CREATE TABLE ai.credit_grant_order (
 id uuid PRIMARY KEY,source_key text NOT NULL UNIQUE CHECK(length(source_key) BETWEEN 1 AND 120),
 scope_id uuid NOT NULL REFERENCES workspace.creation_scope(id),proposer_id uuid NOT NULL,
 credits bigint NOT NULL CHECK(credits BETWEEN 1 AND 1000000000),reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 recipient_kind text NOT NULL CHECK(recipient_kind IN ('personal','team')),recipient_label text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(id,proposer_id)
);
CREATE INDEX ai_credit_grant_order_recent ON ai.credit_grant_order(created_at DESC,id DESC);
-- The primary key serializes issuance, rejection and withdrawal at the ledger boundary.
CREATE TABLE ai.credit_grant_outcome (
 order_id uuid PRIMARY KEY REFERENCES ai.credit_grant_order(id),
 state text NOT NULL CHECK(state IN ('issued','rejected','withdrawn')),
 actor_id uuid NOT NULL, decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 event_id uuid UNIQUE REFERENCES ai.money_event(id),
 CHECK((state='issued')=(event_id IS NOT NULL))
);
CREATE TRIGGER ai_credit_grant_outcome_immutable BEFORE UPDATE OR DELETE ON ai.credit_grant_outcome FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.credit_grant_outcome TO glowloom_app;

CREATE TRIGGER ai_credit_grant_order_immutable BEFORE UPDATE OR DELETE ON ai.credit_grant_order FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.credit_grant_order TO glowloom_app;

CREATE FUNCTION ai.immutable_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.document IS DISTINCT FROM NEW.document THEN RAISE EXCEPTION 'AI published document is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ai_model_document BEFORE UPDATE ON ai.model FOR EACH ROW EXECUTE FUNCTION ai.immutable_document();
CREATE TRIGGER ai_route_document BEFORE UPDATE ON ai.route FOR EACH ROW EXECUTE FUNCTION ai.immutable_document();
GRANT USAGE ON SCHEMA ai TO glowloom_app,glowloom_execution;
GRANT SELECT,INSERT,UPDATE ON ai.account,ai.model,ai.quota,ai.credential,ai.route,ai.request,ai.hold,ai.attempt TO glowloom_app,glowloom_execution;
GRANT SELECT,INSERT ON ai.money_event TO glowloom_app,glowloom_execution;
CREATE TABLE ai.budget (
 scope_id uuid NOT NULL REFERENCES ai.account(scope_id),id uuid NOT NULL,
 limit_credits bigint NOT NULL CHECK(limit_credits>=0),held bigint NOT NULL DEFAULT 0 CHECK(held>=0),
 spent bigint NOT NULL DEFAULT 0 CHECK(spent>=0),PRIMARY KEY(scope_id,id),CHECK(held+spent<=limit_credits)
);
GRANT SELECT,INSERT,UPDATE ON ai.budget TO glowloom_app,glowloom_execution;
-- Successful authentication evidence contains no key or upstream response.
CREATE TABLE ai.provider_key_verification (
    fingerprint text PRIMARY KEY CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    provider text NOT NULL,
    base_url text NOT NULL,
    verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT,INSERT,UPDATE(verified_at) ON ai.provider_key_verification TO glowloom_app,glowloom_execution;

-- A reviewed model and route may be prepared without credentials or live publication.
CREATE TABLE ai.onboarding (
 id uuid PRIMARY KEY,
 key_check_fingerprint text REFERENCES ai.provider_key_verification(fingerprint),
 model_id uuid NOT NULL REFERENCES ai.model(id),
 previous_model_id uuid REFERENCES ai.model(id),
 replaces_route_id uuid REFERENCES ai.route(id),
 document jsonb NOT NULL CHECK(jsonb_typeof(document)='object'),
 state text NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','verifying','active','failed','stale','rolled_back')),
 actor jsonb CHECK(jsonb_typeof(actor)='object'),
 confirmed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deleted_at timestamptz,deleted_by uuid,
 CHECK ((deleted_at IS NULL)=(deleted_by IS NULL)),CHECK (deleted_at IS NULL OR state<>'verifying'),
 CHECK((actor IS NULL)=(confirmed_at IS NULL))
);
CREATE INDEX ai_onboarding_model ON ai.onboarding(model_id,created_at);
CREATE TRIGGER ai_onboarding_document BEFORE UPDATE ON ai.onboarding FOR EACH ROW EXECUTE FUNCTION ai.immutable_document();
GRANT SELECT,INSERT,UPDATE ON ai.onboarding TO glowloom_app,glowloom_execution;

-- An administrator authorizes a single immutable verification plan in CNY micros.
CREATE TABLE ai.validation_budget (
 onboarding_id uuid PRIMARY KEY REFERENCES ai.onboarding(id),
 actor_id uuid NOT NULL, limit_micros bigint NOT NULL CHECK(limit_micros>=0),
 held_micros bigint NOT NULL DEFAULT 0 CHECK(held_micros>=0),
 spent_micros bigint NOT NULL DEFAULT 0 CHECK(spent_micros>=0),
 authorized_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE ai.validation_attempt (
 request_id uuid PRIMARY KEY REFERENCES ai.request(id),
 budget_id uuid NOT NULL REFERENCES ai.validation_budget(onboarding_id),
 reserved_micros bigint NOT NULL CHECK(reserved_micros>=0),
 actual_micros bigint CHECK(actual_micros>=0),
 closed_at timestamptz,
 CHECK((actual_micros IS NULL)=(closed_at IS NULL))
);
CREATE INDEX ai_validation_attempt_budget ON ai.validation_attempt(budget_id);
GRANT SELECT,INSERT ON ai.validation_budget,ai.validation_attempt TO glowloom_execution,glowloom_app;
GRANT UPDATE(held_micros,spent_micros) ON ai.validation_budget TO glowloom_execution,glowloom_app;
GRANT UPDATE(actual_micros,closed_at) ON ai.validation_attempt TO glowloom_execution,glowloom_app;

CREATE TABLE ai.integration_grant (
 id uuid PRIMARY KEY,token_hash text NOT NULL UNIQUE CHECK(length(token_hash)=64),
 scope_id uuid NOT NULL REFERENCES ai.account(scope_id),actor jsonb NOT NULL,
 model_ids jsonb NOT NULL CHECK(jsonb_typeof(model_ids)='array'),
 expires_at timestamptz NOT NULL,revoked boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT,INSERT,UPDATE ON ai.integration_grant TO glowloom_app,glowloom_execution;
CREATE FUNCTION ai.request_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.scope_id,OLD.actor_id,OLD.project_id,OLD.run_id,OLD.origin,OLD.idempotency_key,OLD.input_hash,OLD.model_id,OLD.release_id,OLD.contract,OLD.stream,OLD.deadline)
 IS DISTINCT FROM (NEW.scope_id,NEW.actor_id,NEW.project_id,NEW.run_id,NEW.origin,NEW.idempotency_key,NEW.input_hash,NEW.model_id,NEW.release_id,NEW.contract,NEW.stream,NEW.deadline)
 OR (OLD.state IN ('settled','released') AND NEW.state<>OLD.state)
 THEN RAISE EXCEPTION 'AI request identity is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ai_request_identity BEFORE UPDATE ON ai.request FOR EACH ROW EXECUTE FUNCTION ai.request_identity();
CREATE FUNCTION ai.attempt_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.request_id,OLD.number,OLD.route_id,OLD.credential_id,OLD.quota_group,OLD.release_id,OLD.contract,OLD.started_at)
 IS DISTINCT FROM (NEW.request_id,NEW.number,NEW.route_id,NEW.credential_id,NEW.quota_group,NEW.release_id,NEW.contract,NEW.started_at)
 OR (OLD.receipt IS NOT NULL AND (OLD.receipt,OLD.digest) IS DISTINCT FROM (NEW.receipt,NEW.digest))
 THEN RAISE EXCEPTION 'AI attempt evidence is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ai_attempt_identity BEFORE UPDATE ON ai.attempt FOR EACH ROW EXECUTE FUNCTION ai.attempt_identity();
CREATE FUNCTION ai.hold_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.request_id,OLD.amount,OLD.authorized) IS DISTINCT FROM (NEW.request_id,NEW.amount,NEW.authorized)
 OR (OLD.closed AND OLD IS DISTINCT FROM NEW)
 THEN RAISE EXCEPTION 'AI closed hold is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ai_hold_identity BEFORE UPDATE ON ai.hold FOR EACH ROW EXECUTE FUNCTION ai.hold_identity();
CREATE TABLE ai.quote (
 id uuid PRIMARY KEY,scope_id uuid NOT NULL REFERENCES workspace.creation_scope(id),actor_id uuid NOT NULL,
 idempotency_key text NOT NULL,input_hash text NOT NULL CHECK(length(input_hash)=64),
 contract jsonb NOT NULL,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(scope_id,idempotency_key)
);
CREATE TRIGGER ai_route_purchase_immutable BEFORE UPDATE OR DELETE ON ai.route_purchase FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
CREATE TRIGGER ai_model_sale_immutable BEFORE UPDATE OR DELETE ON ai.model_sale FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
CREATE TRIGGER ai_quote_immutable BEFORE UPDATE OR DELETE ON ai.quote FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.quote TO glowloom_app,glowloom_execution;

-- Private workbench intent. No legacy operation, catalog or wallet authority.
CREATE TABLE ai.creation_slot (
 actor_id uuid NOT NULL, project_id uuid NOT NULL REFERENCES workspace.project(id), owner_key text NOT NULL,
 epoch bigint NOT NULL DEFAULT 0 CHECK(epoch>=0), creation_id uuid,
 PRIMARY KEY(actor_id,project_id,owner_key)
);
CREATE TABLE ai.creation (
 id uuid PRIMARY KEY REFERENCES ai.quote(id), scope_id uuid NOT NULL REFERENCES workspace.creation_scope(id),
 actor_id uuid NOT NULL, project_id uuid NOT NULL REFERENCES workspace.project(id),
 owner_key text, epoch bigint NOT NULL DEFAULT 0,
 source jsonb, draft jsonb, presentation jsonb NOT NULL,
 input_hash text NOT NULL, actor jsonb NOT NULL,
 state text NOT NULL DEFAULT 'quoted' CHECK(state IN ('quoted','accepted','closed')),
 confirm_key uuid NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ai_creation_canvas_nodes ON ai.creation
 (scope_id, project_id, (source->>'canvas_id'), (source->>'node_id'), created_at DESC, id DESC)
 WHERE source->>'row_id' IS NULL AND source->>'node_id' IS NOT NULL;
GRANT SELECT,INSERT,UPDATE ON ai.creation,ai.creation_slot TO glowloom_app,glowloom_execution;

CREATE TABLE ai.reconciliation (
 request_id uuid PRIMARY KEY REFERENCES ai.request(id),attempt_id uuid NOT NULL REFERENCES ai.attempt(id),
 actor_id uuid NOT NULL,digest text NOT NULL CHECK(length(digest)=64),evidence jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER ai_reconciliation_immutable BEFORE UPDATE OR DELETE ON ai.reconciliation FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.reconciliation TO glowloom_app,glowloom_execution;

CREATE TABLE ai.pending (
 request_id uuid PRIMARY KEY REFERENCES ai.request(id),attempt_id uuid NOT NULL UNIQUE REFERENCES ai.attempt(id),
 task_id text NOT NULL CHECK(length(task_id) BETWEEN 1 AND 256), receipt jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER ai_pending_immutable BEFORE UPDATE OR DELETE ON ai.pending FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.pending TO glowloom_app,glowloom_execution;

CREATE TABLE ai.job (
 request_id uuid PRIMARY KEY REFERENCES ai.request(id), actor jsonb NOT NULL,worker_proof jsonb NOT NULL DEFAULT '{}'::jsonb,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER ai_job_immutable BEFORE UPDATE OR DELETE ON ai.job FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.job TO glowloom_app,glowloom_execution;
CREATE TABLE ai.project_command (
 actor_id uuid NOT NULL,command_key uuid NOT NULL,input_hash text NOT NULL CHECK(length(input_hash)=64),
 response jsonb NOT NULL,PRIMARY KEY(actor_id,command_key)
);
CREATE TRIGGER ai_project_command_immutable BEFORE UPDATE OR DELETE ON ai.project_command FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.project_command TO glowloom_app,glowloom_execution;
CREATE TABLE ai.batch (
 id uuid PRIMARY KEY,scope_id uuid NOT NULL REFERENCES workspace.creation_scope(id),actor_id uuid NOT NULL,
 project_id uuid NOT NULL REFERENCES workspace.project(id),command_key text NOT NULL,input_hash text NOT NULL,
 quotes jsonb NOT NULL,response jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(scope_id,command_key)
);
CREATE TRIGGER ai_batch_immutable BEFORE UPDATE OR DELETE ON ai.batch FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.batch TO glowloom_app,glowloom_execution;

ALTER TABLE media.media_asset ADD CONSTRAINT fk_media_source_ai_request_project
 FOREIGN KEY(project_id,source_ai_request_id) REFERENCES ai.request(project_id,id);

CREATE TABLE ai.output (
 request_id uuid NOT NULL REFERENCES ai.request(id),
 ordinal integer NOT NULL DEFAULT 1 CHECK(ordinal BETWEEN 1 AND 32),
 asset_id uuid NOT NULL UNIQUE,
 receipt_sha256 text NOT NULL CHECK(receipt_sha256 ~ '^[a-f0-9]{64}$'),
 sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 manifest_sha256 text NOT NULL CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),
 manifest jsonb NOT NULL,
 kind text NOT NULL CHECK(kind IN ('image','video','audio','document')),
 state text NOT NULL DEFAULT 'preparing' CHECK(state IN ('preparing','pending','ready')),
 lease_id uuid,lease_until timestamptz,
 summary jsonb,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((lease_id IS NULL)=(lease_until IS NULL)),
 CHECK((state='preparing')=(summary IS NULL)),
 PRIMARY KEY(request_id,ordinal)
);
CREATE TABLE ai.voice_intent (
 request_id uuid PRIMARY KEY REFERENCES ai.quote(id),
 scope_id uuid NOT NULL REFERENCES workspace.creation_scope(id),
 actor_id uuid NOT NULL REFERENCES identity."user"(id),
 command_key uuid NOT NULL,
 draft_intent_id uuid NOT NULL,
 input_hash text NOT NULL CHECK(input_hash ~ '^[a-f0-9]{64}$'),
 input jsonb NOT NULL,
 owner jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(scope_id,actor_id,command_key)
);
GRANT SELECT,INSERT,UPDATE ON ai.output TO glowloom_app,glowloom_execution;
GRANT SELECT,INSERT ON ai.voice_intent TO glowloom_app,glowloom_execution;
CREATE TABLE ai.agent_intent (
 receipt_id uuid PRIMARY KEY REFERENCES agent_business.call_receipt(receipt_id) DEFERRABLE INITIALLY DEFERRED,
 request_id uuid NOT NULL UNIQUE REFERENCES ai.request(id),root_run_id uuid NOT NULL
);
GRANT SELECT,INSERT ON ai.agent_intent TO glowloom_app,glowloom_execution;
CREATE VIEW ai.call_cost WITH (security_barrier=true) AS
 SELECT r.id AS request_id,r.scope_id,r.actor_id,r.project_id,r.run_id,r.origin,r.state,
 h.amount*100000 AS reserved_micros,h.charged*100000 AS charged_micros,h.released*100000 AS released_micros,
 (h.amount+h.extra_charged-h.charged-h.released)*100000 AS held_micros,
 l.receipt_id,h.authorized AS authorized_credits,h.sale_micros,h.extra_charged,h.overage AS overage_credits,
 (SELECT e.id FROM ai.money_event e WHERE e.request_id=r.id AND e.kind='settle') AS settlement_id
 FROM ai.request r JOIN ai.hold h ON h.request_id=r.id LEFT JOIN ai.agent_intent l ON l.request_id=r.id;
GRANT USAGE ON SCHEMA ai TO glowloom_creation;
GRANT SELECT ON ai.call_cost TO glowloom_app,glowloom_execution,glowloom_creation;

-- Immutable operational identities; only explicitly mutable lifecycle fields can change.
CREATE FUNCTION ai.credential_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.id,OLD.supplier_id,OLD.key_id,OLD.ciphertext) IS DISTINCT FROM (NEW.id,NEW.supplier_id,NEW.key_id,NEW.ciphertext)
 OR (OLD.state='revoked' AND NEW.state<>'revoked') THEN RAISE EXCEPTION 'AI credential identity is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ai_credential_identity BEFORE UPDATE ON ai.credential FOR EACH ROW EXECUTE FUNCTION ai.credential_identity();
CREATE FUNCTION ai.creation_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.id,OLD.scope_id,OLD.actor_id,OLD.project_id,OLD.owner_key,OLD.epoch,OLD.source,OLD.draft,OLD.presentation,OLD.input_hash,OLD.actor,OLD.confirm_key,OLD.created_at)
 IS DISTINCT FROM (NEW.id,NEW.scope_id,NEW.actor_id,NEW.project_id,NEW.owner_key,NEW.epoch,NEW.source,NEW.draft,NEW.presentation,NEW.input_hash,NEW.actor,NEW.confirm_key,NEW.created_at)
 THEN RAISE EXCEPTION 'AI creation source is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ai_creation_identity BEFORE UPDATE ON ai.creation FOR EACH ROW EXECUTE FUNCTION ai.creation_identity();
CREATE FUNCTION ai.output_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.request_id,OLD.ordinal,OLD.asset_id,OLD.receipt_sha256,OLD.sha256,OLD.manifest_sha256,OLD.manifest,OLD.kind,OLD.created_at)
 IS DISTINCT FROM (NEW.request_id,NEW.ordinal,NEW.asset_id,NEW.receipt_sha256,NEW.sha256,NEW.manifest_sha256,NEW.manifest,NEW.kind,NEW.created_at)
 OR (OLD.summary IS NOT NULL AND (OLD.summary,OLD.state) IS DISTINCT FROM (NEW.summary,NEW.state))
 THEN RAISE EXCEPTION 'AI archived output identity is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ai_output_identity BEFORE UPDATE ON ai.output FOR EACH ROW EXECUTE FUNCTION ai.output_identity();
ALTER TABLE ai.money_event ADD CONSTRAINT ai_money_kind_conservation CHECK(
 (kind='grant' AND request_id IS NULL AND available_delta>0 AND held_delta=0 AND spent_delta=0)
 OR (kind='freeze' AND request_id IS NOT NULL AND available_delta<=0 AND held_delta=-available_delta AND spent_delta=0)
 OR (kind='settle' AND request_id IS NOT NULL AND available_delta=0 AND held_delta=-spent_delta)
 OR (kind='release' AND request_id IS NOT NULL AND available_delta>=0 AND held_delta=-available_delta AND spent_delta=0)
 OR (kind='correction' AND request_id IS NOT NULL AND held_delta=0 AND spent_delta<0 AND available_delta=-spent_delta)
);
ALTER TABLE ai.account ADD CONSTRAINT ai_account_micros_bound CHECK(available<=92233720368547-held);
CREATE INDEX ai_request_recent ON ai.request(created_at DESC, id DESC);

-- Unified BeefTV-aligned AI Gateway tables (single-responsibility channel, multi-key,
-- logical model + revision + variant routing, and request/attempt telemetry).
CREATE TABLE ai.channel (
 id uuid PRIMARY KEY,
 slug text NOT NULL UNIQUE CHECK(length(slug) BETWEEN 1 AND 120),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 preset_id text NOT NULL DEFAULT 'compatible',
 api_format text NOT NULL CHECK(api_format IN ('openai','anthropic','gemini','volcengine_ark','volcengine_speech','volcengine_music','volcengine_avatar','volcengine_motion')),
 base_url text NOT NULL DEFAULT '',
 logo_asset_id uuid,
 enabled boolean NOT NULL DEFAULT true,
 sort_order integer NOT NULL DEFAULT 0,
 headers_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(headers_json)='object'),
 retired_models_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(retired_models_json)='array'),
 extra_config jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(extra_config)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deleted_at timestamptz
);
CREATE INDEX ai_channel_enabled ON ai.channel(enabled, sort_order) WHERE deleted_at IS NULL;

CREATE TABLE ai.channel_credential (
 id uuid PRIMARY KEY,
 channel_id uuid NOT NULL REFERENCES ai.channel(id) ON DELETE CASCADE,
 name text NOT NULL DEFAULT '默认密钥' CHECK(length(name) BETWEEN 1 AND 120),
 key_last4 text NOT NULL DEFAULT '',
 key_fingerprint text NOT NULL CHECK(length(key_fingerprint)=64),
 key_id text NOT NULL CHECK(length(key_id) BETWEEN 1 AND 128),
 ciphertext bytea NOT NULL CHECK(octet_length(ciphertext) BETWEEN 1 AND 16384),
 quota_group text NOT NULL DEFAULT '',
 max_concurrency integer NOT NULL DEFAULT 16 CHECK(max_concurrency BETWEEN 1 AND 10000),
 rpm_limit integer NOT NULL DEFAULT 600 CHECK(rpm_limit > 0),
 weight integer NOT NULL DEFAULT 100 CHECK(weight BETWEEN 1 AND 10000),
 state text NOT NULL DEFAULT 'active' CHECK(state IN ('active','draining','disabled')),
 last_verified_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ai_channel_credential_channel ON ai.channel_credential(channel_id, state);

-- Platform-level AI Gateway billing benchmark (1 credit = 0.1 CNY = 100,000 micros,
-- global USD->CNY exchange rate e.g. 8.0, default sale multiplier e.g. 1.1).
CREATE TABLE ai.gateway_billing_config (
 id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
 micros_per_credit bigint NOT NULL DEFAULT 100000 CHECK (micros_per_credit = 100000),
 usd_to_cny_rate numeric(12,6) NOT NULL DEFAULT 8.000000 CHECK (usd_to_cny_rate > 0),
 default_sale_multiplier numeric(10,4) NOT NULL DEFAULT 1.1000 CHECK (default_sale_multiplier > 0),
 updated_by uuid,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO ai.gateway_billing_config (id, micros_per_credit, usd_to_cny_rate, default_sale_multiplier)
VALUES (1, 100000, 8.000000, 1.1000)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE ai.logical_model (
 id uuid PRIMARY KEY,
 code text NOT NULL UNIQUE CHECK(length(code) BETWEEN 1 AND 160),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 160),
 icon text NOT NULL DEFAULT '',
 description text NOT NULL DEFAULT '',
 capability text NOT NULL CHECK(capability IN ('chat','embedding','image','video','audio')),
 enabled boolean NOT NULL DEFAULT true,
 sort_order integer NOT NULL DEFAULT 0,
 active_revision_id uuid, current_release_id uuid,
 legacy_model_ids_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(legacy_model_ids_json)='array'),
 pricing_mode text NOT NULL DEFAULT 'catalog_default' CHECK(pricing_mode IN ('catalog_default','passthrough','custom','free')),
 sale_multiplier numeric(10,4) CHECK(sale_multiplier IS NULL OR sale_multiplier > 0),
 sale_price_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(sale_price_json)='object'),
 sale_tariff_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(sale_tariff_json)='object'),
 pricing_ready boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 archived_at timestamptz
);
CREATE INDEX ai_logical_model_active ON ai.logical_model(capability, enabled, sort_order) WHERE archived_at IS NULL;

CREATE TABLE ai.logical_model_revision (
 id uuid PRIMARY KEY,
 logical_model_id uuid NOT NULL REFERENCES ai.logical_model(id) ON DELETE CASCADE,
 version integer NOT NULL CHECK(version > 0),
 capability_spec_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(capability_spec_json)='object'),
 default_options_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(default_options_json)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(logical_model_id, version)
);

CREATE TABLE ai.logical_model_route (
 id uuid PRIMARY KEY,
 revision_id uuid NOT NULL REFERENCES ai.logical_model_revision(id) ON DELETE CASCADE,
 channel_id uuid NOT NULL REFERENCES ai.channel(id) ON DELETE CASCADE,
 upstream_model_id text NOT NULL CHECK(length(upstream_model_id) BETWEEN 1 AND 200),
 protocol text NOT NULL CHECK(protocol IN ('openai_chat','openai_responses','anthropic','gemini','openai_embedding','ark_embedding','openai_image','openrouter_image','ark_image','vercel_image','byteplus_image','ark_video','openrouter_video','byteplus_video','volcengine_avatar','volcengine_motion','volcengine_speech','ark_audio','volcengine_music')),
 variants_json jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(variants_json)='array'),
 priority integer NOT NULL DEFAULT 0 CHECK(priority >= 0),
 weight integer NOT NULL DEFAULT 100 CHECK(weight BETWEEN 1 AND 10000),
 enabled boolean NOT NULL DEFAULT true,
 upstream_delisted boolean NOT NULL DEFAULT false,
 purchase_price_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(purchase_price_json)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(revision_id, channel_id, upstream_model_id)
);
CREATE INDEX ai_logical_model_route_rev ON ai.logical_model_route(revision_id, enabled, priority);

CREATE TABLE ai.gateway_request (
 id uuid PRIMARY KEY,
 scope_id uuid,
 actor_id uuid,
 project_id uuid,
 run_id uuid,
 origin text NOT NULL DEFAULT 'sdk',
 idempotency_key text NOT NULL DEFAULT '',
 model_code text NOT NULL,
 revision_id uuid REFERENCES ai.logical_model_revision(id),
 capability text NOT NULL DEFAULT 'chat',
 stream boolean NOT NULL DEFAULT false,
 state text NOT NULL CHECK(state IN ('sending','pending','settled','released','failed','unknown')),
 sale_micros bigint NOT NULL DEFAULT 0,
 purchase_micros bigint NOT NULL DEFAULT 0,
 margin_micros bigint NOT NULL DEFAULT 0,
 charged_credits bigint NOT NULL DEFAULT 0,
 usage_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(usage_summary_json)='object'),
 route_id uuid REFERENCES ai.logical_model_route(id),
 credential_id uuid REFERENCES ai.channel_credential(id),
 error_code text NOT NULL DEFAULT '',
 error_message text NOT NULL DEFAULT '',
 total_latency_ms integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ai_gateway_request_recent ON ai.gateway_request(created_at DESC, id DESC);
CREATE UNIQUE INDEX ai_gateway_request_idemp ON ai.gateway_request(scope_id, idempotency_key) WHERE scope_id IS NOT NULL AND idempotency_key <> '';

CREATE TABLE ai.gateway_attempt (
 id uuid PRIMARY KEY,
 request_id uuid NOT NULL REFERENCES ai.gateway_request(id) ON DELETE CASCADE,
 attempt_no integer NOT NULL CHECK(attempt_no BETWEEN 1 AND 4),
 channel_id uuid REFERENCES ai.channel(id),
 channel_name text NOT NULL DEFAULT '',
 route_id uuid REFERENCES ai.logical_model_route(id),
 credential_id uuid REFERENCES ai.channel_credential(id),
 resolved_upstream_model text NOT NULL DEFAULT '',
 protocol text NOT NULL DEFAULT '',
 upstream_request_id text NOT NULL DEFAULT '',
 upstream_task_id text NOT NULL DEFAULT '',
 state text NOT NULL CHECK(state IN ('sending','pending','succeeded','failed_pre_send','failed','unknown')),
 failure_code text NOT NULL DEFAULT '',
 failure_message text NOT NULL DEFAULT '',
 latency_ms integer NOT NULL DEFAULT 0,
 ttft_ms integer NOT NULL DEFAULT 0,
 usage_json jsonb NOT NULL DEFAULT '{}'::jsonb,
 purchase_micros bigint NOT NULL DEFAULT 0,
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz,
 UNIQUE(request_id, attempt_no)
);
CREATE INDEX ai_gateway_attempt_request ON ai.gateway_attempt(request_id, attempt_no);

GRANT SELECT,INSERT,UPDATE,DELETE ON ai.gateway_billing_config,ai.channel,ai.channel_credential,ai.logical_model,ai.logical_model_revision,ai.logical_model_route,ai.gateway_request,ai.gateway_attempt TO glowloom_app,glowloom_execution;
CREATE TRIGGER ai_agent_intent_immutable BEFORE UPDATE OR DELETE ON ai.agent_intent FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
CREATE TABLE ai.batch_decision (
 batch_id uuid PRIMARY KEY REFERENCES ai.batch(id),actor_id uuid NOT NULL REFERENCES identity."user"(id),
 command_key text NOT NULL,input_hash text NOT NULL,response jsonb NOT NULL
);
CREATE TRIGGER ai_batch_decision_immutable BEFORE UPDATE OR DELETE ON ai.batch_decision FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.batch_decision TO glowloom_app,glowloom_execution;
CREATE TABLE ai.history (
 request_id uuid NOT NULL REFERENCES ai.quote(id),actor_id uuid NOT NULL REFERENCES identity."user"(id),
 revision bigint NOT NULL DEFAULT 0 CHECK(revision>=0),favorite boolean NOT NULL DEFAULT false,deleted_at timestamptz,
 PRIMARY KEY(request_id,actor_id)
);
GRANT SELECT,INSERT,UPDATE ON ai.history TO glowloom_app,glowloom_execution,glowloom_media;
CREATE TABLE ai.work (
 id uuid PRIMARY KEY,actor_id uuid NOT NULL,scope_id uuid NOT NULL,project_id uuid NOT NULL,
 request_id uuid NOT NULL REFERENCES ai.request(id),asset_id uuid NOT NULL REFERENCES media.media_asset(id),
 title text NOT NULL,description text NOT NULL,prompt text,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(actor_id,request_id)
);
CREATE TRIGGER ai_work_immutable BEFORE UPDATE OR DELETE ON ai.work FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.work TO glowloom_app,glowloom_execution;
