-- The caller's release fixes the sale and capability. A member is itself
-- a reviewed release. Its purchase, verified endpoint and credential travel
-- together, including after a policy change or a credential rotation.
ALTER TABLE ai.model_release ADD UNIQUE(id,mode_spec_id,sale_version_id);
-- Each service has at most one editable configuration. Only decisions
-- already made for an individual call belong in the grant below.
CREATE TABLE ai.gateway_policy (
 model_id uuid PRIMARY KEY REFERENCES ai.logical_model,
 release_id uuid NOT NULL UNIQUE,
 strategy text NOT NULL CHECK (strategy IN ('capacity','priority')),
 max_attempts integer NOT NULL CHECK (max_attempts IN (1,2)),
 actor_id uuid NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(release_id,model_id) REFERENCES ai.model_release(id,model_id)
);
CREATE TABLE ai.gateway_policy_member (
 release_id uuid NOT NULL REFERENCES ai.gateway_policy(release_id),
 member_release_id uuid NOT NULL, mode_spec_id uuid NOT NULL, sale_version_id uuid NOT NULL,
 priority integer NOT NULL CHECK(priority BETWEEN 0 AND 10000),
 preference integer NOT NULL CHECK(preference BETWEEN 1 AND 1000),
 concurrency integer NOT NULL CHECK(concurrency>0),
 rpm integer NOT NULL CHECK(rpm>0),
 PRIMARY KEY(release_id,member_release_id),
 FOREIGN KEY(release_id,mode_spec_id,sale_version_id) REFERENCES ai.model_release(id,mode_spec_id,sale_version_id),
 FOREIGN KEY(member_release_id,mode_spec_id,sale_version_id) REFERENCES ai.model_release(id,mode_spec_id,sale_version_id)
);
CREATE TABLE ai.gateway_grant (
 request_id uuid PRIMARY KEY, release_id uuid NOT NULL,
 strategy text NOT NULL CHECK(strategy IN ('priority','capacity')),
 max_attempts integer NOT NULL CHECK(max_attempts IN (1,2)),
 snapshot_hash text NOT NULL CHECK(length(snapshot_hash)=64),
 members jsonb NOT NULL CHECK(jsonb_typeof(members)='array' AND jsonb_array_length(members) BETWEEN 1 AND 32),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(request_id,release_id) REFERENCES ai.request(id,release_id)
);

-- Existing rows and single-target calls continue to require the original
-- route tuple. A different tuple requires BOTH a pinned grant and membership.
ALTER TABLE ai.attempt
 ADD COLUMN member_release_id uuid,
 ADD COLUMN lease_id uuid,
 ADD COLUMN approval_hash text,
 ADD COLUMN execution_release_id uuid GENERATED ALWAYS AS (coalesce(member_release_id,release_id)) STORED,
 ADD CHECK ((lease_id IS NULL AND approval_hash IS NULL) OR
            (lease_id IS NOT NULL AND approval_hash IS NOT NULL AND length(approval_hash)=64 AND release_id IS NOT NULL)),
 ADD CHECK (member_release_id IS NULL OR lease_id IS NOT NULL),
 ADD FOREIGN KEY(execution_release_id,route_id,credential_id,quota_group)
    REFERENCES ai.model_release(id,route_id,credential_id,quota_group);
ALTER TABLE ai.attempt DROP CONSTRAINT attempt_release_id_route_id_credential_id_quota_group_fkey;
CREATE UNIQUE INDEX gateway_lease_once ON ai.attempt(lease_id) WHERE lease_id IS NOT NULL;
CREATE TRIGGER immutable_gateway_approval BEFORE UPDATE OF member_release_id,lease_id,approval_hash ON ai.attempt
 FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();

