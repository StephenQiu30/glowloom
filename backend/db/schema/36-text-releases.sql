-- The catalog describes supplier limits. No channel, verification, price
-- approval, wallet or current release is created by installing this schema.
CREATE TABLE catalog.source_evidence (
 id uuid PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('model','parameters','retirement','tariff')),
 url text NOT NULL CHECK (url LIKE 'https://%'), observed_at date NOT NULL,
 locator text NOT NULL CHECK (btrim(locator)<>''), UNIQUE(kind,url,observed_at,locator)
);
CREATE TABLE catalog.upstream_model (
 id uuid PRIMARY KEY, provider text NOT NULL, protocol text NOT NULL,
 region text NOT NULL, upstream_id text NOT NULL CHECK (btrim(upstream_id)<>''),
 display_name text NOT NULL CHECK(btrim(display_name)<>''),
 base_url text NOT NULL CHECK(base_url LIKE 'https://%'),
 is_alias boolean NOT NULL, UNIQUE(provider,protocol,base_url,region,upstream_id)
);
CREATE TABLE catalog.upstream_revision (
 id uuid PRIMARY KEY, upstream_model_id uuid NOT NULL REFERENCES catalog.upstream_model,
 snapshot_key text NOT NULL, source_id uuid NOT NULL REFERENCES catalog.source_evidence,
 response_model text NOT NULL CHECK(btrim(response_model)<>''),
 retire_at timestamptz, retirement_source_id uuid REFERENCES catalog.source_evidence,
 CHECK ((retire_at IS NULL)=(retirement_source_id IS NULL)), UNIQUE(upstream_model_id,snapshot_key)
);
CREATE TABLE catalog.text_profile (
 upstream_revision_id uuid PRIMARY KEY REFERENCES catalog.upstream_revision,
 context_tokens bigint NOT NULL CHECK(context_tokens>0),
 max_output_tokens bigint NOT NULL CHECK(max_output_tokens BETWEEN 1 AND context_tokens),
 supports_stream boolean NOT NULL, supports_tools boolean NOT NULL,
 supports_images boolean NOT NULL,
 parameter_source_id uuid NOT NULL REFERENCES catalog.source_evidence,
 temperature_min numeric NOT NULL, temperature_max numeric NOT NULL,
 top_p_min numeric NOT NULL, top_p_max numeric NOT NULL,
 max_stop_sequences integer NOT NULL CHECK(max_stop_sequences>0),
 CHECK(temperature_min>=0 AND temperature_min<=temperature_max AND temperature_max<=2),
 CHECK(top_p_min>=0 AND top_p_min<=top_p_max AND top_p_max<=1)
);
-- The first driver uses mutually exclusive text input, cached input and
-- output, all per million tokens. Missing prices are not zero.
CREATE TABLE catalog.reference_tariff (
 id uuid PRIMARY KEY, upstream_revision_id uuid NOT NULL REFERENCES catalog.upstream_revision,
 source_id uuid NOT NULL REFERENCES catalog.source_evidence,
 service_tier text NOT NULL, currency text NOT NULL CHECK(currency IN ('USD','CNY')),
 input_rate numeric NOT NULL, cached_rate numeric NOT NULL, output_rate numeric NOT NULL,
 CHECK (input_rate>0 AND cached_rate>0 AND output_rate>0 AND
        greatest(input_rate,cached_rate,output_rate)<100000000),
 UNIQUE(upstream_revision_id,service_tier,currency,source_id)
);
-- Configuration and evidence are independently approved, append-only facts.
-- The application role can publish existing reviews but cannot manufacture one.
CREATE TABLE ai.mode_spec (
 id uuid PRIMARY KEY, revision_id uuid NOT NULL REFERENCES ai.logical_model_revision,
 upstream_revision_id uuid NOT NULL REFERENCES catalog.text_profile,
 mode text NOT NULL CHECK(mode='chat'), driver_version text NOT NULL CHECK(driver_version='openai_chat_text_v1'),
 max_input_tokens bigint NOT NULL CHECK(max_input_tokens>0),
 max_output_tokens bigint NOT NULL CHECK(max_output_tokens>0),
 supports_stream boolean NOT NULL,
 UNIQUE(revision_id,mode), UNIQUE(id,revision_id)
);
CREATE TABLE ai.route_verification (
 id uuid PRIMARY KEY, mode_spec_id uuid NOT NULL REFERENCES ai.mode_spec,
 route_id uuid NOT NULL REFERENCES ai.logical_model_route,
 channel_id uuid NOT NULL REFERENCES ai.channel,
 credential_id uuid NOT NULL REFERENCES ai.channel_credential,
 key_fingerprint text NOT NULL CHECK(length(key_fingerprint)=64),
 base_url text NOT NULL, upstream_id text NOT NULL, quota_group text NOT NULL CHECK(btrim(quota_group)<>''),
 evidence_ref text NOT NULL CHECK(btrim(evidence_ref)<>''),
 verified_at timestamptz NOT NULL, expires_at timestamptz NOT NULL CHECK(expires_at>verified_at),
 UNIQUE(id,mode_spec_id), UNIQUE(id,route_id,credential_id,quota_group)
);
CREATE TABLE ai.tariff_version (
 id uuid PRIMARY KEY, side text NOT NULL CHECK(side IN ('sale','purchase')),
 mode_spec_id uuid REFERENCES ai.mode_spec, verification_id uuid REFERENCES ai.route_verification,
 reference_id uuid NOT NULL REFERENCES catalog.reference_tariff,
 version_no bigint NOT NULL CHECK(version_no>0), valid_from timestamptz NOT NULL,
 valid_until timestamptz NOT NULL CHECK(valid_until>valid_from),
 currency text NOT NULL CHECK(currency IN ('USD','CNY')),
 fx numeric NOT NULL CHECK(fx>0 AND fx<=1000000 AND (currency<>'CNY' OR fx=1)),
 multiplier numeric NOT NULL CHECK(multiplier>0 AND multiplier<=1000000),
 discount numeric NOT NULL CHECK(discount>0 AND discount<=1),
 approval_ref text NOT NULL CHECK(btrim(approval_ref)<>''),
 CHECK((side='sale' AND mode_spec_id IS NOT NULL AND verification_id IS NULL)
    OR (side='purchase' AND mode_spec_id IS NULL AND verification_id IS NOT NULL AND multiplier=1)),
 UNIQUE(mode_spec_id,version_no), UNIQUE(verification_id,version_no),
 UNIQUE(id,mode_spec_id), UNIQUE(id,verification_id)
);
-- A single flat band per metric for this driver. Other meters require their own reviewed contract.
CREATE TABLE ai.tariff_item (
 tariff_version_id uuid NOT NULL REFERENCES ai.tariff_version,
 metric text NOT NULL CHECK(metric IN ('input','cached_input','output')),
 unit_quantity bigint NOT NULL DEFAULT 1000000 CHECK(unit_quantity=1000000),
 rate numeric NOT NULL CHECK(rate>0 AND rate<100000000 AND scale(rate)<=24),
 PRIMARY KEY(tariff_version_id,metric)
);
ALTER TABLE ai.logical_model_revision ADD UNIQUE(id,logical_model_id);
CREATE TABLE ai.model_release (
 id uuid PRIMARY KEY, model_id uuid NOT NULL REFERENCES ai.logical_model,
 revision_id uuid NOT NULL, mode_spec_id uuid NOT NULL, sale_version_id uuid NOT NULL,
 verification_id uuid NOT NULL, purchase_version_id uuid NOT NULL,
 route_id uuid NOT NULL, credential_id uuid NOT NULL, quota_group text NOT NULL,
 supersedes_id uuid, published_by uuid NOT NULL, published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(id,model_id), UNIQUE(id,route_id,credential_id,quota_group),
 FOREIGN KEY(supersedes_id,model_id) REFERENCES ai.model_release(id,model_id),
 FOREIGN KEY(revision_id,model_id) REFERENCES ai.logical_model_revision(id,logical_model_id),
 FOREIGN KEY(mode_spec_id,revision_id) REFERENCES ai.mode_spec(id,revision_id),
 FOREIGN KEY(verification_id,mode_spec_id) REFERENCES ai.route_verification(id,mode_spec_id),
 FOREIGN KEY(verification_id,route_id,credential_id,quota_group) REFERENCES ai.route_verification(id,route_id,credential_id,quota_group),
 FOREIGN KEY(sale_version_id,mode_spec_id) REFERENCES ai.tariff_version(id,mode_spec_id),
 FOREIGN KEY(purchase_version_id,verification_id) REFERENCES ai.tariff_version(id,verification_id)
);
ALTER TABLE ai.logical_model ADD COLUMN current_release_id uuid,
 ADD FOREIGN KEY(current_release_id,id) REFERENCES ai.model_release(id,model_id);
