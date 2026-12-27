-- Request events are independent of the immutable business publication.
-- Only server route templates, coarse screen codes and opaque IDs cross this boundary.
CREATE TABLE data_center.activity (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), environment text NOT NULL, actor_id uuid,
 at timestamptz NOT NULL, kind text NOT NULL CHECK(kind IN ('http','view','lcp','inp','cls','js_error')),
 screen text NOT NULL DEFAULT '' CHECK(length(screen)<=40), device text NOT NULL DEFAULT '' CHECK(device IN ('','mobile','desktop')),
 endpoint text NOT NULL DEFAULT '' CHECK(length(endpoint)<=256),
 request_id uuid, status integer NOT NULL DEFAULT 0, elapsed_ms double precision NOT NULL CHECK(elapsed_ms>=0 AND elapsed_ms<'Infinity'),
 CHECK ((kind='http' AND status BETWEEN 100 AND 599 AND endpoint<>'') OR
        (kind<>'http' AND actor_id IS NOT NULL AND screen<>'' AND status=0 AND endpoint=''))
);
CREATE INDEX dc_activity_time ON data_center.activity(environment,at);
CREATE INDEX dc_activity_actor ON data_center.activity(environment,actor_id,at);
CREATE INDEX dc_activity_endpoint ON data_center.activity(environment,endpoint,at) WHERE kind='http';
CREATE INDEX dc_activity_expiry ON data_center.activity(at);
GRANT SELECT,INSERT,DELETE ON data_center.activity TO glowloom_app;
CREATE INDEX dc_ai_requests_time ON ai.request(created_at);
CREATE INDEX dc_ai_money_time ON ai.money_event(created_at) WHERE kind='settle';

-- One row per logical request. Never multiply a charge by the retry count.
-- Null means no measurement, including legacy zero TTFT placeholders.
CREATE VIEW data_center.model_usage AS
SELECT r.id,r.actor_id,r.scope_id,r.project_id,r.created_at AS at,
 coalesce(nullif(r.contract->>'name',''),m.name,r.model_id::text) AS model,
 CASE WHEN a.delivery_failed THEN 'failed' ELSE r.state END AS state,
 CASE WHEN r.state IN ('settled','released') AND r.updated_at>r.created_at
 THEN extract(epoch FROM r.updated_at-r.created_at)*1000 END AS elapsed_ms,
 a.attempts,a.sent,a.input_tokens,a.output_tokens,a.cached_tokens,a.images,a.video_ms,NULL::integer AS ttft
FROM ai.request r LEFT JOIN ai.model m ON m.id=r.model_id
CROSS JOIN LATERAL (
 SELECT count(*) AS attempts,count(*) FILTER(WHERE x.state IN ('received','reconciled','pending')) AS sent,
 (array_agg(x.receipt->>'delivery_failed'='true' ORDER BY x.number DESC))[1] AS delivery_failed,
 sum(CASE WHEN x.receipt#>>'{usage,input}' ~ '^[0-9]{1,18}$' THEN (x.receipt#>>'{usage,input}')::numeric END) AS input_tokens,
 sum(CASE WHEN x.receipt#>>'{usage,output}' ~ '^[0-9]{1,18}$' THEN (x.receipt#>>'{usage,output}')::numeric END) AS output_tokens,
 sum(CASE WHEN x.receipt#>>'{usage,cache_read}' ~ '^[0-9]{1,18}$' THEN (x.receipt#>>'{usage,cache_read}')::numeric END) AS cached_tokens,
 sum(CASE WHEN jsonb_typeof(x.receipt#>'{usage,image_pixels}')='array' THEN
   (SELECT count(*) FROM jsonb_array_elements_text(x.receipt#>'{usage,image_pixels}') pixels WHERE pixels ~ '^[1-9][0-9]*$') END) AS images,
 sum(CASE WHEN x.receipt#>>'{usage,video_duration_ms}' ~ '^[0-9]{1,18}$' THEN (x.receipt#>>'{usage,video_duration_ms}')::numeric END) AS video_ms
 FROM ai.attempt x WHERE x.request_id=r.id
) a
UNION ALL
SELECT r.id,r.actor_id,r.scope_id,r.project_id,r.created_at,r.model_code,r.state,
 nullif(r.total_latency_ms,0),a.attempts,a.sent,a.input_tokens,a.output_tokens,a.cached_tokens,NULL,NULL,a.ttft
FROM ai.gateway_request r CROSS JOIN LATERAL (
 SELECT count(*) AS attempts,count(*) FILTER(WHERE x.state IN ('succeeded','pending','failed')) AS sent,
 sum(CASE WHEN x.usage_json->>'input_tokens' ~ '^[0-9]{1,18}$' THEN (x.usage_json->>'input_tokens')::numeric END) AS input_tokens,
 sum(CASE WHEN x.usage_json->>'output_tokens' ~ '^[0-9]{1,18}$' THEN (x.usage_json->>'output_tokens')::numeric END) AS output_tokens,
 sum(CASE WHEN x.usage_json->>'cached_input_tokens' ~ '^[0-9]{1,18}$' THEN (x.usage_json->>'cached_input_tokens')::numeric END) AS cached_tokens,
 max(x.ttft_ms) FILTER(WHERE x.state='succeeded' AND x.ttft_ms>0) AS ttft
 FROM ai.gateway_attempt x WHERE x.request_id=r.id
) a;

CREATE VIEW data_center.settlements AS
SELECT e.id,e.actor_id,e.scope_id,r.project_id,e.created_at AS at,e.request_id,
 coalesce(nullif(r.contract->>'name',''),m.name,r.model_id::text) AS model,e.spent_delta
FROM ai.credit_activity e JOIN ai.request r ON r.id=e.request_id LEFT JOIN ai.model m ON m.id=r.model_id
WHERE e.kind='settle';
GRANT SELECT ON data_center.model_usage,data_center.settlements TO glowloom_app;