CREATE TABLE ai.gateway_failure_proof (
 attempt_id uuid PRIMARY KEY REFERENCES ai.attempt,
 kind text NOT NULL CHECK(kind IN ('not_sent','rejected')),
 reason text NOT NULL CHECK(reason IN ('provider_connect_failed','provider_rate_limited','provider_auth_failed','provider_quota_exhausted','gateway_circuit_open')),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON ai.gateway_grant FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON ai.gateway_failure_proof FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT,UPDATE ON ai.gateway_policy TO glowloom_app,glowloom_execution;
GRANT SELECT,INSERT,DELETE ON ai.gateway_policy_member TO glowloom_app,glowloom_execution;
GRANT SELECT,INSERT ON ai.gateway_grant,ai.gateway_failure_proof TO glowloom_app,glowloom_execution;

-- Even a caller holding INSERT on ai.attempt may not bypass the frozen
-- selection with a legacy attempt, or pick a member excluded at admission.
CREATE FUNCTION ai.require_gateway_grant() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE grant_row ai.gateway_grant%ROWTYPE;
BEGIN
 SELECT * INTO grant_row FROM ai.gateway_grant WHERE request_id=NEW.request_id;
 IF NOT FOUND THEN
   IF NEW.lease_id IS NOT NULL THEN RAISE EXCEPTION 'missing gateway approval'; END IF;
   RETURN NEW;
 END IF;
 IF NEW.lease_id IS NULL
    OR NOT EXISTS (
        SELECT FROM ai.model_release actual JOIN ai.model_release allowed
          ON (actual.model_id,actual.mode_spec_id,actual.sale_version_id)=(allowed.model_id,allowed.mode_spec_id,allowed.sale_version_id)
        WHERE allowed.id=grant_row.release_id AND actual.id=coalesce(NEW.member_release_id,NEW.release_id)
    )
    OR NEW.number>grant_row.max_attempts
    OR NOT EXISTS (SELECT FROM jsonb_array_elements(grant_row.members) AS m
                   WHERE m->>'id'=coalesce(NEW.member_release_id,NEW.release_id)::text
                   AND m->>'credential_id'=NEW.credential_id::text)
    OR (NEW.number=2 AND NOT EXISTS (
        SELECT FROM ai.attempt a JOIN ai.gateway_failure_proof fp ON fp.attempt_id=a.id
        WHERE a.request_id=NEW.request_id AND a.number=1 AND a.state='not_sent'
          AND a.credential_id<>NEW.credential_id
          AND (fp.reason NOT IN ('provider_rate_limited','provider_quota_exhausted') OR a.quota_group<>NEW.quota_group)
    )) THEN RAISE EXCEPTION 'invalid gateway approval'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER require_gateway_grant BEFORE INSERT ON ai.attempt
 FOR EACH ROW EXECUTE FUNCTION ai.require_gateway_grant();

CREATE VIEW ai.gateway_attempt_history AS
 SELECT id,request_id,attempt_no,channel_id,channel_name,route_id,credential_id,
        resolved_upstream_model,protocol,upstream_request_id,upstream_task_id,
        state,failure_code,failure_message,latency_ms,ttft_ms,usage_json,purchase_micros,started_at,finished_at
 FROM ai.gateway_attempt
 UNION ALL
 SELECT a.id,a.request_id,a.number,v.channel_id,ch.name,a.route_id,a.credential_id,
        coalesce(a.receipt->>'supplier_model',v.upstream_id),route.protocol,coalesce(a.receipt->>'upstream_id',''),coalesce(p.task_id,''),
        CASE WHEN fp.kind='rejected' THEN 'rejected'
             WHEN a.receipt->>'delivery_failed'='true' THEN 'failed'
             WHEN a.state='received' AND a.receipt->>'purchase_pending'='true' AND e.request_id IS NULL THEN 'unknown'
             WHEN a.state='received' THEN 'succeeded' WHEN a.state='not_sent' THEN 'failed_pre_send' ELSE a.state END,
        coalesce(fp.reason, CASE a.state WHEN 'unknown' THEN 'ai_result_unknown' WHEN 'not_sent' THEN 'not_sent' ELSE '' END),'',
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
 FROM ai.attempt a JOIN ai.model_release l ON l.id=a.execution_release_id
 JOIN ai.route_verification v ON v.id=l.verification_id JOIN ai.channel ch ON ch.id=v.channel_id
 JOIN ai.logical_model_route route ON route.id=l.route_id LEFT JOIN ai.pending p ON p.attempt_id=a.id
 LEFT JOIN ai.gateway_failure_proof fp ON fp.attempt_id=a.id
 LEFT JOIN ai.reconciliation e ON e.attempt_id=a.id AND e.request_id=a.request_id;
GRANT SELECT ON ai.gateway_request_history,ai.gateway_attempt_history TO glowloom_app,glowloom_execution;

-- The executor records opaque bindings for ACK recovery. It needs no SELECT
-- privilege on business tables and never persists the ephemeral API key.
ALTER TABLE agent.gateway_dispatches
 ADD COLUMN snapshot_hash text CHECK(length(snapshot_hash)=64),
 ADD COLUMN strategy text CHECK(strategy IN ('priority','capacity')),
 ADD COLUMN routing_decision jsonb;
ALTER TABLE agent.gateway_attempts
 ADD COLUMN first_content_ms integer CHECK(first_content_ms>=0),
 ADD COLUMN route_id uuid,
 ADD COLUMN credential_id uuid,
 ADD COLUMN member_release_id uuid,
 ADD COLUMN purchase_version_id uuid,
 ADD COLUMN lease_id uuid,
 ADD CHECK (member_release_id IS NULL OR
    (route_id IS NOT NULL AND credential_id IS NOT NULL AND purchase_version_id IS NOT NULL AND lease_id IS NOT NULL AND attempt_no<=2));
CREATE UNIQUE INDEX gateway_attempts_lease_idx ON agent.gateway_attempts(lease_id) WHERE lease_id IS NOT NULL;

-- A delivery at the HTTP boundary has its own ID, including replays and
-- refused arrivals. No headers, raw user IDs, URLs, prompts or credentials.
CREATE TABLE agent.gateway_ingress (
 id uuid PRIMARY KEY,
 instance uuid,
 application_id uuid,
 effective_rpm integer CHECK(effective_rpm BETWEEN 1 AND 1000000),
 traffic_class text CHECK(traffic_class IN ('interactive','batch')),
 retry_after_seconds integer CHECK(retry_after_seconds>=0),
 caller_service text NOT NULL CHECK(caller_service IN ('agent','backend','integration','unverified')),
 operation text NOT NULL CHECK(length(operation) BETWEEN 1 AND 100),
 client_request_id uuid,
 integration_id uuid,
 CHECK ((caller_service='integration')=(integration_id IS NOT NULL)),
 trace_id text CHECK(trace_id ~ '^[0-9a-f]{32}$'),
 outcome text NOT NULL CHECK(outcome IN ('admitted','unauthorized','forbidden','limited','unavailable','draining','invalid_request')),
 http_status integer CHECK(http_status BETWEEN 100 AND 599),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz
);
CREATE INDEX gateway_ingress_request_idx ON agent.gateway_ingress(client_request_id,created_at DESC);
CREATE INDEX gateway_ingress_time_idx ON agent.gateway_ingress(created_at DESC,id);
CREATE INDEX gateway_ingress_app_idx ON agent.gateway_ingress(application_id, created_at DESC, id);
-- The Agent reads usage for its answer projection. Only the gateway
-- records arrivals and execution evidence.
REVOKE INSERT,UPDATE ON agent.gateway_dispatches,agent.gateway_attempts FROM glowloom_agent;
-- Keep role names and PostgreSQL grants together. This view evaluates
-- privileges of the connected login, with no security-definer elevation.
CREATE VIEW agent.gateway_runtime_access WITH (security_invoker=true) AS
SELECT current_user='glowloom_gateway' AND session_user=current_user
  AND NOT has_table_privilege('agent.service_sessions','SELECT,INSERT,UPDATE,DELETE')
  AND NOT has_table_privilege('agent.service_runs','SELECT,INSERT,UPDATE,DELETE')
  AND NOT has_table_privilege('glowloom_agent','agent.gateway_dispatches','INSERT,UPDATE,DELETE')
  AND NOT has_table_privilege('glowloom_agent','agent.gateway_attempts','INSERT,UPDATE,DELETE')
  AND NOT has_table_privilege('glowloom_agent','agent.gateway_ingress','INSERT,UPDATE,DELETE')
  AND bool_and(has_table_privilege(t,'SELECT') AND has_table_privilege(t,'INSERT')
     AND has_table_privilege(t,'UPDATE') AND NOT has_table_privilege(t,'DELETE'))
  AS allowed
FROM (VALUES ('agent.gateway_ingress'),('agent.gateway_dispatches'),('agent.gateway_attempts')) AS tables(t);
GRANT SELECT ON agent.gateway_runtime_access TO glowloom_agent;
-- Provision the restricted login before installing a split deployment.
DO $$
BEGIN
 IF EXISTS (SELECT FROM pg_roles WHERE rolname='glowloom_gateway') THEN
   GRANT USAGE ON SCHEMA agent TO glowloom_gateway;
   GRANT SELECT ON agent.gateway_runtime_access TO glowloom_gateway;
   GRANT SELECT,INSERT,UPDATE ON agent.gateway_ingress,agent.gateway_dispatches,agent.gateway_attempts TO glowloom_gateway;
 END IF;
END $$;

-- An operator may verify another account on the identical endpoint, contract
-- and approved purchase terms. A new endpoint or rate requires its own review.
-- The existing key fingerprint is rechecked after the network call.
CREATE VIEW ai.gateway_member_option AS
 SELECT l.id AS release_id,l.model_id,l.mode_spec_id,l.sale_version_id,l.purchase_version_id,
        r.id AS route_id,r.channel_id,c.id AS credential_id,c.name AS credential_name,
        ch.name AS channel_name,ch.base_url,ch.preset_id,r.upstream_model_id AS upstream_id,
        c.key_fingerprint,c.key_id,coalesce(nullif(c.quota_group,''),c.id::text) AS quota_group,
        c.max_concurrency,c.rpm_limit,least(p.valid_until,sale.valid_until) AS expires_at,
        c.updated_at AS credential_changed,ch.updated_at AS channel_changed,r.updated_at AS route_changed
 FROM ai.logical_model m
 JOIN ai.model_release l ON l.id=m.current_release_id AND l.revision_id=m.active_revision_id
 JOIN ai.route_verification v ON v.id=l.verification_id
 JOIN ai.logical_model_route r ON r.revision_id=l.revision_id AND r.enabled AND NOT r.upstream_delisted
     AND r.protocol='openai_chat' AND r.variants_json='[]' AND r.upstream_model_id=v.upstream_id
 JOIN ai.channel origin ON origin.id=v.channel_id
 JOIN ai.channel ch ON ch.id=r.channel_id AND ch.enabled AND ch.deleted_at IS NULL
     AND ch.base_url=v.base_url AND ch.api_format=origin.api_format AND ch.preset_id=origin.preset_id
     AND ch.headers_json='{}' AND NOT (ch.retired_models_json @> jsonb_build_array(v.upstream_id))
 JOIN ai.channel_credential c ON c.channel_id=ch.id AND c.state='active'
 JOIN ai.tariff_version p ON p.id=l.purchase_version_id AND p.side='purchase'
 JOIN ai.tariff_version sale ON sale.id=l.sale_version_id AND sale.side='sale'
 WHERE m.capability='chat' AND m.enabled AND m.archived_at IS NULL
   AND p.valid_from<=clock_timestamp() AND sale.valid_from<=clock_timestamp()
   AND least(p.valid_until,sale.valid_until)>clock_timestamp();
GRANT SELECT ON ai.gateway_member_option TO glowloom_app,glowloom_execution;

CREATE TABLE ai.gateway_member_review (
 operation_key uuid PRIMARY KEY, release_id uuid NOT NULL REFERENCES ai.model_release,
 member_release_id uuid NOT NULL UNIQUE REFERENCES ai.model_release,
 actor_id uuid NOT NULL, reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 240),
 digest text NOT NULL CHECK(length(digest)=64),
 reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON ai.gateway_member_review FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.gateway_member_review TO glowloom_app,glowloom_execution;

-- Only create verification and purchase evidence; no change of the active
-- release or its sale. Neither raw prices nor a base URL are inputs here.
CREATE FUNCTION ai.review_gateway_member(p_actor uuid,p_session uuid,p_release uuid,p_route uuid,
 p_credential uuid,p_purchase uuid,p_proof text,p_digest text)
RETURNS TABLE(verification_id uuid,purchase_version_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $review$
DECLARE
 opt record;
 verified uuid := gen_random_uuid();
 bought uuid := gen_random_uuid();
 stamp timestamptz := clock_timestamp();
BEGIN
 IF p_proof IS NULL OR p_proof !~ '^[0-9a-f]{64}$' OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' THEN RETURN; END IF;
 PERFORM 1 FROM identity."user" u JOIN identity.user_session s ON s.account_id=u.id
 WHERE u.id=p_actor AND u.status='active' AND NOT u.is_delete AND u.platform_role='platform_admin'
 AND s.id=p_session AND s.revoked_at IS NULL AND s.absolute_expires_at>stamp FOR SHARE OF u,s;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO opt FROM ai.gateway_member_option o WHERE o.release_id=p_release AND o.route_id=p_route
   AND o.credential_id=p_credential AND o.purchase_version_id=p_purchase;
 IF NOT FOUND THEN RETURN; END IF;
 verification_id := verified;
 purchase_version_id := bought;
 INSERT INTO ai.route_verification(id,mode_spec_id,route_id,channel_id,credential_id,key_fingerprint,
    base_url,upstream_id,quota_group,evidence_ref,verified_at,expires_at)
 VALUES(verified,opt.mode_spec_id,p_route,opt.channel_id,p_credential,opt.key_fingerprint,
    opt.base_url,opt.upstream_id,opt.quota_group,'models-list:'||p_proof,stamp,opt.expires_at);
 INSERT INTO ai.tariff_version(id,side,mode_spec_id,verification_id,reference_id,version_no,valid_from,
    valid_until,currency,fx,multiplier,discount,approval_ref)
 SELECT bought,'purchase',NULL,verified,t.reference_id,
        t.version_no,stamp,opt.expires_at,t.currency,t.fx,t.multiplier,t.discount,'pool-member:'||p_digest
 FROM ai.tariff_version t WHERE t.id=p_purchase;
 INSERT INTO ai.tariff_item(tariff_version_id,metric,unit_quantity,rate)
 SELECT bought,i.metric,i.unit_quantity,i.rate FROM ai.tariff_item i WHERE i.tariff_version_id=p_purchase;
 RETURN NEXT;
END $review$;
REVOKE ALL ON FUNCTION ai.review_gateway_member(uuid,uuid,uuid,uuid,uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.review_gateway_member(uuid,uuid,uuid,uuid,uuid,uuid,text,text) TO glowloom_app,glowloom_execution;

-- All credentials of an application share its arrival counter.
CREATE TABLE ai.gateway_application (
 id uuid PRIMARY KEY,
 scope_id uuid NOT NULL REFERENCES workspace.creation_scope(id),
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 64),
 UNIQUE(scope_id,name),
 UNIQUE(id,name)
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON ai.gateway_application FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
CREATE TABLE ai.gateway_protection (
 application_id uuid PRIMARY KEY REFERENCES ai.gateway_application(id),
 actor_id uuid NOT NULL,
 rpm_limit integer NOT NULL CHECK(rpm_limit BETWEEN 1 AND 1000000),
 traffic_class text NOT NULL CHECK(traffic_class IN ('interactive','batch')),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT,INSERT,UPDATE ON ai.gateway_protection TO glowloom_app,glowloom_execution;
GRANT SELECT,INSERT ON ai.gateway_application TO glowloom_app,glowloom_execution;
-- PostgreSQL requires an UPDATE privilege for FOR UPDATE, even on an immutable row.
GRANT UPDATE (id) ON ai.gateway_application TO glowloom_app,glowloom_execution;

-- An integration token is scoped to one logical service
-- and optionally one project. Only the hash held by integration_grant is stored.
CREATE TABLE ai.gateway_consumer (
 grant_id uuid PRIMARY KEY REFERENCES ai.integration_grant(id),
 application_id uuid NOT NULL,
 operation_key uuid NOT NULL UNIQUE,
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 64),
 model_id uuid NOT NULL REFERENCES ai.logical_model,
 project_id uuid,
 FOREIGN KEY(application_id,name) REFERENCES ai.gateway_application(id,name)
);
CREATE INDEX gateway_consumer_application ON ai.gateway_consumer(application_id);
CREATE INDEX gateway_consumer_model ON ai.gateway_consumer(model_id, grant_id);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON ai.gateway_consumer FOR EACH ROW EXECUTE FUNCTION ai.immutable_fact();
GRANT SELECT,INSERT ON ai.gateway_consumer TO glowloom_app,glowloom_execution;

-- Admin-only Go projections. Keep origin, actor, declared destination and
-- response model distinct. Legacy gaps are NULL; no reconstruction from logs.
CREATE INDEX gateway_request_updates ON ai.request(updated_at DESC,id DESC);
CREATE INDEX gateway_legacy_updates ON ai.gateway_request(updated_at DESC,id DESC);
CREATE INDEX gateway_attempt_route ON ai.attempt(route_id,request_id);
CREATE INDEX gateway_dispatch_lookup ON agent.gateway_dispatches(request_id);
CREATE INDEX gateway_freeze_lookup ON agent.gateway_dispatches(freeze_id) WHERE freeze_id IS NOT NULL;
CREATE INDEX gateway_dispatch_recent ON agent.gateway_dispatches(updated_at DESC,id DESC);
CREATE VIEW ai.gateway_traffic AS
 SELECT r.id,r.created_at,r.updated_at,r.origin,r.actor_id,r.scope_id,r.project_id,
        CASE WHEN r.origin<>'sdk' THEN r.run_id END AS run_id,
        CASE WHEN r.origin='sdk' THEN g.id END AS grant_id, consumer.name AS consumer_name,
        r.model_id,r.release_id,r.contract->>'name' AS model_code,r.contract->>'protocol' AS protocol,
        r.contract->>'capability' AS capability,r.stream,r.state,h.amount AS reserved_credits,
        h.charged AS charged_credits,h.released AS released_credits,h.closed AS hold_closed,h.sale_micros,
        CASE WHEN r.release_id IS NULL THEN 'compatibility' ELSE 'release' END AS source,
        a.strategy
 FROM ai.request r LEFT JOIN ai.hold h ON h.request_id=r.id
 LEFT JOIN ai.gateway_grant a ON a.request_id=r.id
 LEFT JOIN ai.integration_grant g ON g.id=r.run_id AND r.origin='sdk' AND g.scope_id=r.scope_id
 LEFT JOIN ai.gateway_consumer consumer ON consumer.grant_id=g.id
 UNION ALL
 SELECT id,created_at,updated_at,origin,actor_id,scope_id,project_id,run_id,NULL,NULL,NULL,NULL,model_code,NULL,
        capability,stream,state,NULL,charged_credits,NULL,NULL,sale_micros,'legacy',NULL FROM ai.gateway_request;
CREATE VIEW ai.gateway_egress AS
 SELECT a.id,a.request_id,a.number AS attempt_no,a.route_id,a.credential_id,
        coalesce(v.channel_id,c.supplier_id) AS channel_id,coalesce(ch.name,s.name) AS channel_name,
        coalesce(ch.preset_id,s.provider) AS connector,coalesce(v.upstream_id,a.contract->>'upstream_model') AS target_model,
        nullif(a.receipt->>'supplier_model','') AS response_model,coalesce(r.protocol,a.contract->>'protocol') AS protocol,
        a.execution_release_id AS member_release_id,l.purchase_version_id,a.state,
        f.kind AS proof_kind,f.reason AS failure_code,a.started_at,a.received_at AS finished_at,
        NULL::bigint AS ttft_ms,(a.receipt#>>'{usage,input}')::bigint AS input_tokens,
        (a.receipt#>>'{usage,output}')::bigint AS output_tokens,
        CASE WHEN e.evidence->>'not_charged'='true' THEN 0
             WHEN e.request_id IS NULL AND a.receipt->>'purchase_pending'='true' THEN NULL
             ELSE coalesce((e.evidence->>'purchase_micros')::bigint,(a.receipt->>'purchase_micros')::bigint) END AS purchase_micros,
        nullif(a.receipt->>'purchase_estimated','')::boolean AS purchase_estimated,
        nullif(a.receipt->>'delivery_failed','')::boolean AS delivery_failed,
        nullif(a.receipt#>>'{usage,cache_read}','')::bigint AS cached_tokens
 FROM ai.attempt a
 LEFT JOIN ai.model_release l ON l.id=a.execution_release_id
 LEFT JOIN ai.route_verification v ON v.id=l.verification_id
 LEFT JOIN ai.logical_model_route r ON r.id=l.route_id
 LEFT JOIN ai.channel ch ON ch.id=v.channel_id
 LEFT JOIN ai.credential c ON c.id=a.legacy_credential_id
 LEFT JOIN ai.supplier_account s ON s.credential_id=c.id
 LEFT JOIN ai.gateway_failure_proof f ON f.attempt_id=a.id
 LEFT JOIN ai.reconciliation e ON e.attempt_id=a.id AND e.request_id=a.request_id
 UNION ALL
 SELECT id,request_id,attempt_no,route_id,credential_id,channel_id,channel_name,NULL,resolved_upstream_model,
        NULL,protocol,NULL,NULL,state,NULL,nullif(failure_code,''),started_at,finished_at,
        nullif(ttft_ms,0),
        CASE WHEN usage_json->>'input_tokens' ~ '^[0-9]{1,18}$' THEN (usage_json->>'input_tokens')::bigint END,
        CASE WHEN usage_json->>'output_tokens' ~ '^[0-9]{1,18}$' THEN (usage_json->>'output_tokens')::bigint END,
        purchase_micros,NULL,NULL,
        CASE WHEN usage_json->>'cached_input_tokens' ~ '^[0-9]{1,18}$' THEN (usage_json->>'cached_input_tokens')::bigint END
 FROM ai.gateway_attempt;
GRANT SELECT ON ai.gateway_traffic,ai.gateway_egress TO glowloom_app,glowloom_execution;

-- The console distinguishes catalog eligibility from live transport health.
-- No key or quota group identifier leaves the view. Shared caps are counted once.
CREATE VIEW ai.gateway_capacity AS
 WITH selected AS (
   SELECT live.id release_id,member.id member_release_id,v.quota_group,o.max_concurrency,o.rpm_limit,
      coalesce(pm.priority,0) AS priority,v.verified_at,
      least(v.expires_at,o.expires_at,price.valid_until,rev.retire_at) AS valid_until,
      o.credential_id IS NOT NULL
       AND v.key_fingerprint=o.key_fingerprint AND v.quota_group=o.quota_group
       AND v.base_url=o.base_url AND v.upstream_id=o.upstream_id
       AND v.verified_at<=statement_timestamp() AND price.valid_from<=statement_timestamp()
       AND least(v.expires_at,o.expires_at,price.valid_until,rev.retire_at)>statement_timestamp()+interval '180 seconds'
       AND (policy.model_id IS NULL OR (pm.concurrency=o.max_concurrency AND pm.rpm=o.rpm_limit)) AS eligible
   FROM ai.logical_model m
   JOIN ai.model_release live ON live.id=m.current_release_id
   LEFT JOIN ai.gateway_policy policy ON policy.release_id=live.id
   LEFT JOIN ai.gateway_policy_member pm ON pm.release_id=policy.release_id
   JOIN ai.model_release member ON member.id=coalesce(pm.member_release_id,live.id)
   JOIN ai.mode_spec spec ON spec.id=live.mode_spec_id
   JOIN catalog.upstream_revision rev ON rev.id=spec.upstream_revision_id
   JOIN ai.route_verification v ON v.id=member.verification_id
   JOIN ai.tariff_version price ON price.id=member.purchase_version_id
   LEFT JOIN ai.gateway_member_option o ON o.release_id=live.id AND o.route_id=member.route_id AND o.credential_id=member.credential_id
   WHERE m.capability='chat' AND m.archived_at IS NULL
 ), quota AS (
   SELECT release_id,quota_group,count(*) members,count(*) FILTER(WHERE eligible) eligible_members,
      min(priority) preferred_priority,min(priority) FILTER(WHERE eligible) available_priority,
      max(verified_at) latest_verification,min(valid_until) FILTER(WHERE eligible) earliest_expiry,
      min(max_concurrency) FILTER (WHERE eligible) slots,min(rpm_limit) FILTER (WHERE eligible) rpm
   FROM selected GROUP BY release_id,quota_group
 )
 SELECT release_id,sum(members)::bigint members,sum(eligible_members)::bigint eligible_members,
        min(preferred_priority) preferred_priority,min(available_priority) available_priority,
        max(latest_verification) latest_verification,min(earliest_expiry) earliest_expiry,
        sum(slots)::bigint slots,sum(rpm)::bigint rpm FROM quota GROUP BY release_id;
GRANT SELECT ON ai.gateway_capacity TO glowloom_app,glowloom_execution;
CREATE INDEX gateway_open_model ON ai.request(model_id,state) WHERE state IN ('sending','pending','received','unknown');
CREATE INDEX gateway_recent_model ON ai.request(model_id,created_at DESC);
-- Last observed result for this exact release. No probes or account
-- identifiers are mixed into this evidence.
CREATE INDEX gateway_observed_attempt ON ai.attempt(release_id,(coalesce(received_at,started_at)) DESC,id DESC)
 WHERE state IN ('not_sent','received','unknown','reconciled');

-- SDK aliases choose a service before its commercial contract is frozen.
CREATE TABLE ai.routing_group (
 code text PRIMARY KEY CHECK (code ~ '^group/[a-z0-9][a-z0-9_-]{0,47}$'),
 name text NOT NULL, enabled boolean NOT NULL, strategy text NOT NULL CHECK(strategy IN ('priority','capacity','weighted')),
 pattern text NOT NULL DEFAULT '', members jsonb NOT NULL CHECK(jsonb_typeof(members)='array'),
 actor_id uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT, INSERT, UPDATE ON ai.routing_group TO glowloom_app,glowloom_execution;
ALTER TABLE ai.gateway_consumer ALTER COLUMN model_id DROP NOT NULL,
 ADD COLUMN group_code text REFERENCES ai.routing_group(code),
 ADD CONSTRAINT consumer_single_target CHECK ((model_id IS NULL) <> (group_code IS NULL));
