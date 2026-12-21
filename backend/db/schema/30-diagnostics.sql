-- Short-lived diagnostic projections. Access grants and investigation history are separately retained.
CREATE FUNCTION ai.mark_receipt_time() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.receipt IS NULL AND NEW.receipt IS NOT NULL THEN NEW.received_at := clock_timestamp(); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ai_attempt_receipt_time BEFORE UPDATE OF receipt ON ai.attempt FOR EACH ROW EXECUTE FUNCTION ai.mark_receipt_time();
CREATE SCHEMA log_center;
CREATE TABLE log_center.cursor_key (singleton boolean PRIMARY KEY CHECK(singleton), secret uuid NOT NULL DEFAULT gen_random_uuid());
GRANT SELECT ON log_center.cursor_key TO glowloom_app;
CREATE TABLE log_center.event (
 seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, insert_tx xid8 NOT NULL DEFAULT pg_current_xact_id(), environment text NOT NULL, service text NOT NULL,
 source_key text NOT NULL, occurred_at timestamptz NOT NULL, indexed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 operation text NOT NULL, outcome text NOT NULL CHECK(outcome IN ('info','ok','error','timeout','unknown','pending','warn')),
 scope_id uuid, task_id uuid, request_id uuid, run_id uuid, attempt_id uuid, trace_id text,
 instance_id uuid,release_id text CHECK(release_id ~ '^[0-9a-f]{7,64}$'),source_drops bigint NOT NULL DEFAULT 0,
 attempt_number integer, duration_ms bigint, location text NOT NULL DEFAULT '', status_code integer,
 UNIQUE(environment,service,source_key,operation)
);
CREATE INDEX log_event_time ON log_center.event(environment,occurred_at DESC,seq DESC);
CREATE INDEX log_event_scope_time ON log_center.event(environment,scope_id,occurred_at DESC);
CREATE INDEX log_event_task_id ON log_center.event(environment,task_id,occurred_at) WHERE task_id IS NOT NULL;
CREATE INDEX log_event_request_id ON log_center.event(environment,request_id,occurred_at) WHERE request_id IS NOT NULL;
CREATE INDEX log_event_run_id ON log_center.event(environment,run_id,occurred_at) WHERE run_id IS NOT NULL;
CREATE INDEX log_event_attempt_id ON log_center.event(environment,attempt_id,occurred_at) WHERE attempt_id IS NOT NULL;
CREATE INDEX log_event_trace_id ON log_center.event(environment,trace_id,occurred_at) WHERE trace_id IS NOT NULL;
CREATE TABLE log_center.source_health(environment text NOT NULL,service text NOT NULL,checked_at timestamptz NOT NULL,
 healthy_since timestamptz NOT NULL DEFAULT clock_timestamp(),backlog boolean NOT NULL,drops bigint NOT NULL DEFAULT 0, PRIMARY KEY(environment,service));
CREATE TABLE log_center.access_grant(account_id uuid NOT NULL REFERENCES identity."user"(id),
 environment text NOT NULL, role text NOT NULL CHECK(role IN ('support','oncall','auditor')), scope_id uuid NOT NULL REFERENCES workspace.creation_scope(id),
 PRIMARY KEY(account_id,environment));
CREATE TABLE log_center.investigation(environment text NOT NULL, audience text NOT NULL, fingerprint text NOT NULL,
 state text NOT NULL CHECK(state IN ('investigating','verifying','resolved')), revision bigint NOT NULL,
 owner_id uuid NOT NULL, changed_at timestamptz NOT NULL, PRIMARY KEY(environment,audience,fingerprint));
CREATE TABLE log_center.action(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, environment text NOT NULL, actor_id uuid NOT NULL,
 audience text NOT NULL, fingerprint text NOT NULL, action text NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp(),revision bigint NOT NULL,
 observed_from timestamptz,observed_to timestamptz,successes bigint,required_successes bigint,exported_events jsonb);
CREATE VIEW log_center.source_fact(service,source_key,occurred_at,operation,outcome,scope_id,task_id,request_id,run_id,attempt_id,duration_ms,location,attempt_number) AS
SELECT 'gateway', r.id::text, r.created_at, 'generation.accepted', 'info', r.scope_id, r.id, r.id, r.run_id, NULL::uuid, NULL::bigint, ''::text, NULL::integer
  FROM ai.request r
