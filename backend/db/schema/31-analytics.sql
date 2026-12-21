-- Administrative analytics. Each publication changes facts atomically; previous versions
-- remain readable for the lifetime of a shared report. Only allowlisted fields cross domains.
CREATE SCHEMA data_center;
REVOKE ALL ON SCHEMA data_center FROM PUBLIC;
-- Import boundary for statements already verified by finance. Provision write access
-- only to the statement importer. The application cannot create or edit cash evidence.
CREATE TABLE data_center.verified_cash_receipt (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), scope_id uuid NOT NULL REFERENCES workspace.creation_scope(id),
 project_id uuid REFERENCES workspace.project(id), provider text NOT NULL, external_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('payment','refund')),currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
 minor_amount bigint NOT NULL CHECK(minor_amount>0), occurred_at timestamptz NOT NULL,
 statement_sha256 text NOT NULL CHECK(statement_sha256 ~ '^[a-f0-9]{64}$'), UNIQUE(provider,external_id,kind)
);
-- Append corrected native-currency invoices by revision. Only verified statement
-- importers may write this table. The application only sees joined attempt evidence.
CREATE TABLE data_center.verified_purchase (
 source text NOT NULL CHECK (source IN ('gateway','operation')),attempt_id uuid NOT NULL,revision bigint NOT NULL CHECK(revision>0),
 currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),amount_micros bigint NOT NULL CHECK(amount_micros>=0),
 statement_sha256 text NOT NULL CHECK(statement_sha256 ~ '^[a-f0-9]{64}$'), PRIMARY KEY(source,attempt_id,revision)
);
CREATE VIEW data_center.source_fact(kind,key,at,scope_id,project_id,actor_id,task_id,model_id,origin,modality,status,currency,amount,model_name,organization_id,space_type,artifact_key,actor_name,project_name,canvas_id,canvas_name,usage_kind)
WITH (security_barrier=true) AS
WITH skill_calls AS (
 SELECT e.run_id,e.created_at,e.event_type,
   CASE e.event_type
     WHEN 'workflow.node.completed' THEN concat(e.run_id,'/node/',e.payload->>'node_id')
     WHEN 'skill.applied' THEN concat(e.run_id,'/applied/',e.payload->>'skill_digest')
     ELSE concat(e.run_id,'/activation/',e.seq) END AS call_key,
   v.bundle->>'name' AS skill_name
 FROM agent.service_run_events e
 JOIN agent.skill_revisions v ON v.digest=e.payload->>'skill_digest'
 WHERE e.event_type IN ('skill.applied','skill.activated','workflow.node.completed')
   AND (e.event_type<>'workflow.node.completed' OR nullif(e.payload->>'node_id','') IS NOT NULL)
   AND nullif(v.bundle->>'name','') IS NOT NULL
), skill_receipts AS (
 SELECT DISTINCT ON (call_key) * FROM skill_calls ORDER BY call_key,created_at
), source(kind,key,at,scope_id,project_id,actor_id,task_id,model_id,origin,modality,status,currency,amount) AS (
SELECT 'registration'::text, x.id::text, x.create_time,
       s.id, NULL::uuid, x.id, NULL::uuid, NULL::uuid, ''::text, ''::text, ''::text, ''::text, NULL::numeric
  FROM identity."user" x LEFT JOIN workspace.creation_scope s ON s.owner_user_id=x.id WHERE NOT x.is_delete
UNION ALL
SELECT 'organization'::text, x.id::text, x.create_time,
       NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, ''::text, ''::text, ''::text, ''::text, NULL::numeric
  FROM workspace.organization x
UNION ALL
SELECT 'team'::text, x.id::text, x.create_time,
       s.id, NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, ''::text, ''::text, x.status, ''::text, NULL::numeric
  FROM workspace.team x LEFT JOIN workspace.creation_scope s ON s.team_id=x.id
UNION ALL
SELECT 'member'::text, concat(x.team_id,'/',x.user_id)::text, x.joined_at,
       s.id, NULL::uuid, x.user_id, NULL::uuid, NULL::uuid, ''::text, ''::text, x.status, ''::text, NULL::numeric
  FROM workspace.team_member x JOIN workspace.creation_scope s ON s.team_id=x.team_id
UNION ALL
SELECT 'project'::text, x.id::text, x.create_time,
       x.owner_scope_id, x.id, x.owner_id, NULL::uuid, NULL::uuid, ''::text, ''::text, x.status, ''::text, NULL::numeric
  FROM workspace.project x WHERE NOT x.is_delete
UNION ALL
SELECT 'canvas'::text, x.id::text, x.create_time,
       p.owner_scope_id, x.project_id, NULL::uuid, NULL::uuid, NULL::uuid, ''::text, x.kind, ''::text, ''::text, NULL::numeric
  FROM canvas.document x JOIN workspace.project p ON p.id=x.project_id WHERE NOT x.is_delete
UNION ALL
SELECT 'manual'::text, x.id::text, x.create_time,
       p.owner_scope_id, d.project_id, x.create_by, NULL::uuid, NULL::uuid, 'canvas', ''::text, ''::text, ''::text, NULL::numeric
  FROM canvas.command_log x JOIN canvas.document d ON d.id=x.document_id JOIN workspace.project p ON p.id=d.project_id WHERE NOT x.is_delete AND x.create_by IS NOT NULL
UNION ALL
SELECT 'operation'::text, o.id::text, o.confirmed_at,
       p.owner_scope_id, o.project_id, o.confirmed_by, o.id, o.model_profile_version_id, o.origin, o.capability, CASE o.status WHEN 'completed' THEN 'success' ELSE o.status END, ''::text, NULL::numeric
  FROM operation.operation o JOIN workspace.project p ON p.id=o.project_id WHERE o.confirmed_at IS NOT NULL AND NOT o.is_delete
UNION ALL
SELECT 'request'::text, r.id::text, r.created_at,
       r.scope_id, r.project_id, r.actor_id, r.id, r.model_id, r.origin, coalesce(r.contract->>'capability',m.document->>'capability'), CASE WHEN (r.state IN ('settled','released') AND EXISTS(SELECT 1 FROM ai.attempt t WHERE t.request_id=r.id AND t.receipt->>'delivery_failed'='true' AND t.number=(SELECT max(z.number) FROM ai.attempt z WHERE z.request_id=r.id))) THEN 'failed' WHEN r.state='settled' THEN 'success' ELSE r.state END, ''::text, NULL::numeric
  FROM ai.request r LEFT JOIN ai.model m ON m.id=r.model_id
UNION ALL
SELECT 'output'::text, x.id::text, x.create_time,
       p.owner_scope_id, o.project_id, o.confirmed_by, o.id, o.model_profile_version_id, o.origin, o.capability,
       CASE WHEN NOT o.is_delete AND o.confirmed_at IS NOT NULL AND (
          (a.origin='generated' AND a.source_operation_id=o.id AND a.status='ready' AND NOT a.is_delete
           AND a.moderation_status IN ('passed','skipped') AND a.byte_size>0 AND a.kind=split_part(o.capability,'.',1)) OR
          (o.status='completed' AND split_part(o.capability,'.',1) IN ('text','document')
           AND jsonb_typeof(x.json_payload->'text')='string' AND (x.json_payload->>'text') ~ '[^[:space:]]')
       ) THEN 'ready' ELSE '' END, ''::text, NULL::numeric
  FROM operation.operation_output x JOIN operation.operation o ON o.id=x.operation_id JOIN workspace.project p ON p.id=o.project_id
  LEFT JOIN media.media_asset a ON a.id=x.media_asset_id
  WHERE NOT x.is_delete AND x.moderation_status IN ('passed','skipped') AND (x.json_payload IS NOT NULL OR x.media_asset_id IS NOT NULL)
UNION ALL
SELECT 'ai_output'::text, x.asset_id::text, x.updated_at,
       r.scope_id, r.project_id, r.actor_id, r.id, r.model_id, r.origin, coalesce(r.contract->>'capability',m.document->>'capability'),
       CASE WHEN a.origin='generated' AND a.source_ai_request_id=r.id AND a.status='ready' AND NOT a.is_delete
          AND a.moderation_status IN ('passed','skipped') AND a.byte_size>0 AND a.kind=x.kind
          AND a.kind=split_part(coalesce(r.contract->>'capability',m.document->>'capability'),'.',1) THEN 'ready' ELSE '' END, ''::text, NULL::numeric
  FROM ai.output x JOIN ai.request r ON r.id=x.request_id LEFT JOIN ai.model m ON m.id=r.model_id
  LEFT JOIN media.media_asset a ON a.id=x.asset_id WHERE x.state='ready'
UNION ALL
SELECT 'conversation_run',r.id::text,r.created_at,s.scope_id,s.project_id,s.actor_id,r.id,NULL,'agent','text.generate',
       CASE r.status WHEN 'completed' THEN 'success' ELSE r.status END,'',NULL
 FROM agent.service_runs r JOIN agent.service_sessions s ON s.id=r.session_id
 JOIN agent_business.run_authorization a ON a.root_run_id=r.id AND a.session_id=s.id
 WHERE a.goal_contract->>'kind'='chat' AND r.retry_of_run_id IS NULL
UNION ALL
SELECT 'agent_text',x.message_id::text,x.created_at,s.scope_id,s.project_id,s.actor_id,r.id,NULL,'agent','text.generate','ready','',NULL
 FROM agent.service_public_messages x JOIN agent.service_runs r ON r.id=x.run_id JOIN agent.service_sessions s ON s.id=r.session_id
 WHERE x.kind='assistant' AND x.part_index=0 AND x.content ~ '[^[:space:]]' AND r.status='completed'
   AND EXISTS (SELECT 1 FROM agent.service_run_events e WHERE e.run_id=r.id AND e.event_type='run.completed'
      AND NOT (e.payload ?| ARRAY['episode_storyboard','shot_field_proposal','canvas_draft']))
UNION ALL
SELECT 'execution_coverage','v1','2000-01-01 00:00:00+00'::timestamptz,NULL,NULL,NULL,NULL,NULL,'','','','',NULL
UNION ALL
SELECT 'task_usage_coverage','v1','2000-01-01 00:00:00+00'::timestamptz,NULL,NULL,NULL,NULL,NULL,'','','','',NULL
UNION ALL
SELECT 'adoption'::text, concat(x.actor_id,'/',x.request_id)::text, x.created_at,
       p.owner_scope_id, x.project_id, x.actor_id, NULL::uuid, NULL::uuid, ''::text, ''::text, ''::text, ''::text, NULL::numeric
  FROM script.review_command x JOIN workspace.project p ON p.id=x.project_id WHERE x.action='adopt'
UNION ALL
SELECT 'reuse'::text, x.id::text, x.create_time,
       p.owner_scope_id, o.project_id, o.confirmed_by, o.id, o.model_profile_version_id, o.origin, o.capability, ''::text, ''::text, NULL::numeric
  FROM operation.operation_input x JOIN operation.operation o ON o.id=x.operation_id JOIN workspace.project p ON p.id=o.project_id JOIN media.media_asset a ON a.id=x.media_asset_id WHERE NOT x.is_delete AND (a.source_operation_id IS NOT NULL OR a.source_ai_request_id IS NOT NULL)
UNION ALL
SELECT 'work'::text, x.id::text, x.created_at,
       x.scope_id, x.project_id, x.actor_id, x.operation_id, NULL::uuid, ''::text, ''::text, ''::text, ''::text, NULL::numeric
  FROM operation.published_work x
UNION ALL
SELECT 'ai_work'::text, x.id::text, x.created_at,
       x.scope_id, x.project_id, x.actor_id, x.request_id, NULL::uuid, ''::text, ''::text, ''::text, ''::text, NULL::numeric
  FROM ai.work x
UNION ALL
SELECT 'delivery'::text, x.id::text, x.updated_at,
       p.owner_scope_id, x.project_id, x.actor_id, NULL::uuid, NULL::uuid, ''::text, x.output_kind, ''::text, ''::text, NULL::numeric
  FROM mediatool.export_job x JOIN workspace.project p ON p.id=x.project_id WHERE x.status='succeeded' AND x.sha256 IS NOT NULL
UNION ALL
SELECT 'asset'::text, x.id::text, x.create_time,
       coalesce(p.owner_scope_id,s.id), x.project_id, x.personal_actor_id, NULL::uuid, NULL::uuid, x.origin, x.kind, x.status, ''::text, NULL::numeric
  FROM media.media_asset x LEFT JOIN workspace.project p ON p.id=x.project_id LEFT JOIN workspace.creation_scope s ON s.owner_user_id=x.personal_actor_id WHERE NOT x.is_delete
UNION ALL
SELECT 'subject'::text, x.id::text, x.created_at,
       x.owner_scope_id, NULL::uuid, x.created_by, NULL::uuid, NULL::uuid, ''::text, ''::text, ''::text, ''::text, NULL::numeric
  FROM subject.subject_version x
UNION ALL
SELECT 'agent'::text, x.id::text, x.created_at,
       s.scope_id, s.project_id, s.actor_id, NULL::uuid, NULL::uuid, ''::text, ''::text, x.status, ''::text, x.used_tool_steps
  FROM agent.service_runs x JOIN agent.service_sessions s ON s.id=x.session_id
UNION ALL
SELECT 'model'::text, x.id::text, x.created_at,
       NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, x.id, ''::text, x.document->>'capability', CASE WHEN x.enabled THEN 'enabled' ELSE 'disabled' END, ''::text, NULL::numeric
  FROM ai.model x
UNION ALL
SELECT 'model',x.id::text,x.created_at,NULL,NULL,NULL,NULL,x.id,'',
       CASE x.capability WHEN 'chat' THEN 'text.generate' ELSE x.capability||'.generate' END,
       CASE WHEN x.enabled AND x.archived_at IS NULL THEN 'enabled' ELSE 'disabled' END,'',NULL::numeric
  FROM ai.logical_model x WHERE x.current_release_id IS NOT NULL
UNION ALL
SELECT 'provider'::text, x.id::text, x.create_time,
       NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, ''::text, ''::text, ''::text, ''::text, NULL::numeric
  FROM catalog.provider x WHERE NOT x.is_delete
UNION ALL
SELECT 'attempt'::text, x.id::text, x.started_at,
       r.scope_id, r.project_id, r.actor_id, r.id, r.model_id, r.origin, coalesce(r.contract->>'capability',m.document->>'capability'), x.state, ''::text, NULL::numeric
  FROM ai.attempt x JOIN ai.request r ON r.id=x.request_id LEFT JOIN ai.model m ON m.id=r.model_id
UNION ALL
SELECT 'purchase',x.id::text,r.created_at,r.scope_id,r.project_id,r.actor_id,r.id,r.model_id,r.origin,coalesce(r.contract->>'capability',m.document->>'capability'),
       CASE WHEN invoice.amount_micros IS NOT NULL THEN 'verified' WHEN x.state='not_sent' THEN 'not_sent'
            WHEN x.contract#>>'{purchase,currency}'='CNY' AND native.cny_micros IS NOT NULL THEN 'verified' ELSE 'pending' END,
       coalesce(invoice.currency,x.contract#>>'{purchase,currency}'),
       coalesce(invoice.amount_micros,CASE WHEN x.contract#>>'{purchase,currency}'='CNY' THEN native.cny_micros END)
 FROM ai.attempt x JOIN ai.request r ON r.id=x.request_id LEFT JOIN ai.model m ON m.id=r.model_id
 LEFT JOIN ai.reconciliation c ON c.attempt_id=x.id AND c.request_id=r.id
 LEFT JOIN LATERAL (SELECT currency,amount_micros FROM data_center.verified_purchase
     WHERE source='gateway' AND attempt_id=x.id ORDER BY revision DESC LIMIT 1) invoice ON true
 CROSS JOIN LATERAL (SELECT CASE
     WHEN c.evidence->>'not_charged'='true' THEN 0::numeric
     WHEN c.evidence->>'purchase_micros' ~ '^[0-9]{1,19}$' AND (c.evidence->>'reported_invoice'='true' OR
        (x.receipt->>'purchase_pending'='true' AND c.evidence->'usage' IS NOT NULL))
       THEN (c.evidence->>'purchase_micros')::numeric
     WHEN x.receipt->>'purchase_micros' ~ '^[0-9]{1,19}$' AND coalesce(x.receipt->>'purchase_pending','false')='false'
       AND coalesce(x.receipt->>'purchase_estimated','false')='false' AND coalesce(x.receipt->>'pending','false')='false'
       AND x.state IN ('received','reconciled') THEN (x.receipt->>'purchase_micros')::numeric END AS cny_micros) native
UNION ALL
SELECT 'legacy_purchase',x.id::text,o.confirmed_at,p.owner_scope_id,o.project_id,o.confirmed_by,o.id,o.model_profile_version_id,o.origin,o.capability,
       CASE WHEN invoice.amount_micros IS NOT NULL OR (x.procurement_cost_micros IS NOT NULL AND v.currency='CNY') THEN 'verified' ELSE 'pending' END,
       coalesce(invoice.currency,v.currency::text),coalesce(invoice.amount_micros,CASE WHEN v.currency='CNY' THEN x.procurement_cost_micros END)
 FROM operation.provider_call x JOIN operation.operation o ON o.id=x.operation_id JOIN workspace.project p ON p.id=o.project_id
 LEFT JOIN operation.route_delivery d ON d.operation_id=o.id LEFT JOIN catalog.price_rule_version v ON v.id=d.procurement_price_id
 LEFT JOIN LATERAL (SELECT currency,amount_micros FROM data_center.verified_purchase
     WHERE source='operation' AND attempt_id=x.id ORDER BY revision DESC LIMIT 1) invoice ON true
 WHERE NOT x.is_delete AND o.confirmed_at IS NOT NULL AND x.action IN ('submit','llm')
UNION ALL
SELECT 'credits'::text, x.id::text, x.created_at,
       x.scope_id, r.project_id, x.actor_id, r.id, r.model_id, r.origin, ''::text, x.kind, 'credit', CASE x.kind WHEN 'settle' THEN x.spent_delta WHEN 'freeze' THEN x.held_delta ELSE x.available_delta END
  FROM ai.money_event x LEFT JOIN ai.request r ON r.id=x.request_id
UNION ALL
SELECT 'wallet'::text, x.id::text, x.created_at,
       x.scope_id, b.project_id, NULL::uuid, b.operation_id, NULL::uuid, ''::text, ''::text, x.kind, 'credit_micro', x.redeemed_delta_micros
  FROM billing.wallet_entry x LEFT JOIN billing.reservation b ON b.id=x.reservation_id
UNION ALL
SELECT 'notification'::text, x.id::text, x.occurred_at,
       s.id, NULL::uuid, x.account_id, NULL::uuid, NULL::uuid, ''::text, ''::text, CASE WHEN x.read_at IS NULL THEN 'unread' ELSE 'read' END, ''::text, NULL::numeric
  FROM identity.notification_inbox x LEFT JOIN workspace.creation_scope s ON s.owner_user_id=x.account_id WHERE x.inbox_seq IS NOT NULL
UNION ALL
SELECT 'audit'::text, x.id::text, x.create_time,
       p.owner_scope_id, x.project_id, x.actor_id, NULL::uuid, NULL::uuid, ''::text, ''::text, x.actor_kind, ''::text, NULL::numeric
  FROM audit.audit_log x LEFT JOIN workspace.project p ON p.id=x.project_id WHERE NOT x.is_delete
UNION ALL
SELECT 'cash', x.id::text,x.occurred_at,x.scope_id,x.project_id,NULL,NULL,NULL,'','',x.kind,x.currency,x.minor_amount FROM data_center.verified_cash_receipt x
UNION ALL
SELECT 'supplier', x.id::text,x.verified_at,NULL,NULL,NULL,NULL,NULL,'','',x.provider,'',NULL FROM ai.supplier_account x
UNION ALL
SELECT 'route_price',concat(x.route_id,'/',x.version),x.created_at,NULL,NULL,x.actor_id,NULL,r.model_id,'','',x.version::text,x.price->>'currency',NULL
 FROM ai.route_purchase x JOIN ai.route r ON r.id=x.route_id
UNION ALL
SELECT 'sale_price',concat(x.model_id,'/',x.version),x.created_at,NULL,NULL,x.actor_id,NULL,x.model_id,'','',x.version::text,x.price->>'currency',NULL FROM ai.model_sale x
UNION ALL
SELECT 'announcement',x.id::text,x.created_at,NULL,NULL,x.created_by,NULL,NULL,'','',CASE WHEN x.enabled THEN 'enabled' ELSE 'disabled' END,'',NULL FROM identity.announcement x WHERE x.deleted_at IS NULL
UNION ALL
SELECT 'space',s.id::text,s.create_time,s.id,NULL,s.owner_user_id,NULL,NULL,'','',s.kind,'',NULL FROM workspace.creation_scope s
UNION ALL
SELECT 'collaboration',concat(x.document_id,'/',x.epoch,'/',x.commit_seq),x.created_at,p.owner_scope_id,d.project_id,x.actor_id,NULL,NULL,'canvas',d.kind,'accepted','',NULL
 FROM canvas.collab_update x JOIN canvas.document d ON d.id=x.document_id JOIN workspace.project p ON p.id=d.project_id
UNION ALL
SELECT 'manual_result',x.id::text,x.created_at,p.owner_scope_id,d.project_id,x.actor_id,NULL,NULL,'canvas',d.kind,'saved','',NULL
 FROM canvas.collab_version x JOIN canvas.document d ON d.id=x.document_id JOIN workspace.project p ON p.id=d.project_id
UNION ALL
SELECT 'conversation',x.id::text,x.created_at,x.scope_id,x.project_id,x.actor_id,NULL,NULL,'agent','','started','',NULL FROM agent.service_sessions x
UNION ALL
SELECT 'skill',concat(r.id,'/',v.digest),r.created_at,s.scope_id,s.project_id,s.actor_id,NULL,NULL,'agent','','used','',NULL
 FROM agent.service_runs r JOIN agent.service_sessions s ON s.id=r.session_id
 CROSS JOIN LATERAL (SELECT DISTINCT value AS digest FROM jsonb_array_elements_text(r.skill_revisions) WHERE value ~ '^[a-f0-9]{64}$') v
UNION ALL
SELECT 'skill_call',x.call_key,x.created_at,s.scope_id,s.project_id,s.actor_id,r.id,NULL,'agent','',x.event_type,'',NULL
 FROM skill_receipts x JOIN agent.service_runs r ON r.id=x.run_id JOIN agent.service_sessions s ON s.id=r.session_id
UNION ALL
SELECT 'knowledge',x.id::text,l.create_time,p.owner_scope_id,k.project_id,x.requested_by,NULL,NULL,'','','' || x.status,'',NULL
 FROM workspace.project_text_version x JOIN workspace.project_text_source k ON k.id=x.source_id JOIN media.library_item l ON l.id=k.id JOIN workspace.project p ON p.id=k.project_id
UNION ALL
SELECT 'settings',x.revision::text,x.update_time,NULL,NULL,x.updated_by,NULL,NULL,'','','effective','',NULL FROM identity.platform_settings x
UNION ALL
SELECT 'release',x.id::text,x.create_time,NULL,NULL,NULL,NULL,x.model_version_id,'','',x.status,'',NULL FROM catalog.model_release x

UNION ALL
SELECT 'display',concat(x.account_id,'/',x.announcement_id,'/',md5(x.scope_key)),coalesce(x.shown_at,x.dismissed_at),s.id,NULL,x.account_id,NULL,NULL,'','',CASE WHEN x.dismissed_at IS NULL THEN 'shown' ELSE 'dismissed' END,'',NULL
 FROM identity.notification_display_receipt x LEFT JOIN workspace.creation_scope s ON s.owner_user_id=x.account_id
 WHERE coalesce(x.shown_at,x.dismissed_at) IS NOT NULL

UNION ALL
SELECT 'timing',r.id::text,r.created_at,r.scope_id,r.project_id,r.actor_id,r.id,r.model_id,r.origin,coalesce(r.contract->>'capability',m.document->>'capability'),r.state,'ms',floor(extract(epoch FROM (r.updated_at-r.created_at))*1000)
 FROM ai.request r LEFT JOIN ai.model m ON m.id=r.model_id WHERE r.state IN ('settled','released') AND r.updated_at>=r.created_at
UNION ALL
SELECT 'operation_timing',o.id::text,o.confirmed_at,p.owner_scope_id,o.project_id,o.confirmed_by,o.id,o.model_profile_version_id,o.origin,o.capability,o.status,'ms',floor(extract(epoch FROM (o.finished_at-o.confirmed_at))*1000)
 FROM operation.operation o JOIN workspace.project p ON p.id=o.project_id WHERE NOT o.is_delete AND o.status IN ('completed','failed') AND o.finished_at>=o.confirmed_at
UNION ALL
SELECT 'legacy_attempt',x.id::text,x.create_time,p.owner_scope_id,o.project_id,o.confirmed_by,o.id,o.model_profile_version_id,o.origin,o.capability,x.outcome,'',NULL
 FROM operation.provider_call x JOIN operation.operation o ON o.id=x.operation_id JOIN workspace.project p ON p.id=o.project_id WHERE NOT x.is_delete AND x.action IN ('submit','llm') AND o.confirmed_at IS NOT NULL

), artifact_links(kind,key,artifact_key) AS (
 SELECT 'output',id::text,coalesce(media_asset_id,id)::text FROM operation.operation_output
 UNION ALL SELECT 'skill_call',call_key,skill_name FROM skill_receipts
 UNION ALL SELECT 'work',id::text,media_asset_id::text FROM operation.published_work
 UNION ALL SELECT 'ai_work',id::text,asset_id::text FROM ai.work
 UNION ALL SELECT 'reuse',id::text,media_asset_id::text FROM operation.operation_input WHERE media_asset_id IS NOT NULL
 UNION ALL SELECT 'delivery',e.id::text,v.id::text FROM mediatool.export_job e JOIN canvas.collab_version v ON v.document_id=e.canvas_id AND v.revision=e.source_revision WHERE e.status='succeeded'
)
SELECT s.*,coalesce(m.name,lm.name,mp.display_name),coalesce(cs.physical_scope_id,CASE WHEN s.kind='organization' THEN s.key::uuid END),cs.kind,coalesce(l.artifact_key,CASE WHEN s.kind IN ('ai_output','agent_text','manual_result') THEN s.key END),
 CASE WHEN usage.kind IS NOT NULL THEN u.display_name END,
 CASE WHEN usage.kind IS NOT NULL THEN p.name END,
 CASE WHEN usage.kind IS NOT NULL THEN d.id END,
 CASE WHEN usage.kind IS NOT NULL THEN d.name END,
 usage.kind
 FROM source s
 LEFT JOIN artifact_links l ON l.kind=s.kind AND l.key=s.key
 LEFT JOIN workspace.creation_scope cs ON cs.id=s.scope_id
 LEFT JOIN ai.model m ON m.id=s.model_id
 LEFT JOIN ai.logical_model lm ON lm.id=s.model_id
 LEFT JOIN catalog.model_profile_version v ON v.id=s.model_id LEFT JOIN catalog.model_profile mp ON mp.id=v.model_profile_id
 LEFT JOIN operation.operation usage_op ON s.kind='operation' AND usage_op.id=s.task_id
 LEFT JOIN ai.request usage_request ON s.kind='request' AND usage_request.id=s.task_id
 LEFT JOIN agent.service_runs usage_run ON usage_run.id=CASE WHEN s.kind='conversation_run' THEN s.task_id ELSE usage_request.run_id END
 LEFT JOIN agent.service_sessions usage_session ON usage_session.id=usage_run.session_id
   AND usage_session.scope_id=s.scope_id AND usage_session.project_id=s.project_id AND usage_session.actor_id=s.actor_id
 LEFT JOIN LATERAL (SELECT CASE
   WHEN s.kind='conversation_run' THEN 'text'
   WHEN s.kind IN ('request','operation') AND s.origin<>'upload' AND s.status NOT IN ('draft','quoted','expired')
    AND (split_part(s.modality,'.',1) IN ('image','video')
      OR (split_part(s.modality,'.',1)='text' AND usage_request.run_id IS NULL))
    THEN split_part(s.modality,'.',1) END AS kind) usage ON true
 LEFT JOIN identity."user" u ON usage.kind IS NOT NULL AND u.id=s.actor_id AND NOT u.is_delete
 LEFT JOIN workspace.project p ON usage.kind IS NOT NULL AND p.id=s.project_id AND p.owner_scope_id=s.scope_id AND NOT p.is_delete
 LEFT JOIN canvas.document d ON d.project_id=p.id AND NOT d.is_delete AND
   (d.id=usage_session.canvas_id OR
    d.id=CASE WHEN pg_input_is_valid(usage_op.source_context->>'canvas_id','uuid') THEN (usage_op.source_context->>'canvas_id')::uuid END);

CREATE TABLE data_center.publication (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, as_of timestamptz NOT NULL, metric_version text NOT NULL);
CREATE TABLE data_center.fact (
 kind text NOT NULL,key text NOT NULL,at timestamptz NOT NULL,scope_id uuid,project_id uuid,actor_id uuid,
 task_id uuid,model_id uuid,origin text,modality text,status text,currency text,amount numeric,model_name text,organization_id uuid,space_type text,artifact_key text,
 actor_name text,project_name text,canvas_id uuid,canvas_name text,usage_kind text,
 since bigint NOT NULL REFERENCES data_center.publication(id),until bigint REFERENCES data_center.publication(id),
 PRIMARY KEY(kind,key,since), CHECK(until IS NULL OR until>since)
);
CREATE UNIQUE INDEX dc_current ON data_center.fact(kind,key) WHERE until IS NULL;
CREATE INDEX dc_first_publication ON data_center.fact(since);
CREATE INDEX dc_closed_publication ON data_center.fact(until) WHERE until IS NOT NULL;
CREATE INDEX dc_publication_time ON data_center.publication(as_of);
CREATE INDEX dc_usage_window ON data_center.fact(at,scope_id) WHERE usage_kind IS NOT NULL;
CREATE INDEX dc_window ON data_center.fact(at,kind);
CREATE INDEX dc_org_window ON data_center.fact(organization_id,at);
CREATE INDEX dc_scope_window ON data_center.fact(scope_id,at);
CREATE INDEX dc_project_window ON data_center.fact(project_id,at);
CREATE INDEX dc_activity ON data_center.fact(actor_id,at) WHERE kind IN ('manual','operation','request');
CREATE TABLE data_center.grant_scope (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_id uuid NOT NULL,scope_id uuid,project_id uuid,organization_id uuid,
 details boolean NOT NULL DEFAULT false,finance boolean NOT NULL DEFAULT false,exportable boolean NOT NULL DEFAULT false,
 UNIQUE NULLS NOT DISTINCT(actor_id,scope_id,project_id,organization_id)
);
CREATE FUNCTION data_center.permissions(who uuid) RETURNS SETOF data_center.grant_scope
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT * FROM data_center.grant_scope WHERE actor_id=who FOR SHARE $$;
REVOKE ALL ON FUNCTION data_center.permissions(uuid) FROM PUBLIC;
CREATE TABLE data_center.reference (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL, purpose text NOT NULL CHECK(purpose IN ('fixed','rolling','export')),
 criteria jsonb NOT NULL, generation bigint REFERENCES data_center.publication(id), created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL, UNIQUE(actor_id,purpose,criteria,generation)
);
CREATE INDEX dc_reference_generation ON data_center.reference(generation);
CREATE TABLE data_center.audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,actor_id uuid NOT NULL,reference_id uuid,
 action text NOT NULL,at timestamptz NOT NULL DEFAULT now());
GRANT USAGE ON SCHEMA data_center TO glowloom_app;
GRANT EXECUTE ON FUNCTION data_center.permissions(uuid) TO glowloom_app;
GRANT SELECT ON data_center.source_fact TO glowloom_app;
GRANT SELECT,INSERT,DELETE ON data_center.publication,data_center.reference TO glowloom_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON data_center.fact TO glowloom_app;
GRANT INSERT ON data_center.audit TO glowloom_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA data_center TO glowloom_app;
-- End administrative analytics.
