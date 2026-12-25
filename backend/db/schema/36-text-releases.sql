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
 CHECK ((mode='chat' AND max_supplement_credits=0 AND (driver_version='openai_chat_text_v1' OR (driver_version IN ('deepseek_chat_text_v1','ark_deepseek_text_v1') AND NOT supports_pi_tools)) AND cardinality(approved_modes)=0
         AND max_input_tokens IS NOT NULL AND max_input_tokens>0 AND max_output_tokens IS NOT NULL AND max_output_tokens>0)
     OR ((mode,driver_version) IN (('image','ark_image_pixels_v1'),('image','image_tokens_v1'),('video','ark_video_tokens_v1'),('audio','ark_audio_duration_v1'))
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
 OR VALUE IN ('audio.generation','audio.video_dubbing','audio.translation','audio.separation')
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
 SELECT reference_id,('audio.'||line.key)::ai.meter_metric,60000,line.value::numeric
 FROM catalog.media_profile CROSS JOIN LATERAL jsonb_each_text(image_tariff->'ark_audio') line
 WHERE image_tariff->>'meter'='ark_audio_duration_v1'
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
 unit_quantity bigint NOT NULL DEFAULT 1000000 CHECK(unit_quantity=CASE WHEN metric LIKE 'image.%' THEN 1 WHEN metric LIKE 'audio.%' THEN 60000 ELSE 1000000 END),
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
          t.currency,CASE WHEN u.provider='deepseek' THEN 'deepseek_chat_text_v1' WHEN u.provider='volcengine_ark' AND u.region='cn-beijing' THEN 'ark_deepseek_text_v1' ELSE 'openai_chat_text_v1' END AS driver,
          CASE WHEN t.service_tier='standard_context' THEN coalesce(v.retire_at,timestamptz '9999-12-31 00:00:00+00')
               WHEN u.region='custom' THEN coalesce(v.retire_at,timestamptz '9999-12-31 00:00:00+00')
               WHEN u.provider='openai' THEN v.retire_at
               ELSE least(v.retire_at,timestamptz '2028-01-01 00:00:00+08') END AS valid_until
   FROM catalog.upstream_model u
   JOIN catalog.upstream_revision v ON v.upstream_model_id=u.id
   JOIN catalog.source_evidence d ON d.id=v.source_id
   JOIN catalog.text_profile p ON p.upstream_revision_id=v.id
   JOIN catalog.reference_tariff t ON t.upstream_revision_id=v.id AND (
    (u.provider='deepseek' AND u.region='cn' AND t.service_tier='deepseek_cn_through_2027' AND t.currency='CNY')
    OR (u.provider='volcengine_ark' AND u.region='cn-beijing' AND u.upstream_id='deepseek-v4-1-flash-261214'
        AND u.base_url='https://ark.cn-beijing.volces.com/api/v3' AND ch.api_format='volcengine_ark'
        AND t.service_tier='deepseek_cn_through_2027' AND t.currency='CNY' AND NOT u.is_alias)
    OR (u.provider='openai' AND u.region='global' AND ((v.retire_at IS NOT NULL AND t.service_tier='standard') OR t.service_tier='standard_context') AND t.currency='USD')
    OR (u.region='custom' AND t.service_tier='standard'))
   JOIN catalog.source_evidence s ON s.id=t.source_id AND s.kind='tariff'
   WHERE u.provider=ch.preset_id AND u.protocol=r.protocol
     AND u.base_url=ch.base_url AND u.upstream_id=r.upstream_model_id
   ORDER BY d.observed_at DESC,s.observed_at DESC,v.snapshot_key DESC,v.id,t.id LIMIT 1
 ) ref ON ref.valid_until>clock_timestamp()
 WHERE m.capability='chat' AND m.archived_at IS NULL AND r.protocol='openai_chat' AND r.variants_json='[]'
   AND ch.api_format IN ('openai','volcengine_ark')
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
      AND ch.api_format='openai' AND ch.base_url='https://api.openai.com/v1')
    OR u.region='custom')
     AND u.protocol=r.protocol AND u.base_url=ch.base_url AND u.upstream_id=r.upstream_model_id
     AND v.response_model=u.upstream_id AND mp.payload->>'lifecycle'='active'
   ORDER BY s.observed_at DESC,v.snapshot_key DESC,v.id LIMIT 1
 ) ref ON ref.valid_until>clock_timestamp()
 WHERE m.capability IN ('image','video','audio') AND m.archived_at IS NULL AND r.variants_json='[]'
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
        CASE WHEN candidate.currency='USD' THEN 'image_tokens_v1' WHEN candidate.mode='image' THEN 'ark_image_pixels_v1' WHEN candidate.mode='audio' THEN 'ark_audio_duration_v1' ELSE 'ark_video_tokens_v1' END,false,candidate.approved_modes)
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