UNION ALL
SELECT 'worker', j.request_id::text, j.created_at, 'queue.entered', 'info', r.scope_id, r.id, r.id, r.run_id, NULL::uuid, NULL::bigint, ''::text, NULL::integer
  FROM ai.job j JOIN ai.request r ON r.id=j.request_id
UNION ALL
SELECT 'worker', a.id::text, a.started_at, 'attempt.created', 'info', r.scope_id, r.id, r.id, r.run_id, a.id, NULL::bigint, ''::text, a.number
  FROM ai.attempt a JOIN ai.request r ON r.id=a.request_id
UNION ALL
SELECT 'worker', a.id::text,a.claimed_at,'queue.claimed','info',r.scope_id,r.id,r.id,r.run_id,a.id,
 greatest(0,(extract(epoch from a.claimed_at-j.created_at)*1000)::bigint),''::text, a.number
 FROM ai.attempt a JOIN ai.request r ON r.id=a.request_id JOIN ai.job j ON j.request_id=r.id WHERE a.claimed_at IS NOT NULL
UNION ALL
SELECT 'gateway',a.id::text,a.received_at,CASE WHEN coalesce(r.contract->>'capability',m.document->>'capability')='video.generate' THEN 'provider.video_receipt' ELSE 'provider.receipt' END,
 CASE WHEN a.receipt->>'pending'='true' THEN 'pending' WHEN a.receipt->>'delivery_failed'='true' THEN 'error' ELSE 'ok' END,
 r.scope_id,r.id,r.id,r.run_id,a.id,CASE WHEN a.received_at>=p.created_at THEN (extract(epoch from a.received_at-p.created_at)*1000)::bigint END,''::text, a.number
 FROM ai.attempt a JOIN ai.request r ON r.id=a.request_id LEFT JOIN ai.model m ON m.id=r.model_id LEFT JOIN ai.pending p ON p.attempt_id=a.id WHERE a.received_at IS NOT NULL
UNION ALL
SELECT 'gateway', p.attempt_id::text, p.created_at, CASE WHEN coalesce(r.contract->>'capability',m.document->>'capability')='video.generate' THEN 'provider.video_accepted' ELSE 'provider.accepted' END, 'pending', r.scope_id, r.id, r.id, r.run_id, p.attempt_id, NULL::bigint, ''::text, NULL::integer
  FROM ai.pending p JOIN ai.request r ON r.id=p.request_id LEFT JOIN ai.model m ON m.id=r.model_id
UNION ALL
SELECT 'gateway', c.attempt_id::text, c.created_at, 'provider.reconciled', 'info', r.scope_id, r.id, r.id, r.run_id, c.attempt_id, NULL::bigint, ''::text, NULL::integer
  FROM ai.reconciliation c JOIN ai.request r ON r.id=c.request_id
UNION ALL
SELECT 'gateway', r.id::text, r.updated_at, 'provider.unknown', 'unknown', r.scope_id, r.id, r.id, r.run_id, NULL::uuid, NULL::bigint, ''::text, NULL::integer
  FROM ai.request r WHERE r.state='unknown'
UNION ALL
SELECT 'media', o.asset_id::text, o.updated_at, 'output.ready', 'ok', r.scope_id, r.id, r.id, r.run_id, NULL::uuid, NULL::bigint, ''::text, NULL::integer
  FROM ai.output o JOIN ai.request r ON r.id=o.request_id WHERE o.state='ready'
UNION ALL
SELECT 'worker', v.id::text,v.create_time,'operation.'||v.to_status,CASE v.to_status WHEN 'failed' THEN 'error' WHEN 'unknown' THEN 'unknown' WHEN 'completed' THEN 'ok' ELSE 'info' END,
 p.owner_scope_id,o.id,NULL::uuid,NULL::uuid,NULL::uuid,NULL::bigint,''::text, NULL::integer
 FROM operation.operation_event v JOIN operation.operation o ON o.id=v.operation_id JOIN workspace.project p ON p.id=o.project_id
 WHERE NOT v.is_delete AND v.to_status IN ('confirmed','submitting','submitted','succeeded','ingesting','completed','failed','unknown','reconciling','manual','cancelling','cancelled','expired')
UNION ALL
SELECT 'provider', c.id::text||'/'||c.outcome, c.update_time, 'provider.'||c.action, c.outcome, p.owner_scope_id, c.operation_id, NULL::uuid, c.run_id, md5(c.operation_id::text||'/'||c.attempt::text)::uuid, c.latency_ms::bigint, ''::text, c.attempt
  FROM operation.provider_call c JOIN workspace.project p ON p.id=c.project_id WHERE NOT c.is_delete
