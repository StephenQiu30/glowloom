-- PostgreSQL 18 complete schema, composed in dependency order for empty databases.
-- Use psql -X --single-transaction -v ON_ERROR_STOP=1 -f backend/db/schema.sql.
-- Keep definitions in their modules. Core relationships and grants follow the core tables.
-- Provision runtime roles before loading this file. See the bootstrap module.

\ir schema/00-bootstrap.sql
\ir schema/01-audit.sql
\ir schema/02-bible.sql
\ir schema/03-billing-core.sql
\ir schema/04-canvas.sql
\ir schema/05-model-catalog.sql
\ir schema/06-identity.sql
\ir schema/07-infrastructure.sql
\ir schema/08-media.sql
\ir schema/09-media-tools.sql
\ir schema/10-operations.sql
\ir schema/11-script.sql
\ir schema/12-workspace.sql
\ir schema/13-core-relationships.sql
\ir schema/14-core-access.sql
\ir schema/15-workspace-lifecycle.sql
\ir schema/16-subjects.sql
\ir schema/17-library-and-delivery.sql
\ir schema/18-agent-runtime.sql
\ir schema/19-agent-business.sql
\ir schema/20-task-runtime.sql
\ir schema/21-wallet.sql
\ir schema/22-model-pricing.sql
\ir schema/23-agent-operation-link.sql
\ir schema/24-provider-routing.sql
\ir schema/25-developer-workspace.sql
\ir schema/26-service-ownership.sql
\ir schema/27-notifications.sql
\ir schema/28-ai.sql
\ir schema/29-project-evidence.sql
\ir schema/30-diagnostics.sql
\ir schema/31-analytics.sql
\ir schema/32-canvas-authority.sql
\ir schema/33-agent-settings.sql
\ir schema/34-product-briefs.sql
\ir schema/35-scene-occurrences.sql
\ir schema/36-text-releases.sql
\ir schema/37-monitoring.sql
\ir schema/38-gateway-service.sql
