package canvascutover

import (
	"context"

	"github.com/jackc/pgx/v5"
)

const projectRegistrations = `
SELECT p.id AS project_id, p.id AS operation_id, p.initial_canvas_id AS canvas_id,
       p.org_id, p.owner_scope_id AS scope_id, p.name, 'created'::text AS state, p.create_time AS created_at
FROM workspace.project p JOIN canvas.document d ON d.id=p.initial_canvas_id AND d.project_id=p.id
`

const purgedAssets = `
SELECT DISTINCT ON (a.id) a.id AS asset_id, j.id AS purge_id, a.revision, 'purged'::text AS state, j.updated_at AS created_at
FROM media.purge_item i
JOIN media.purge_job j ON j.id=i.job_id
JOIN media.media_asset a ON a.id=i.asset_id
WHERE i.status='succeeded' AND a.is_delete
ORDER BY a.id,j.updated_at DESC,j.id
`

// The tool names and call identity are those of the current Canvas MCP contract.
// Business tool receipts remain in Backend for lineage, billing and adoption.
const legacyCanvasTools = "'create_scene','patch_nodes','delete_elements'"

const canvasReceipts = `
SELECT c.root_run_id AS run_id,c.submission_id,c.call_id::uuid,
       (a.scope->>'actor_id')::uuid AS actor_id,d.id AS document_id,c.input_hash AS input_sha256,
       jsonb_build_object('kind',c.kind,'name',c.name,'receipt_id',c.receipt_id,
         'root_run_id',c.root_run_id,'submission_id',c.submission_id,
         'call',jsonb_build_object('task_id',c.task_id,'call_id',c.call_id,
           'checkpoint_id',c.checkpoint_id,'attempt',c.attempt,
           'contract_version',c.contract_version,'input_hash',c.input_hash),
         'status',c.status,'result',c.result,'cost_micros',c.cost_micros) AS receipt
FROM agent_business.call_receipt c
JOIN agent_business.run_authorization a USING(root_run_id)
JOIN canvas.document d ON d.id=(c.result->>'canvas_id')::uuid AND d.project_id=(a.scope->>'project_id')::uuid
WHERE c.kind='tool' AND c.name IN (` + legacyCanvasTools + `) AND c.status='completed'
  AND c.attempt=1 AND c.contract_version='v1'
  AND c.task_id=c.root_run_id::text AND c.checkpoint_id=c.submission_id::text
`

// Generic Backend receipts do not include a route column. A Canvas document's
// result shape and existing document ID qualify active lifecycle receipts.
const documentReceipts = `
SELECT DISTINCT ON (r.actor_id,r.idem_key) 'creation'::text AS service_owner,
       r.id,r.actor_id,r.idem_key,r.request_hash,r.status_code,r.response_body,r.create_time,r.expires_at,r.update_time,r.is_delete
FROM infra.idempotency_record r JOIN canvas.document d ON d.id::text=r.response_body->>'id'
WHERE NOT r.is_delete AND r.expires_at>transaction_timestamp() AND r.response_body?'revision'
  AND (r.response_body->>'project_id'=d.project_id::text OR r.response_body->>'deleted'='true')
ORDER BY r.actor_id,r.idem_key,r.update_time DESC,r.id
`

func checkSourceReady(ctx context.Context, source pgx.Tx) error {
	for _, check := range []struct{ query, reason string }{
		{`SELECT 1 FROM workspace.project WHERE status IN ('copying','provisioning')`,
			"resolve in-progress project creation and copying before export"},
		{`SELECT 1 FROM workspace.project_copy_job
WHERE status IN ('queued','running','cancel_requested') OR retryable OR needs_reconciliation OR execution_unconfirmed`,
			"resolve outstanding project-copy jobs before export"},
		{`SELECT 1 FROM media.purge_job WHERE status IN ('queued','running','needs_reconciliation','cancel_requested')
OR needs_reconciliation OR execution_unconfirmed`,
			"resolve outstanding media purge jobs before export"},
		{`SELECT 1 FROM workspace.project p WHERE p.initial_canvas_id IS NOT NULL
AND NOT EXISTS(SELECT 1 FROM canvas.document d WHERE d.id=p.initial_canvas_id AND d.project_id=p.id)`,
			"a project points at a Canvas absent from the source snapshot"},
		{`SELECT 1 FROM canvas.document d LEFT JOIN workspace.project p ON p.id=d.project_id
WHERE p.id IS NULL OR p.initial_canvas_id IS NULL OR p.owner_scope_id IS NULL`,
			"a source Canvas lacks its canonical project and scope binding"},
		{`SELECT 1 FROM canvas.edge e JOIN canvas.document d ON d.id=e.document_id
LEFT JOIN canvas.node s ON s.document_id=d.id AND s.id=e.source_node_id AND NOT s.is_delete
LEFT JOIN canvas.node t ON t.document_id=d.id AND t.id=e.target_node_id AND NOT t.is_delete
WHERE NOT d.is_delete AND NOT e.is_delete AND (s.id IS NULL OR t.id IS NULL)`,
			"a live Canvas connection has an absent or removed endpoint"},
		{`SELECT 1 FROM canvas.node n JOIN canvas.document d ON d.id=n.document_id
LEFT JOIN canvas.node_input i ON i.node_id=n.id AND i.input_revision=n.input_revision
WHERE NOT d.is_delete AND NOT n.is_delete AND n.input_revision IS NOT NULL AND i.node_id IS NULL`,
			"a Canvas input revision has no immutable head"},
		{`SELECT 1 FROM canvas.collab_document c JOIN canvas.document d ON d.id=c.document_id
WHERE NOT d.is_delete AND c.content_revision<>d.revision`,
			"a collaboration head diverges from its projected document revision"},
		{`SELECT 1 FROM infra.outbox WHERE topic IN ('glowloom.canvas.collaboration_committed','glowloom.canvas.document_changed')
AND NOT is_delete AND published_at IS NULL`,
			"drain pending Canvas outbox records before export"},
		{`SELECT 1 FROM agent_business.call_receipt
WHERE kind='tool' AND name IN (` + legacyCanvasTools + `) AND status IN ('in_flight','unknown')`,
			"resolve unconfirmed Canvas tool calls before export"},
	} {
		if err := requireAbsent(ctx, source, check.query, check.reason); err != nil {
			return err
		}
	}
	return nil
}