UNION ALL
SELECT 'agent', r.id::text, r.created_at, 'run.queued', 'info', s.scope_id, r.id, r.request_id, r.id, NULL::uuid, NULL::bigint, ''::text, NULL::integer
  FROM agent.service_runs r JOIN agent.service_sessions s ON s.id=r.session_id
UNION ALL
SELECT 'agent', r.id::text, r.completed_at, 'run.'||r.status, CASE r.status WHEN 'failed' THEN 'error' WHEN 'completed' THEN 'ok' ELSE 'info' END, s.scope_id, r.id, r.request_id, r.id, NULL::uuid, NULL::bigint, ''::text, NULL::integer
  FROM agent.service_runs r JOIN agent.service_sessions s ON s.id=r.session_id WHERE r.completed_at IS NOT NULL AND r.status IN ('completed','failed','cancelled')
UNION ALL
SELECT 'canvas', concat_ws('/',c.document_id,c.epoch,c.actor_id,c.session_id,c.update_id), c.created_at, 'update.saved', 'ok', p.owner_scope_id, NULL::uuid, c.update_id, NULL::uuid, NULL::uuid, NULL::bigint, ''::text, NULL::integer
  FROM canvas.collab_receipt c JOIN canvas.document d ON d.id=c.document_id JOIN workspace.project p ON p.id=d.project_id
UNION ALL
SELECT 'infra', concat_ws('/',d.service_owner,d.event_id,extract(epoch from d.event_create_time)), d.failed_at, 'outbox.dead_letter', 'error', NULL::uuid, NULL::uuid, d.event_id, NULL::uuid, NULL::uuid, NULL::bigint, ''::text, NULL::integer
  FROM infra.outbox_dead_letter d
UNION ALL
SELECT 'audit', a.id::text, a.create_time, 'audit.recorded', 'info', p.owner_scope_id, NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, NULL::bigint, ''::text, NULL::integer
  FROM audit.audit_log a LEFT JOIN workspace.project p ON p.id=a.project_id WHERE NOT a.is_delete;
GRANT USAGE ON SCHEMA log_center TO glowloom_app;
GRANT SELECT ON log_center.source_fact,log_center.access_grant TO glowloom_app;
GRANT SELECT,INSERT,DELETE ON log_center.event TO glowloom_app;
GRANT SELECT,INSERT,UPDATE ON log_center.source_health,log_center.investigation TO glowloom_app;
GRANT SELECT,INSERT ON log_center.action TO glowloom_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA log_center TO glowloom_app;

CREATE FUNCTION log_center.read_grant(target_actor uuid,target_env text)
RETURNS TABLE(role text,scope_id uuid) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT g.role,g.scope_id FROM log_center.access_grant g WHERE g.account_id=target_actor AND g.environment=target_env FOR SHARE
$$;
REVOKE ALL ON FUNCTION log_center.read_grant(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION log_center.read_grant(uuid,text) TO glowloom_app;
CREATE TABLE log_center.alert_policy(
 environment text PRIMARY KEY, enabled boolean NOT NULL DEFAULT false,
 min_tasks integer NOT NULL CHECK(min_tasks>0), failure_percent integer NOT NULL CHECK(failure_percent BETWEEN 1 AND 100),
 window_minutes integer NOT NULL CHECK(window_minutes BETWEEN 1 AND 60)
);
CREATE TABLE log_center.alert(
 environment text NOT NULL, fingerprint text NOT NULL, from_time timestamptz NOT NULL, to_time timestamptz NOT NULL,
 failed bigint NOT NULL, total bigint NOT NULL, PRIMARY KEY(environment,fingerprint,to_time)
);
GRANT SELECT ON log_center.alert_policy TO glowloom_app;
GRANT SELECT,INSERT,DELETE ON log_center.alert TO glowloom_app;
CREATE INDEX log_event_service_indexed ON log_center.event(environment,service,indexed_at DESC);

CREATE TABLE log_center.recovery_policy(environment text PRIMARY KEY,window_seconds integer NOT NULL CHECK(window_seconds BETWEEN 60 AND 86400), min_success integer NOT NULL CHECK(min_success>0));
GRANT SELECT ON log_center.recovery_policy TO glowloom_app;
CREATE INDEX log_action_case ON log_center.action(environment,audience,fingerprint,revision DESC);
