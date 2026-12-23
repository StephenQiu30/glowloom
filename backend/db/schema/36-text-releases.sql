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
-- Only text uses the three per-million counters. Media tiers retain their
-- native units and geometry in the referenced immutable media profile.
CREATE TABLE catalog.reference_tariff (
 id uuid PRIMARY KEY, upstream_revision_id uuid NOT NULL REFERENCES catalog.upstream_revision,
 source_id uuid NOT NULL REFERENCES catalog.source_evidence,
 service_tier text NOT NULL, currency text NOT NULL CHECK(currency IN ('USD','CNY')),
 input_rate numeric, cached_rate numeric, output_rate numeric,
 text_tiers jsonb,
 CHECK ((service_tier='standard_context')=(text_tiers IS NOT NULL)) ,
 CHECK (CASE WHEN service_tier='media' THEN num_nonnulls(input_rate,cached_rate,output_rate)=0
        ELSE num_nonnulls(input_rate,cached_rate,output_rate)=3 AND input_rate>0 AND cached_rate>0 AND output_rate>0
        AND greatest(input_rate,cached_rate,output_rate)<100000000 END),
 UNIQUE(id,upstream_revision_id), UNIQUE(upstream_revision_id,service_tier,currency,source_id)
);
CREATE TABLE catalog.media_profile (
 upstream_revision_id uuid PRIMARY KEY REFERENCES catalog.upstream_revision,
 preset_version_id uuid NOT NULL, model_key text NOT NULL,
 parameter_source_id uuid NOT NULL REFERENCES catalog.source_evidence,
 reference_id uuid NOT NULL UNIQUE, image_tariff jsonb, video_estimate jsonb, video_defaults jsonb,
 FOREIGN KEY (reference_id,upstream_revision_id) REFERENCES catalog.reference_tariff(id,upstream_revision_id),
 FOREIGN KEY (preset_version_id,model_key) REFERENCES catalog.model_preset(preset_version_id,model_key),
 CHECK (num_nonnulls(image_tariff,video_estimate)=1 AND (video_estimate IS NULL)=(video_defaults IS NULL)),
 CHECK (jsonb_typeof(image_tariff)='object' AND jsonb_typeof(video_estimate)='object' AND jsonb_typeof(video_defaults)='object')
);
-- Configuration and evidence are independently approved, append-only facts.
-- The application role can publish existing reviews but cannot manufacture one.
CREATE TABLE ai.mode_spec (
 id uuid PRIMARY KEY, revision_id uuid NOT NULL REFERENCES ai.logical_model_revision,
 upstream_revision_id uuid NOT NULL REFERENCES catalog.upstream_revision,
 mode text NOT NULL, driver_version text NOT NULL,
 max_input_tokens bigint, max_output_tokens bigint,
 supports_stream boolean NOT NULL, supports_pi_tools boolean NOT NULL DEFAULT false,
 approved_modes text[] NOT NULL DEFAULT '{}',
 -- Only explicitly reviewed supplements may be shown for confirmation.
 -- No policy means the initial hold is the entire spending authority.
 max_supplement_credits bigint NOT NULL DEFAULT 0 CHECK(max_supplement_credits BETWEEN 0 AND 92233720368547),
 CHECK ((mode='chat' AND max_supplement_credits=0 AND (driver_version='openai_chat_text_v1' OR (driver_version='deepseek_chat_text_v1' AND NOT supports_pi_tools)) AND cardinality(approved_modes)=0
         AND max_input_tokens IS NOT NULL AND max_input_tokens>0 AND max_output_tokens IS NOT NULL AND max_output_tokens>0)
     OR ((mode,driver_version) IN (('image','ark_image_pixels_v1'),('image','image_tokens_v1'),('video','ark_video_tokens_v1'))
         AND NOT supports_stream AND NOT supports_pi_tools AND max_input_tokens IS NULL AND max_output_tokens IS NULL
         AND cardinality(approved_modes)>0 AND array_position(approved_modes,NULL) IS NULL)),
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
-- Use the same disjoint dimensions for commercial rates and evidence.
CREATE DOMAIN ai.meter_metric AS text CHECK (
 VALUE IN ('input','cached_input','output','cache_write','long.input','long.cached_input','long.cache_write','long.output','off_peak.input','off_peak.cached_input','off_peak.output','image.reference')
 OR VALUE ~ '^image[.](output|layer)[.](0|[1-9][0-9]{0,9})$'
 OR VALUE ~ '^video[.](output|reference)[.](480p|720p|1080p|4k)$');
-- Reference lines are a read projection. The approved copies below remain
-- independent of the mutable provider picker and its current price display.
CREATE VIEW catalog.reference_item AS
 SELECT t.id AS reference_id,line.metric::ai.meter_metric AS metric,1000000::bigint AS unit_quantity,line.rate AS rate
 FROM catalog.reference_tariff t CROSS JOIN LATERAL
 (VALUES ('input',t.input_rate),('cached_input',t.cached_rate),('output',t.output_rate)) line(metric,rate)
 WHERE t.service_tier IN ('standard','deepseek_cn_through_2027')
 UNION ALL
 SELECT t.id,((CASE WHEN tier.n=1 THEN '' ELSE 'long.' END)||line.metric)::ai.meter_metric,1000000,line.rate::numeric
 FROM catalog.reference_tariff t CROSS JOIN LATERAL jsonb_array_elements(t.text_tiers) WITH ORDINALITY tier(item,n)
 CROSS JOIN LATERAL (VALUES ('input',tier.item->>'input'),('cached_input',tier.item->>'cache_read'),
   ('cache_write',tier.item->>'cache_write'),('output',tier.item->>'output')) line(metric,rate)
 WHERE t.service_tier='standard_context'
 UNION ALL
 SELECT t.id,('off_peak.'||line.metric)::ai.meter_metric,1000000,line.rate
 FROM catalog.reference_tariff t JOIN catalog.reference_tariff o ON
 (o.upstream_revision_id,o.currency,o.source_id)=(t.upstream_revision_id,t.currency,t.source_id)
 CROSS JOIN LATERAL (VALUES ('input',o.input_rate),('cached_input',o.cached_rate),('output',o.output_rate)) line(metric,rate)
 WHERE t.service_tier='deepseek_cn_through_2027' AND o.service_tier='off_peak'
 UNION ALL
 SELECT reference_id,'image.reference'::ai.meter_metric,1,(image_tariff#>>'{image,reference_unit_price}')::numeric
 FROM catalog.media_profile WHERE image_tariff->>'meter'='ark_image_pixels_v1'
 UNION ALL
 SELECT reference_id,line.metric::ai.meter_metric,1000000,line.rate::numeric
 FROM catalog.media_profile CROSS JOIN LATERAL
 (VALUES ('input',image_tariff->>'unit_price'),('output',image_tariff->>'output_token_price')) line(metric,rate)
 WHERE image_tariff->>'meter'='image_tokens_v1'
 UNION ALL
 SELECT p.reference_id,('image.' || group_rate.name || '.' || (item->>'max_pixels'))::ai.meter_metric,1,(item->>'unit_price')::numeric
 FROM catalog.media_profile p CROSS JOIN LATERAL
 (VALUES ('output',p.image_tariff#>'{image,tiers}'),('layer',p.image_tariff#>'{image,layer_tiers}')) group_rate(name,tiers)
 CROSS JOIN LATERAL jsonb_array_elements(group_rate.tiers) AS item
 UNION ALL
 SELECT p.reference_id,('video.' || line.name || '.' || res.key)::ai.meter_metric,1000000,line.rate::numeric
 FROM catalog.media_profile p CROSS JOIN LATERAL jsonb_each(p.video_estimate->'resolutions') res
 CROSS JOIN LATERAL (VALUES ('output',res.value->>'cny_per_million_without_video'),
    ('reference',res.value->>'cny_per_million_with_video')) line(name,rate);
GRANT SELECT ON catalog.reference_item TO glowloom_app,glowloom_execution;
CREATE TABLE ai.tariff_item (
 tariff_version_id uuid NOT NULL REFERENCES ai.tariff_version,
 metric ai.meter_metric NOT NULL,
 unit_quantity bigint NOT NULL DEFAULT 1000000 CHECK(unit_quantity=CASE WHEN metric LIKE 'image.%' THEN 1 ELSE 1000000 END),
 rate numeric NOT NULL CHECK((rate>0 OR (metric='image.reference' AND rate=0)) AND rate<100000000 AND scale(rate)<=24),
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
ALTER TABLE ai.logical_model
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
 request_id uuid PRIMARY KEY REFERENCES ai.request, org_id uuid NOT NULL, release_id uuid, max_credits bigint NOT NULL CHECK(max_credits>=0),
 input_bound bigint, output_limit bigint, estimated_micros bigint,
 estimate_credits bigint, estimated_video_tokens bigint,
 uses_tools boolean NOT NULL DEFAULT false CHECK (NOT uses_tools OR estimate_credits IS NULL),
 CHECK (CASE WHEN estimate_credits IS NULL THEN
   num_nonnulls(input_bound,output_limit,estimated_micros)=3 AND input_bound>0 AND output_limit>0 AND estimated_micros>=0
   AND estimated_video_tokens IS NULL AND (release_id IS NULL OR (max_credits>0 AND estimated_micros>0))
 ELSE release_id IS NOT NULL AND num_nonnulls(input_bound,output_limit,estimated_micros)=0
   AND estimate_credits>0 AND max_credits>=estimate_credits AND coalesce(estimated_video_tokens,1)>0 END),
 FOREIGN KEY(request_id,release_id) REFERENCES ai.request(id,release_id)
);
CREATE TABLE ai.usage_fact (
 attempt_id uuid NOT NULL REFERENCES ai.attempt, metric ai.meter_metric NOT NULL,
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
 'catalog.text_profile','catalog.media_profile','catalog.reference_tariff','ai.mode_spec','ai.route_verification',
 'ai.tariff_version','ai.tariff_item','ai.model_release','ai.quote_snapshot','ai.usage_fact','ai.charge_line']
 LOOP
   EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact()',fact);
 END LOOP;
END $immutable$;
GRANT USAGE ON SCHEMA catalog TO glowloom_execution;
GRANT SELECT ON catalog.source_evidence,catalog.upstream_model,catalog.upstream_revision,catalog.text_profile,catalog.media_profile,
 catalog.reference_tariff,ai.mode_spec,ai.route_verification,ai.tariff_version,ai.tariff_item TO glowloom_app,glowloom_execution;
GRANT SELECT,INSERT ON ai.model_release,ai.quote_snapshot,ai.usage_fact,ai.charge_line TO glowloom_app,glowloom_execution;

-- Read-only compatibility for the existing operator log. No second write and
-- no prompt, response body, endpoint, secret or raw SDK metadata in the views.
CREATE VIEW ai.gateway_request_history AS
 SELECT id,created_at,model_code,capability,origin,stream,state,charged_credits,error_code,error_message,total_latency_ms
 FROM ai.gateway_request
 UNION ALL
 SELECT r.id,r.created_at,r.contract->>'name',CASE WHEN r.contract->>'protocol'='media' THEN split_part(r.contract->>'capability','.',1) ELSE 'chat' END,r.origin,r.stream,r.state,h.charged,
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
        coalesce(a.receipt->>'supplier_model',v.upstream_id),route.protocol,coalesce(a.receipt->>'upstream_id',''),coalesce(p.task_id,''),
        CASE WHEN a.receipt->>'delivery_failed'='true' THEN 'failed'
             WHEN a.state='received' AND a.receipt->>'purchase_pending'='true' AND e.request_id IS NULL THEN 'unknown'
             WHEN a.state='received' THEN 'succeeded' WHEN a.state='not_sent' THEN 'failed_pre_send' ELSE a.state END,
        CASE a.state WHEN 'unknown' THEN 'ai_result_unknown' WHEN 'not_sent' THEN 'not_sent' ELSE '' END,'',
        greatest(0,extract(epoch FROM a.received_at-a.started_at)*1000)::bigint,0,
        CASE WHEN e.evidence->>'not_charged'='true' THEN '{"source":"not_charged"}'::jsonb
        WHEN a.receipt IS NULL THEN '{}'::jsonb
        WHEN route.protocol IN ('ark_image','ark_video') THEN jsonb_build_object('source',CASE WHEN e.request_id IS NOT NULL THEN 'reconciliation' WHEN a.receipt->>'purchase_pending'='true' THEN 'missing' ELSE 'provider_usage' END,
          'metrics',coalesce((SELECT jsonb_object_agg(metric,quantity) FROM ai.usage_fact WHERE attempt_id=a.id),'{}'::jsonb))
        ELSE jsonb_build_object(
         'input_tokens',a.receipt#>'{usage,input}','cached_input_tokens',a.receipt#>'{usage,cache_read}',
         'output_tokens',a.receipt#>'{usage,output}',
         'total_tokens',(a.receipt#>>'{usage,input}')::bigint+(a.receipt#>>'{usage,output}')::bigint,
         'source',CASE WHEN a.receipt->>'agent_attempt_id' IS NULL THEN 'reconciliation' ELSE 'provider_usage' END
        ) END,
        coalesce((e.evidence->>'purchase_micros')::bigint,(a.receipt->>'purchase_micros')::bigint,0),a.started_at,a.received_at
 FROM ai.attempt a JOIN ai.model_release l ON l.id=a.release_id
 JOIN ai.route_verification v ON v.id=l.verification_id JOIN ai.channel ch ON ch.id=v.channel_id
 JOIN ai.logical_model_route route ON route.id=l.route_id LEFT JOIN ai.pending p ON p.attempt_id=a.id
 LEFT JOIN ai.reconciliation e ON e.attempt_id=a.id AND e.request_id=a.request_id;
GRANT SELECT ON ai.gateway_request_history,ai.gateway_attempt_history TO glowloom_app,glowloom_execution;
-- The management projection exposes candidates even when their model is
-- paused. This narrower view only matches a reviewed official text profile.
-- A single credential is pinned at review time (weight, then stable order).
CREATE VIEW ai.direct_text_candidate AS
 SELECT m.id AS model_id,m.active_revision_id AS revision_id,m.current_release_id,m.enabled AS model_enabled,
        r.id AS route_id,r.channel_id,ch.base_url,r.upstream_model_id AS upstream_id,
        c.id AS credential_id,c.key_fingerprint,c.key_id,coalesce(nullif(c.quota_group,''),c.id::text) AS quota_group,
        c.max_concurrency,c.rpm_limit,m.updated_at AS model_changed,r.updated_at AS route_changed,
        ch.updated_at AS channel_changed,c.updated_at AS credential_changed,
        ref.upstream_revision_id,ref.reference_id,ref.service_tier,ref.snapshot_key,ref.source_url,ref.observed_at,
        ref.currency,ref.driver,ref.context_tokens,ref.max_output_tokens,ref.supports_stream,ref.valid_until
 FROM ai.logical_model m
 JOIN ai.logical_model_route r ON r.revision_id=m.active_revision_id AND r.enabled AND NOT r.upstream_delisted
 JOIN ai.channel ch ON ch.id=r.channel_id AND ch.enabled AND ch.deleted_at IS NULL
 JOIN LATERAL (
   SELECT * FROM ai.channel_credential WHERE channel_id=ch.id AND state='active'
   ORDER BY weight DESC,created_at,id LIMIT 1
 ) c ON true
 JOIN LATERAL (
   SELECT v.id AS upstream_revision_id,t.id AS reference_id,t.service_tier,v.snapshot_key,s.url AS source_url,
          s.observed_at,p.context_tokens,p.max_output_tokens,p.supports_stream,
          t.currency,CASE WHEN u.provider='openai' THEN 'openai_chat_text_v1' ELSE 'deepseek_chat_text_v1' END AS driver,
          CASE WHEN t.service_tier='standard_context' THEN coalesce(v.retire_at,timestamptz '9999-12-31 00:00:00+00') WHEN u.provider='openai' THEN v.retire_at ELSE least(v.retire_at,timestamptz '2028-01-01 00:00:00+08') END AS valid_until
   FROM catalog.upstream_model u
   JOIN catalog.upstream_revision v ON v.upstream_model_id=u.id
   JOIN catalog.source_evidence d ON d.id=v.source_id
   JOIN catalog.text_profile p ON p.upstream_revision_id=v.id
   JOIN catalog.reference_tariff t ON t.upstream_revision_id=v.id AND (
    (u.provider='deepseek' AND u.region='cn' AND t.service_tier='deepseek_cn_through_2027' AND t.currency='CNY')
    OR (u.provider='openai' AND u.region='global' AND ((v.retire_at IS NOT NULL AND t.service_tier='standard') OR t.service_tier='standard_context') AND t.currency='USD'))
   JOIN catalog.source_evidence s ON s.id=t.source_id AND s.kind='tariff'
   WHERE u.provider=ch.preset_id AND u.protocol=r.protocol
     AND u.base_url=ch.base_url AND u.upstream_id=r.upstream_model_id
   ORDER BY d.observed_at DESC,s.observed_at DESC,v.id,t.id LIMIT 1
 ) ref ON ref.valid_until>clock_timestamp()
 WHERE m.capability='chat' AND m.archived_at IS NULL AND r.protocol='openai_chat' AND r.variants_json='[]'
   AND ch.api_format='openai' AND ((ch.preset_id='deepseek' AND ch.base_url='https://api.deepseek.com/v1')
    OR (ch.preset_id='openai' AND ch.base_url='https://api.openai.com/v1'))
   AND ch.headers_json='{}' AND NOT (ch.retired_models_json @> jsonb_build_array(r.upstream_model_id));
GRANT SELECT ON ai.direct_text_candidate TO glowloom_app,glowloom_execution;

CREATE VIEW ai.direct_media_candidate AS
 SELECT m.id AS model_id,m.active_revision_id AS revision_id,m.current_release_id,m.enabled AS model_enabled,
        r.id AS route_id,r.channel_id,ch.base_url,r.upstream_model_id AS upstream_id,
        c.id AS credential_id,c.key_fingerprint,c.key_id,coalesce(nullif(c.quota_group,''),c.id::text) AS quota_group,
        c.max_concurrency,c.rpm_limit,m.updated_at AS model_changed,r.updated_at AS route_changed,
        ch.updated_at AS channel_changed,c.updated_at AS credential_changed,
        ref.upstream_revision_id,ref.reference_id,ref.snapshot_key,ref.source_url,ref.observed_at,
        ref.currency,ref.valid_until,m.capability AS mode,ref.approved_modes
 FROM ai.logical_model m
 JOIN ai.logical_model_route r ON r.revision_id=m.active_revision_id AND r.enabled AND NOT r.upstream_delisted
 JOIN ai.channel ch ON ch.id=r.channel_id AND ch.enabled AND ch.deleted_at IS NULL
 JOIN LATERAL (
   SELECT * FROM ai.channel_credential WHERE channel_id=ch.id AND state='active'
   ORDER BY weight DESC,created_at,id LIMIT 1
 ) c ON true

 JOIN LATERAL (
   SELECT v.id AS upstream_revision_id,t.currency,t.id AS reference_id,v.snapshot_key,s.url AS source_url,s.observed_at,
          coalesce(v.retire_at,timestamptz '9999-12-31 00:00:00+00') AS valid_until,
          ARRAY(SELECT jsonb_array_elements_text(mp.payload->'modes')) AS approved_modes
   FROM catalog.upstream_model u JOIN catalog.upstream_revision v ON v.upstream_model_id=u.id
   JOIN catalog.media_profile p ON p.upstream_revision_id=v.id
   JOIN catalog.model_preset mp USING(preset_version_id,model_key)
   JOIN catalog.reference_tariff t ON t.id=p.reference_id AND t.service_tier='media'
   JOIN catalog.source_evidence s ON s.id=t.source_id AND s.kind='tariff'
   WHERE u.provider=ch.preset_id AND NOT u.is_alias AND (
    (u.provider='volcengine_ark' AND u.region='cn-beijing' AND t.currency='CNY' AND r.protocol='ark_'||m.capability
      AND ch.api_format='volcengine_ark' AND ch.base_url='https://ark.cn-beijing.volces.com/api/v3')
    OR (u.provider='openai' AND u.region='global' AND t.currency='USD' AND r.protocol='openai_image' AND m.capability='image'
      AND ch.api_format='openai' AND ch.base_url='https://api.openai.com/v1'))
     AND u.protocol=r.protocol AND u.base_url=ch.base_url AND u.upstream_id=r.upstream_model_id
     AND v.response_model=u.upstream_id AND mp.payload->>'lifecycle'='active'
   ORDER BY s.observed_at DESC,v.id LIMIT 1
 ) ref ON ref.valid_until>clock_timestamp()
 WHERE m.capability IN ('image','video') AND m.archived_at IS NULL AND r.variants_json='[]'
   AND ch.headers_json='{}' AND NOT (ch.retired_models_json @> jsonb_build_array(r.upstream_model_id));
GRANT SELECT ON ai.direct_media_candidate TO glowloom_app,glowloom_execution;

-- No direct review-table INSERT grant. The caller authenticates the operator
-- and verifies the live model listing before entering the publication transaction.
-- The only writable commercial input is the approved sales multiplier.
CREATE FUNCTION ai.review_direct_route(p_actor uuid,p_session uuid,p_route uuid,p_credential uuid,p_reference uuid,
 p_multiplier numeric,p_proof text,p_confirmation text,p_media boolean,p_fx numeric)
RETURNS TABLE(verification_id uuid,purchase_version_id uuid,sale_version_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $review$
DECLARE
 candidate record;
 cur text := 'CNY';
 spec uuid;
 version bigint;
 stamp timestamptz := clock_timestamp();
 approval text := (CASE WHEN p_media THEN 'direct-media:' ELSE 'direct-text:' END)||p_confirmation;
BEGIN
 IF p_multiplier IS NULL OR NOT (p_multiplier>0 AND p_multiplier<=1000000 AND scale(p_multiplier)<=6)
    OR p_proof IS NULL OR p_proof !~ '^[0-9a-f]{64}$'
    OR p_confirmation IS NULL OR p_confirmation !~ '^[0-9a-f]{64}$' THEN RETURN; END IF;
 PERFORM 1 FROM identity."user" u JOIN identity.user_session s ON s.account_id=u.id
 WHERE u.id=p_actor AND u.status='active' AND NOT u.is_delete AND u.platform_role='platform_admin'
 AND s.id=p_session AND s.revoked_at IS NULL AND s.absolute_expires_at>stamp FOR SHARE OF u,s;
 IF NOT FOUND THEN RETURN; END IF;
 IF p_media THEN

 SELECT * INTO candidate FROM ai.direct_media_candidate c
 WHERE c.route_id=p_route AND c.credential_id=p_credential AND c.reference_id=p_reference AND c.model_enabled;
 IF NOT FOUND THEN RETURN; END IF;
 INSERT INTO ai.mode_spec(id,revision_id,upstream_revision_id,mode,driver_version,supports_stream,approved_modes)
 VALUES(gen_random_uuid(),candidate.revision_id,candidate.upstream_revision_id,candidate.mode,
        CASE WHEN candidate.currency='USD' THEN 'image_tokens_v1' WHEN candidate.mode='image' THEN 'ark_image_pixels_v1' ELSE 'ark_video_tokens_v1' END,false,candidate.approved_modes)
 ON CONFLICT (revision_id,mode) DO NOTHING;
 SELECT id INTO spec FROM ai.mode_spec WHERE revision_id=candidate.revision_id AND mode=candidate.mode
   AND upstream_revision_id=candidate.upstream_revision_id AND approved_modes=candidate.approved_modes AND max_supplement_credits=0;
 ELSE
 SELECT * INTO candidate FROM ai.direct_text_candidate c
 WHERE c.route_id=p_route AND c.credential_id=p_credential AND c.reference_id=p_reference AND c.model_enabled;
 IF NOT FOUND THEN RETURN; END IF;
 INSERT INTO ai.mode_spec(id,revision_id,upstream_revision_id,mode,driver_version,max_input_tokens,max_output_tokens,supports_stream)
 VALUES(gen_random_uuid(),candidate.revision_id,candidate.upstream_revision_id,'chat',candidate.driver,
        candidate.context_tokens,candidate.max_output_tokens,candidate.supports_stream)
 ON CONFLICT (revision_id,mode) DO NOTHING;
 SELECT id INTO spec FROM ai.mode_spec WHERE revision_id=candidate.revision_id AND mode='chat'
   AND upstream_revision_id=candidate.upstream_revision_id AND driver_version=candidate.driver
   AND max_input_tokens=candidate.context_tokens AND max_output_tokens=candidate.max_output_tokens
   AND supports_stream=candidate.supports_stream AND NOT supports_pi_tools;
 END IF;
 IF NOT FOUND THEN RETURN; END IF;
 cur := candidate.currency;
 IF p_fx IS NULL OR NOT (p_fx>0 AND p_fx<=1000000 AND scale(p_fx)<=6) OR (cur='CNY' AND p_fx<>1) THEN RETURN; END IF;
 verification_id := gen_random_uuid();
 purchase_version_id := gen_random_uuid();
 sale_version_id := gen_random_uuid();
 INSERT INTO ai.route_verification(id,mode_spec_id,route_id,channel_id,credential_id,key_fingerprint,
    base_url,upstream_id,quota_group,evidence_ref,verified_at,expires_at)
 VALUES(verification_id,spec,p_route,candidate.channel_id,p_credential,candidate.key_fingerprint,
    candidate.base_url,candidate.upstream_id,candidate.quota_group,'models-list:'||p_proof,stamp,candidate.valid_until);
 SELECT coalesce(max(version_no),0)+1 INTO version FROM ai.tariff_version WHERE mode_spec_id=spec;
 INSERT INTO ai.tariff_version(id,side,mode_spec_id,verification_id,reference_id,version_no,valid_from,
    valid_until,currency,fx,multiplier,discount,approval_ref)
 VALUES(purchase_version_id,'purchase',NULL,verification_id,p_reference,version,stamp,candidate.valid_until,cur,p_fx,1,1,approval),
       (sale_version_id,'sale',spec,NULL,p_reference,version,stamp,candidate.valid_until,cur,p_fx,p_multiplier,1,approval);
 INSERT INTO ai.tariff_item(tariff_version_id,metric,unit_quantity,rate)
 SELECT v.id,i.metric,i.unit_quantity,i.rate FROM catalog.reference_item i
 CROSS JOIN (VALUES (purchase_version_id),(sale_version_id)) v(id) WHERE i.reference_id=p_reference;
 RETURN NEXT;
END $review$;
REVOKE ALL ON FUNCTION ai.review_direct_route(uuid,uuid,uuid,uuid,uuid,numeric,text,text,boolean,numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.review_direct_route(uuid,uuid,uuid,uuid,uuid,numeric,text,text,boolean,numeric) TO glowloom_app,glowloom_execution;