-- Controlled admin entry point for registering model specs and pricing for
-- models not yet present in the built-in catalog seeds (or updating them).
CREATE FUNCTION ai.register_catalog_tariff(
 p_actor uuid, p_session uuid, p_route uuid, p_currency text, p_source_url text,
 p_input_rate numeric, p_cached_rate numeric, p_output_rate numeric,
 p_context_tokens bigint, p_max_output_tokens bigint, p_supports_stream boolean,
 p_per_image_rate numeric,
 p_image_sizes text[], p_max_outputs integer,
 p_video_resolutions text[], p_min_duration integer, p_max_duration integer, p_video_rate numeric
) RETURNS TABLE(upstream_revision_id uuid, reference_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $catalog_entry$
DECLARE
 target record;
 stamp timestamptz := clock_timestamp();
 today date := (stamp AT TIME ZONE 'UTC')::date;
 snap text := 'custom-' || to_char(stamp AT TIME ZONE 'UTC', 'YYYYMMDDHH24MISSMS') || '-' || substr(gen_random_uuid()::text, 1, 6);
 model_ev uuid := gen_random_uuid();
 param_ev uuid := gen_random_uuid();
 tariff_ev uuid := gen_random_uuid();
 up_model uuid;
 up_rev uuid := gen_random_uuid();
 ref_id uuid := gen_random_uuid();
 v_source text;
 v_preset_ver uuid;
 v_model_key text;
 v_ordinal integer;
 v_payload jsonb;
 v_tariff jsonb;
 v_video_est jsonb;
 v_video_def jsonb;
 v_res_obj jsonb;
 v_sizes jsonb;
 v_res_list text[];
 v_res text;
 v_max_out integer := greatest(1, least(coalesce(p_max_outputs, 1), 8));
 v_min_dur integer := greatest(1, least(coalesce(p_min_duration, 4), 30));
 v_max_dur integer;
 v_region text;
BEGIN
 IF p_currency IS NULL OR p_currency NOT IN ('USD','CNY') THEN
  RETURN;
 END IF;
 PERFORM 1 FROM identity."user" u JOIN identity.user_session s ON s.account_id=u.id
 WHERE u.id=p_actor AND u.status='active' AND NOT u.is_delete AND u.platform_role='platform_admin'
 AND s.id=p_session AND s.revoked_at IS NULL AND s.absolute_expires_at>stamp FOR SHARE OF u,s;
 IF NOT FOUND THEN RETURN; END IF;

 SELECT m.id AS model_id, m.name AS model_name, m.capability,
        r.id AS route_id, r.protocol, r.upstream_model_id,
        ch.preset_id, ch.api_format, ch.base_url
 INTO target
 FROM ai.logical_model m
 JOIN ai.logical_model_route r ON r.revision_id=m.active_revision_id
 JOIN ai.channel ch ON ch.id=r.channel_id
 WHERE r.id=p_route AND m.archived_at IS NULL AND ch.deleted_at IS NULL;
 IF NOT FOUND OR target.base_url NOT LIKE 'https://%' THEN RETURN; END IF;

 v_source := coalesce(nullif(btrim(p_source_url), ''), target.base_url);
 IF v_source NOT LIKE 'https://%' THEN RETURN; END IF;

 IF target.capability='chat' AND target.protocol='openai_chat' THEN
  IF p_input_rate IS NULL OR p_cached_rate IS NULL OR p_output_rate IS NULL
     OR p_input_rate<=0 OR p_cached_rate<=0 OR p_output_rate<=0
     OR greatest(p_input_rate,p_cached_rate,p_output_rate)>=100000000
     OR p_context_tokens IS NULL OR p_context_tokens<=0
     OR p_max_output_tokens IS NULL OR p_max_output_tokens<1 OR p_max_output_tokens>p_context_tokens THEN
   RETURN;
  END IF;
  INSERT INTO catalog.source_evidence(id,kind,url,observed_at,locator) VALUES
   (model_ev,'model',v_source,today,'admin-custom:'||target.upstream_model_id||':'||snap),
   (param_ev,'parameters',v_source,today,'admin-custom:'||target.upstream_model_id||':'||snap),
   (tariff_ev,'tariff',v_source,today,'admin-custom:'||target.upstream_model_id||':'||snap);
  SELECT id INTO up_model FROM catalog.upstream_model
  WHERE provider=target.preset_id AND protocol=target.protocol
    AND base_url=target.base_url AND region='custom' AND upstream_id=target.upstream_model_id;
  IF up_model IS NULL THEN
   up_model := gen_random_uuid();
   INSERT INTO catalog.upstream_model(id,provider,protocol,region,upstream_id,display_name,base_url,is_alias)
   VALUES(up_model,target.preset_id,target.protocol,'custom',target.upstream_model_id,
          coalesce(nullif(btrim(target.model_name),''),target.upstream_model_id),target.base_url,false);
  END IF;
  INSERT INTO catalog.upstream_revision(id,upstream_model_id,snapshot_key,source_id,response_model)
  VALUES(up_rev,up_model,snap,model_ev,target.upstream_model_id);
  INSERT INTO catalog.text_profile(upstream_revision_id,context_tokens,max_output_tokens,supports_stream,
   supports_tools,supports_images,parameter_source_id,temperature_min,temperature_max,top_p_min,top_p_max,max_stop_sequences)
  VALUES(up_rev,p_context_tokens,p_max_output_tokens,coalesce(p_supports_stream,true),false,false,param_ev,0,2,0,1,4);
  INSERT INTO catalog.reference_tariff(id,upstream_revision_id,source_id,service_tier,currency,input_rate,cached_rate,output_rate)
  VALUES(ref_id,up_rev,tariff_ev,'standard',p_currency,p_input_rate,p_cached_rate,p_output_rate);
  upstream_revision_id := up_rev;
  reference_id := ref_id;
  RETURN NEXT;
  RETURN;
 END IF;

 IF target.capability='image' THEN
  IF p_per_image_rate IS NOT NULL AND p_per_image_rate>0 AND p_per_image_rate<100000000 THEN
   v_tariff := jsonb_build_object(
    'meter','ark_image_pixels_v1',
    'image',jsonb_build_object(
     'free_reference_images',0,
     'reference_unit_price','0',
     'tiers',jsonb_build_array(jsonb_build_object('max_pixels',0,'unit_price',p_per_image_rate::text))
    )
   );
  ELSIF p_input_rate IS NOT NULL AND p_output_rate IS NOT NULL
        AND p_input_rate>0 AND p_output_rate>0 AND greatest(p_input_rate,p_output_rate)<100000000 THEN
   v_tariff := jsonb_build_object(
    'meter','image_tokens_v1',
    'unit_price',p_input_rate::text,
    'unit_size',1000000,
    'output_token_price',p_output_rate::text
   );
  ELSE
   RETURN;
  END IF;

  SELECT id INTO v_preset_ver FROM catalog.provider_preset_version
  WHERE payload->'config'->>'base_url'=target.base_url
  ORDER BY id LIMIT 1;
  IF v_preset_ver IS NULL THEN
   v_preset_ver := CASE WHEN target.preset_id='volcengine_ark'
    THEN '6da07a14-0000-4000-8000-000000000001'::uuid
    ELSE '6da07a11-0000-4000-8000-000000000009'::uuid END;
  END IF;
  v_region := 'custom';
  IF p_image_sizes IS NOT NULL AND cardinality(p_image_sizes)>0 THEN
   v_sizes := to_jsonb(p_image_sizes);
  ELSE
   v_sizes := '["1024x1024","1536x1024","1024x1536"]'::jsonb;
  END IF;

  INSERT INTO catalog.source_evidence(id,kind,url,observed_at,locator) VALUES
   (model_ev,'model',v_source,today,'admin-custom:'||target.upstream_model_id||':'||snap),
   (param_ev,'parameters',v_source,today,'admin-custom:'||target.upstream_model_id||':'||snap),
   (tariff_ev,'tariff',v_source,today,'admin-custom:'||target.upstream_model_id||':'||snap);

  SELECT id INTO up_model FROM catalog.upstream_model
  WHERE provider=target.preset_id AND protocol=target.protocol
    AND base_url=target.base_url AND region=v_region AND upstream_id=target.upstream_model_id;
  IF up_model IS NULL THEN
   up_model := gen_random_uuid();
   INSERT INTO catalog.upstream_model(id,provider,protocol,region,upstream_id,display_name,base_url,is_alias)
   VALUES(up_model,target.preset_id,target.protocol,v_region,target.upstream_model_id,
          coalesce(nullif(btrim(target.model_name),''),target.upstream_model_id),target.base_url,false);
  END IF;

  SELECT model_key INTO v_model_key FROM catalog.model_preset
  WHERE preset_version_id=v_preset_ver
    AND payload->>'adapter_key'=target.preset_id
    AND payload->>'provider_model_id'=target.upstream_model_id
    AND payload->>'capability'='image.generate'
  LIMIT 1;
  IF v_model_key IS NULL THEN
   v_model_key := 'custom-' || substr(md5(v_preset_ver::text || ':' || target.upstream_model_id), 1, 16);
   SELECT coalesce(max(ordinal), 0) + 1 INTO v_ordinal FROM catalog.model_preset WHERE preset_version_id=v_preset_ver;
   v_payload := jsonb_build_object(
    'key', v_model_key,
    'adapter_key', target.preset_id,
    'capability', 'image.generate',
    'display_name', coalesce(nullif(btrim(target.model_name),''),target.upstream_model_id),
    'provider_model_id', target.upstream_model_id,
    'lifecycle', 'active',
    'modes', jsonb_build_array('text2image'),
    'max_outputs', v_max_out,
    'requires_model_selection', false,
    'source_url', v_source,
    'reviewed_at', to_char(today, 'YYYY-MM-DD'),
    'metering_strategy', CASE WHEN v_tariff->>'meter'='image_tokens_v1' THEN 'image_token_buckets_v1' ELSE 'image_pixels_v1' END,
    'execution', jsonb_build_object(
     'expected_max_ms', 120000,
     'supports_query', false,
     'limits', jsonb_build_object('max_outputs', v_max_out),
     'param_schema', CASE WHEN v_tariff->>'meter'='image_tokens_v1' THEN
       jsonb_build_array(
        jsonb_build_object('field','size','label','图像尺寸','component','select','type','string','default',v_sizes->>0,'enum',v_sizes),
        jsonb_build_object('field','quality','label','画质','component','select','type','string','default','medium','enum',jsonb_build_array('low','medium','high'))
       )
     ELSE
       jsonb_build_array(
        jsonb_build_object('field','size','label','图像尺寸','component','select','type','string','default',v_sizes->>0,'enum',v_sizes)
       )
     END
    )
   );
   INSERT INTO catalog.model_preset(preset_version_id,model_key,ordinal,payload,content_hash)
   VALUES(v_preset_ver,v_model_key,v_ordinal,v_payload,encode(sha256(convert_to(v_payload::text,'UTF8')),'hex'));
  END IF;

  INSERT INTO catalog.upstream_revision(id,upstream_model_id,snapshot_key,source_id,response_model)
  VALUES(up_rev,up_model,snap,model_ev,target.upstream_model_id);
  INSERT INTO catalog.reference_tariff(id,upstream_revision_id,source_id,service_tier,currency)
  VALUES(ref_id,up_rev,tariff_ev,'media',p_currency);
  INSERT INTO catalog.media_profile(upstream_revision_id,preset_version_id,model_key,parameter_source_id,reference_id,image_tariff)
  VALUES(up_rev,v_preset_ver,v_model_key,param_ev,ref_id,v_tariff);
  upstream_revision_id := up_rev;
  reference_id := ref_id;
  RETURN NEXT;
  RETURN;
 END IF;

 IF target.capability='video' THEN
  IF p_video_rate IS NULL OR p_video_rate<=0 OR p_video_rate>=100000000 THEN
   RETURN;
  END IF;
  v_max_dur := greatest(v_min_dur, least(coalesce(p_max_duration, 12), 30));
  v_res_list := ARRAY(
   SELECT DISTINCT x FROM unnest(coalesce(p_video_resolutions, ARRAY['720p','1080p'])) AS x
   WHERE x IN ('480p','720p','1080p','4k')
  );
  IF cardinality(v_res_list)=0 THEN
   v_res_list := ARRAY['720p'];
  END IF;

  SELECT jsonb_object_agg(r, jsonb_build_object(
   'cny_per_million_without_video', p_video_rate::text,
   'cny_per_million_with_video', p_video_rate::text,
   'geometries', CASE r
    WHEN '480p' THEN '{"16:9":{"width":854,"height":480},"9:16":{"width":480,"height":854},"4:3":{"width":640,"height":480},"3:4":{"width":480,"height":640},"1:1":{"width":640,"height":640},"21:9":{"width":960,"height":416}}'::jsonb
    WHEN '720p' THEN '{"16:9":{"width":1280,"height":720},"9:16":{"width":720,"height":1280},"4:3":{"width":960,"height":720},"3:4":{"width":720,"height":960},"1:1":{"width":960,"height":960},"21:9":{"width":1440,"height":624}}'::jsonb
    WHEN '1080p' THEN '{"16:9":{"width":1920,"height":1080},"9:16":{"width":1080,"height":1920},"4:3":{"width":1440,"height":1080},"3:4":{"width":1080,"height":1440},"1:1":{"width":1440,"height":1440},"21:9":{"width":2160,"height":928}}'::jsonb
    ELSE '{"16:9":{"width":3840,"height":2160},"9:16":{"width":2160,"height":3840},"4:3":{"width":2880,"height":2160},"3:4":{"width":2160,"height":2880},"1:1":{"width":2880,"height":2880},"21:9":{"width":4320,"height":1856}}'::jsonb
   END
  )) INTO v_res_obj FROM unnest(v_res_list) AS r;

  v_res := CASE WHEN '720p' = ANY(v_res_list) THEN '720p' ELSE v_res_list[1] END;
  v_video_est := jsonb_build_object(
   'frames_per_second', 24,
   'pixels_per_token', 1024,
   'min_reference_seconds', 0,
   'max_reference_seconds', 0,
   'min_output_seconds', v_min_dur,
   'max_output_seconds', v_max_dur,
   'resolutions', v_res_obj
  );
  v_video_def := jsonb_build_object(
   'resolution', v_res,
   'ratio', '16:9',
   'test_duration_seconds', greatest(v_min_dur, least(5, v_max_dur)),
   'test_prompt', '固定机位，窗边的白色陶瓷杯冒着蒸汽，背景虚化，自然日光。',
   'concurrency', 2,
   'rpm', 30
  );

  SELECT id INTO v_preset_ver FROM catalog.provider_preset_version
  WHERE payload->'config'->>'base_url'=target.base_url
  ORDER BY id LIMIT 1;
  IF v_preset_ver IS NULL THEN
   v_preset_ver := '6da07a14-0000-4000-8000-000000000001'::uuid;
  END IF;
  v_region := 'custom';

  INSERT INTO catalog.source_evidence(id,kind,url,observed_at,locator) VALUES
   (model_ev,'model',v_source,today,'admin-custom:'||target.upstream_model_id||':'||snap),
   (param_ev,'parameters',v_source,today,'admin-custom:'||target.upstream_model_id||':'||snap),
   (tariff_ev,'tariff',v_source,today,'admin-custom:'||target.upstream_model_id||':'||snap);

  SELECT id INTO up_model FROM catalog.upstream_model
  WHERE provider=target.preset_id AND protocol=target.protocol
    AND base_url=target.base_url AND region=v_region AND upstream_id=target.upstream_model_id;
  IF up_model IS NULL THEN
   up_model := gen_random_uuid();
   INSERT INTO catalog.upstream_model(id,provider,protocol,region,upstream_id,display_name,base_url,is_alias)
   VALUES(up_model,target.preset_id,target.protocol,v_region,target.upstream_model_id,
          coalesce(nullif(btrim(target.model_name),''),target.upstream_model_id),target.base_url,false);
  END IF;

  SELECT model_key INTO v_model_key FROM catalog.model_preset
  WHERE preset_version_id=v_preset_ver
    AND payload->>'adapter_key'=target.preset_id
    AND payload->>'provider_model_id'=target.upstream_model_id
    AND payload->>'capability'='video.generate'
  LIMIT 1;
  IF v_model_key IS NULL THEN
   v_model_key := 'custom-' || substr(md5(v_preset_ver::text || ':' || target.upstream_model_id), 1, 16);
   SELECT coalesce(max(ordinal), 0) + 1 INTO v_ordinal FROM catalog.model_preset WHERE preset_version_id=v_preset_ver;
   v_payload := jsonb_build_object(
    'key', v_model_key,
    'adapter_key', target.preset_id,
    'capability', 'video.generate',
    'display_name', coalesce(nullif(btrim(target.model_name),''),target.upstream_model_id),
    'provider_model_id', target.upstream_model_id,
    'lifecycle', 'active',
    'modes', jsonb_build_array('text2video','image2video'),
    'max_outputs', 1,
    'requires_model_selection', false,
    'source_url', v_source,
    'reviewed_at', to_char(today, 'YYYY-MM-DD'),
    'metering_strategy', 'seedance_video_tokens_v1',
    'execution', jsonb_build_object(
     'expected_max_ms', 300000,
     'supports_query', true,
     'limits', jsonb_build_object('max_outputs', 1),
     'param_schema', jsonb_build_array(
      jsonb_build_object('field','resolution','label','分辨率','component','select','type','string','default',v_res,'enum',to_jsonb(v_res_list)),
      jsonb_build_object('field','ratio','label','宽高比','component','select','type','string','default','16:9','enum',jsonb_build_array('16:9','9:16','4:3','3:4','1:1','21:9')),
      jsonb_build_object('field','duration','label','时长（秒）','component','input','type','integer','default',greatest(v_min_dur, least(5, v_max_dur)),'min',v_min_dur,'max',v_max_dur)
     )
    )
   );
   INSERT INTO catalog.model_preset(preset_version_id,model_key,ordinal,payload,content_hash)
   VALUES(v_preset_ver,v_model_key,v_ordinal,v_payload,encode(sha256(convert_to(v_payload::text,'UTF8')),'hex'));
  END IF;

  INSERT INTO catalog.upstream_revision(id,upstream_model_id,snapshot_key,source_id,response_model)
  VALUES(up_rev,up_model,snap,model_ev,target.upstream_model_id);
  INSERT INTO catalog.reference_tariff(id,upstream_revision_id,source_id,service_tier,currency)
  VALUES(ref_id,up_rev,tariff_ev,'media',p_currency);
  INSERT INTO catalog.media_profile(upstream_revision_id,preset_version_id,model_key,parameter_source_id,reference_id,video_estimate,video_defaults)
  VALUES(up_rev,v_preset_ver,v_model_key,param_ev,ref_id,v_video_est,v_video_def);
  upstream_revision_id := up_rev;
  reference_id := ref_id;
  RETURN NEXT;
  RETURN;
 END IF;
END $catalog_entry$;
REVOKE ALL ON FUNCTION ai.register_catalog_tariff(uuid,uuid,uuid,text,text,numeric,numeric,numeric,bigint,bigint,boolean,numeric,text[],integer,text[],integer,integer,numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.register_catalog_tariff(uuid,uuid,uuid,text,text,numeric,numeric,numeric,bigint,bigint,boolean,numeric,text[],integer,text[],integer,integer,numeric) TO glowloom_app,glowloom_execution;

-- Import only reviewed shapes. The scheduler cannot approve a purchase or publish.
CREATE FUNCTION catalog.import_official_tariff(provider_key text, model_key_in text, source_url text, prices jsonb)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
 u catalog.upstream_model;
 v catalog.upstream_revision;
 t catalog.reference_tariff;
 m catalog.media_profile;
 p catalog.text_profile;
 old_rates jsonb;
 old_revision uuid;
 image_inputs jsonb;
 previous uuid;
 evidence uuid := gen_random_uuid();
 k text;
 item record;
 path text[];
BEGIN
 IF prices IS NULL OR jsonb_typeof(prices)<>'object' OR EXISTS (
    SELECT FROM jsonb_each_text(prices) x WHERE value IS NULL OR value !~ '^(0|[1-9][0-9]{0,6})([.][0-9]{1,9})?$'
    OR (value ~ '^0([.]0+)?$' AND key<>'image.reference')) THEN RAISE EXCEPTION 'invalid official rates'; END IF;
 SELECT * INTO STRICT u FROM catalog.upstream_model a WHERE a.provider=provider_key AND
 ((provider_key='volcengine_ark' AND region='cn-beijing' AND source_url='https://docs.volcengine.com/docs/ark/model-pricing'
   AND base_url='https://ark.cn-beijing.volces.com/api/v3'
   AND regexp_replace(upstream_id,'-([0-9]+)-([0-9]+)(-[a-z]+)?-[0-9]{6}$','-\1.\2\3')=model_key_in)
 OR (upstream_id=model_key_in AND
 ((provider_key='deepseek' AND region='cn' AND base_url='https://api.deepseek.com/v1' AND source_url='https://api-docs.deepseek.com/zh-cn/quick_start/pricing')
 OR (provider_key='openai' AND region='global' AND base_url='https://api.openai.com/v1' AND source_url='https://developers.openai.com/api/docs/pricing/'))))
 FOR UPDATE;
 SELECT r.* INTO STRICT v FROM catalog.upstream_revision r JOIN catalog.reference_tariff a ON a.upstream_revision_id=r.id
 JOIN catalog.source_evidence s ON s.id=a.source_id WHERE r.upstream_model_id=u.id AND a.service_tier<>'off_peak'
 ORDER BY s.observed_at DESC,r.snapshot_key DESC LIMIT 1;
 SELECT * INTO STRICT t FROM catalog.reference_tariff WHERE upstream_revision_id=v.id AND service_tier<>'off_peak';
 SELECT jsonb_object_agg(metric,rate) INTO old_rates FROM catalog.reference_item WHERE reference_id=t.id;
 -- Only text input and image output are executable in the text2image driver.
 -- Retain the other official dimensions for audit and change detection.
 IF provider_key='openai' AND t.service_tier='media' THEN
   SELECT * INTO STRICT m FROM catalog.media_profile WHERE reference_id=t.id;
   IF m.image_tariff->>'meter' IS DISTINCT FROM 'image_tokens_v1'
      OR NOT (prices ?& ARRAY['image_input','cached_input','cached_image_input']) THEN
     RAISE EXCEPTION 'incomplete image modalities';
   END IF;
   image_inputs:=prices - ARRAY['input','output'];
   prices:=prices - ARRAY['cached_input','image_input','cached_image_input'];
 END IF;
 IF old_rates IS NULL OR old_rates - ARRAY(SELECT jsonb_object_keys(prices)) <> '{}'::jsonb
 OR prices - ARRAY(SELECT jsonb_object_keys(old_rates)) <> '{}'::jsonb THEN RAISE EXCEPTION 'metric mismatch for %',model_key_in; END IF;
 IF NOT EXISTS(SELECT FROM jsonb_each_text(prices) WHERE value::numeric<>(old_rates->>key)::numeric)
 AND (image_inputs IS NULL OR image_inputs=m.image_tariff->'official_input_rates' AND m.image_tariff ? 'official_input_rates')
 AND EXISTS(SELECT FROM catalog.source_evidence WHERE id=t.source_id AND locator LIKE 'sync:%') THEN RETURN 'unchanged'; END IF;
 previous:=t.id;
 old_revision:=v.id;
 v.id:=gen_random_uuid();
 v.snapshot_key:='sync-'||to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS');
 INSERT INTO catalog.source_evidence VALUES(evidence,'tariff',source_url,current_date,'sync:'||u.upstream_id||':'||encode(sha256(convert_to((prices||coalesce(image_inputs,'{}'::jsonb))::text,'UTF8')),'hex')||':'||v.snapshot_key);
 INSERT INTO catalog.upstream_revision SELECT v.*;
 t.source_id:=evidence;
 t.upstream_revision_id:=v.id;
 t.id:=gen_random_uuid();
 IF t.service_tier='media' THEN
   SELECT * INTO STRICT m FROM catalog.media_profile WHERE reference_id=previous;
   m.reference_id:=t.id;
   m.upstream_revision_id:=v.id;
   IF m.video_estimate IS NOT NULL THEN
    IF EXISTS(SELECT FROM jsonb_each_text(prices) WHERE value::numeric<>trunc(value::numeric)) THEN
     RAISE EXCEPTION 'fractional video rates require a decimal meter';
    END IF;
    FOR k IN SELECT jsonb_object_keys(m.video_estimate->'resolutions') LOOP
     m.video_estimate:=jsonb_set(m.video_estimate,ARRAY['resolutions',k,'cny_per_million_without_video'],to_jsonb((prices->>('video.output.'||k))::numeric::bigint));
     m.video_estimate:=jsonb_set(m.video_estimate,ARRAY['resolutions',k,'cny_per_million_with_video'],to_jsonb((prices->>('video.reference.'||k))::numeric::bigint));
    END LOOP;
   ELSIF m.image_tariff->>'meter'='ark_image_pixels_v1' THEN
    m.image_tariff:=jsonb_set(m.image_tariff,'{image,reference_unit_price}',prices->'image.reference');
    FOREACH k IN ARRAY ARRAY['tiers','layer_tiers'] LOOP
     FOR item IN SELECT * FROM jsonb_array_elements(m.image_tariff#>ARRAY['image',k]) WITH ORDINALITY LOOP
      path:=ARRAY['image',k,(item.ordinality-1)::text,'unit_price'];
      m.image_tariff:=jsonb_set(m.image_tariff,path,prices->((CASE WHEN k='tiers' THEN 'image.output.' ELSE 'image.layer.' END)||(item.value->>'max_pixels')));
     END LOOP;
    END LOOP;
   ELSIF image_inputs IS NOT NULL THEN
    m.image_tariff:=m.image_tariff||jsonb_build_object('unit_price',prices->'input','output_token_price',prices->'output','official_input_rates',image_inputs);
   ELSE RAISE EXCEPTION 'unsupported media tariff'; END IF;
   INSERT INTO catalog.reference_tariff SELECT t.*;
   INSERT INTO catalog.media_profile SELECT m.*;
 ELSE
   SELECT * INTO STRICT p FROM catalog.text_profile WHERE upstream_revision_id=old_revision;
   p.upstream_revision_id:=v.id;
   INSERT INTO catalog.text_profile SELECT p.*;
   t.input_rate:=(prices->>'input')::numeric;
   t.cached_rate:=(prices->>'cached_input')::numeric;
   t.output_rate:=(prices->>'output')::numeric;
   IF t.service_tier='standard_context' THEN
    IF t.text_tiers#>>'{1,from_input}' IS DISTINCT FROM '272001' THEN RAISE EXCEPTION 'unknown boundary'; END IF;
    SELECT jsonb_agg(value||jsonb_build_object('input',prices->(prefix||'input'),'output',prices->(prefix||'output'),
      'cache_read',prices->(prefix||'cached_input'),'cache_write',prices->(prefix||'cache_write')) ORDER BY n)
    INTO t.text_tiers FROM (SELECT value,n,CASE WHEN n=1 THEN '' ELSE 'long.' END prefix
      FROM jsonb_array_elements(t.text_tiers) WITH ORDINALITY a(value,n)) tiers;
   END IF;
   INSERT INTO catalog.reference_tariff SELECT t.*;
   IF t.service_tier='deepseek_cn_through_2027' THEN
    INSERT INTO catalog.reference_tariff VALUES(gen_random_uuid(),v.id,evidence,'off_peak',t.currency,
     (prices->>'off_peak.input')::numeric,(prices->>'off_peak.cached_input')::numeric,(prices->>'off_peak.output')::numeric,NULL);
   END IF;
 END IF;
 IF (SELECT jsonb_object_agg(metric,rate) FROM catalog.reference_item WHERE reference_id=t.id)
 IS DISTINCT FROM (SELECT jsonb_object_agg(key,value::numeric) FROM jsonb_each_text(prices)) THEN RAISE EXCEPTION 'rate projection mismatch'; END IF;
 RETURN 'review';
END $$;
REVOKE ALL ON FUNCTION catalog.import_official_tariff(text,text,text,jsonb) FROM PUBLIC;