ALTER TABLE ai.request ADD FOREIGN KEY(release_id,model_id) REFERENCES ai.model_release(id,model_id),
 ADD CHECK (release_id IS NOT DISTINCT FROM (contract#>>'{release,id}')::uuid);
ALTER TABLE ai.attempt ADD FOREIGN KEY(release_id,route_id,credential_id,quota_group)
 REFERENCES ai.model_release(id,route_id,credential_id,quota_group);

-- A nullable composite foreign key alone permits a legacy attempt underneath
-- a released request. Never mix the two identities even on recovery.
CREATE FUNCTION ai.require_attempt_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS (SELECT FROM ai.request WHERE id=NEW.request_id AND release_id IS NOT NULL)
 THEN RAISE EXCEPTION 'Published requests require the original release'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER require_attempt_release BEFORE INSERT ON ai.attempt
 FOR EACH ROW WHEN (NEW.release_id IS NULL) EXECUTE FUNCTION ai.require_attempt_release();

-- The authorization and cap are recorded in the same transaction as the hold.
CREATE TABLE ai.quote_snapshot (
 request_id uuid PRIMARY KEY, release_id uuid NOT NULL, max_credits bigint NOT NULL CHECK(max_credits>0),
 input_bound bigint NOT NULL CHECK(input_bound>0), output_limit bigint NOT NULL CHECK(output_limit>0),
 estimated_micros bigint NOT NULL CHECK(estimated_micros>0),
 FOREIGN KEY(request_id,release_id) REFERENCES ai.request(id,release_id)
);
CREATE TABLE ai.usage_fact (
 attempt_id uuid NOT NULL REFERENCES ai.attempt, metric text NOT NULL CHECK(metric IN ('input','cached_input','output')),
 quantity bigint NOT NULL CHECK(quantity>=0), receipt_id text NOT NULL CHECK(btrim(receipt_id)<>''),
 evidence_hash text NOT NULL CHECK(length(evidence_hash)=64),
 observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(attempt_id,metric)
);
CREATE TABLE ai.charge_line (
 attempt_id uuid NOT NULL, metric text NOT NULL, side text NOT NULL CHECK(side IN ('purchase','sale')),
 tariff_version_id uuid NOT NULL, raw_amount numeric NOT NULL CHECK(raw_amount>=0),
 PRIMARY KEY(attempt_id,metric,side),
 FOREIGN KEY(attempt_id,metric) REFERENCES ai.usage_fact(attempt_id,metric),
 FOREIGN KEY(tariff_version_id,metric) REFERENCES ai.tariff_item(tariff_version_id,metric)
);

DO $immutable$
DECLARE fact regclass;
BEGIN
 FOREACH fact IN ARRAY ARRAY[
 'catalog.source_evidence'::regclass,'catalog.upstream_model','catalog.upstream_revision',
 'catalog.text_profile','catalog.reference_tariff','ai.mode_spec','ai.route_verification',
 'ai.tariff_version','ai.tariff_item','ai.model_release','ai.quote_snapshot','ai.usage_fact','ai.charge_line']
 LOOP
   EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact()',fact);
 END LOOP;
END $immutable$;
GRANT USAGE ON SCHEMA catalog TO glowloom_execution;
GRANT SELECT ON catalog.source_evidence,catalog.upstream_model,catalog.upstream_revision,catalog.text_profile,
 catalog.reference_tariff,ai.mode_spec,ai.route_verification,ai.tariff_version,ai.tariff_item TO glowloom_app,glowloom_execution;
GRANT SELECT,INSERT ON ai.model_release,ai.quote_snapshot,ai.usage_fact,ai.charge_line TO glowloom_app,glowloom_execution;

-- Read-only compatibility for the existing operator log. No second write and
-- no prompt, response body, endpoint, secret or raw SDK metadata in the views.
CREATE VIEW ai.gateway_request_history AS
 SELECT id,created_at,model_code,capability,origin,stream,state,charged_credits,error_code,error_message,total_latency_ms
 FROM ai.gateway_request
 UNION ALL
 SELECT r.id,r.created_at,r.contract->>'name','chat',r.origin,r.stream,r.state,h.charged,
        CASE r.state WHEN 'unknown' THEN 'ai_result_unknown' WHEN 'released' THEN 'released' ELSE '' END,'',
        greatest(0,extract(epoch FROM r.updated_at-r.created_at)*1000)::bigint
 FROM ai.request r JOIN ai.hold h ON h.request_id=r.id WHERE r.release_id IS NOT NULL;

CREATE VIEW ai.gateway_attempt_history AS
 SELECT id,request_id,attempt_no,channel_id,channel_name,route_id,credential_id,
        resolved_upstream_model,protocol,upstream_request_id,upstream_task_id,
        state,failure_code,failure_message,latency_ms,ttft_ms,usage_json,purchase_micros,started_at,finished_at
 FROM ai.gateway_attempt
 UNION ALL
 SELECT a.id,a.request_id,a.number,v.channel_id,ch.name,a.route_id,a.credential_id,
        coalesce(a.receipt->>'supplier_model',v.upstream_id),'openai_chat',coalesce(a.receipt->>'upstream_id',''),'',
        CASE a.state WHEN 'received' THEN 'succeeded' WHEN 'not_sent' THEN 'failed_pre_send' ELSE a.state END,
        CASE a.state WHEN 'unknown' THEN 'ai_result_unknown' WHEN 'not_sent' THEN 'not_sent' ELSE '' END,'',
        greatest(0,extract(epoch FROM a.received_at-a.started_at)*1000)::bigint,0,
        CASE WHEN a.receipt IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
         'input_tokens',a.receipt#>'{usage,input}','cached_input_tokens',a.receipt#>'{usage,cache_read}',
         'output_tokens',a.receipt#>'{usage,output}',
         'total_tokens',(a.receipt#>>'{usage,input}')::bigint+(a.receipt#>>'{usage,output}')::bigint,
         'source',CASE WHEN a.receipt->>'agent_attempt_id' IS NULL THEN 'reconciliation' ELSE 'provider_usage' END
        ) END,
        coalesce((a.receipt->>'purchase_micros')::bigint,0),a.started_at,a.received_at
 FROM ai.attempt a JOIN ai.model_release l ON l.id=a.release_id
 JOIN ai.route_verification v ON v.id=l.verification_id JOIN ai.channel ch ON ch.id=v.channel_id;
GRANT SELECT ON ai.gateway_request_history,ai.gateway_attempt_history TO glowloom_app,glowloom_execution;
