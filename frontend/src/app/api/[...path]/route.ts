import { bffLoggingEnabled, recordBffResponse } from "./log-center-emitter";
import { getBackendOrigin } from "@/server/backend-origin";

const identityUUID =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const taskUsageQuery = [
  "from",
  "to",
  "zone",
  "kind",
  "search",
  "generation",
  "page",
];

// Explicit current identity contracts. Adding a handler requires a reviewed entry here.
const identityRoutes: {
  pattern: string;
  methods: string[];
  query: string[];
}[] = [
  {
    pattern: "platform/data-center",
    methods: ["GET"],
    query: [
      "from",
      "to",
      "zone",
      "compare",
      "organization",
      "space_type",
      "scope",
      "project",
      "origin",
      "model",
      "modality",
      "dimension",
      "unit",
      "interval",
      "metric",
      "group",
      "day",
      "period",
      "lookup",
      "window",
      "generation",
      "page",
    ],
  },
  {
    pattern: "platform/data-center/task-usage",
    methods: ["GET"],
    query: [
      ...taskUsageQuery,
      "organization",
      "space_type",
      "scope",
      "project",
      "origin",
      "model",
      "modality",
    ],
  },
  { pattern: "platform/data-center/views", methods: ["POST"], query: [] },
  {
    pattern: `platform/data-center/(views|exports)/${identityUUID}`,
    methods: ["GET"],
    query: [],
  },
  { pattern: "me/profile-share", methods: ["GET"], query: [] },
  { pattern: "shared-profiles/[A-Za-z0-9_-]{64}", methods: ["GET"], query: [] },
  { pattern: "announcements/public", methods: ["GET"], query: [] },
  { pattern: "skills/catalog", methods: ["GET"], query: [] },
  {
    pattern: "notifications",
    methods: ["GET"],
    query: ["limit", "cursor", "category", "unread_only", "from", "to"],
  },
  { pattern: "notifications/(summary|display)", methods: ["GET"], query: [] },
  {
    pattern: `notifications/display/${identityUUID}/[1-9][0-9]*`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: "notifications/(read-all|display/ack)",
    methods: ["POST"],
    query: [],
  },
  { pattern: `notifications/${identityUUID}`, methods: ["GET"], query: [] },
  {
    pattern: `notifications/${identityUUID}/read`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: "platform/notifications",
    methods: ["GET", "POST"],
    query: [
      "limit",
      "cursor",
      "search",
      "status",
      "placement",
      "audience",
      "from",
      "to",
    ],
  },
  {
    pattern: `platform/notifications/${identityUUID}`,
    methods: ["GET", "PUT"],
    query: [],
  },
  {
    pattern: `platform/notifications/${identityUUID}/audit`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `platform/notifications/${identityUUID}/publish`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `platform/notifications/${identityUUID}/delete`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `platform/notifications/${identityUUID}/enabled`,
    methods: ["PATCH"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/voice-library`,
    methods: ["GET", "POST"],
    query: ["cursor"],
  },
  {
    pattern: `projects/${identityUUID}/voice-library/${identityUUID}`,
    methods: ["PATCH"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/system-voices`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/system-voices/[a-zA-Z0-9_-]{1,128}/favorite`,
    methods: ["PUT"],
    query: [],
  },

  { pattern: `sessions`, methods: ["POST"], query: [] },
  { pattern: `session/refresh`, methods: ["POST"], query: [] },
  { pattern: `session`, methods: ["GET"], query: [] },
  { pattern: `auth-policy`, methods: ["GET"], query: [] },
  { pattern: `registrations`, methods: ["POST"], query: [] },
  {
    pattern: `registrations/${identityUUID}/(resend|verify|complete)`,
    methods: ["POST"],
    query: [],
  },
  { pattern: `password-resets`, methods: ["POST"], query: [] },
  { pattern: `password-resets/complete`, methods: ["POST"], query: [] },
  { pattern: `me`, methods: ["GET", "PATCH"], query: [] },
  { pattern: `me/avatar`, methods: ["GET"], query: [] },
  { pattern: `me/avatar/uploads`, methods: ["POST"], query: [] },
  { pattern: `admin/provider-logos`, methods: ["POST"], query: [] },
  { pattern: `provider-logos/${identityUUID}`, methods: ["GET"], query: [] },
  { pattern: `me/email-change`, methods: ["POST"], query: [] },
  {
    pattern: `me/email-change/${identityUUID}`,
    methods: ["DELETE"],
    query: [],
  },
  {
    pattern: `me/email-change/${identityUUID}/(verify|complete)`,
    methods: ["POST"],
    query: [],
  },
  { pattern: `me/preferences`, methods: ["GET", "PATCH"], query: [] },
  { pattern: `me/(reauthentication|password)`, methods: ["POST"], query: [] },
  { pattern: `me/sessions`, methods: ["GET"], query: [] },
  { pattern: `me/sessions/revoke-others`, methods: ["POST"], query: [] },
  { pattern: `sessions/${identityUUID}`, methods: ["DELETE"], query: [] },
  {
    pattern: `me/deletion(/(preview|challenge))?`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `me/security-events`,
    methods: ["GET"],
    query: ["cursor", "limit", "action", "from", "to"],
  },
  {
    pattern: `platform/billing/scopes/${identityUUID}/credit-commands`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `platform/billing/scopes/${identityUUID}/credit-commands/${identityUUID}`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `platform/billing/scopes/${identityUUID}/wallet`,
    methods: ["GET"],
    query: ["cursor"],
  },
  {
    pattern: `platform/user-statistics`,
    methods: ["GET"],
    query: [
      "search",
      "status",
      "platform_role",
      "verified",
      "in_team",
      "order",
      "from",
      "to",
    ],
  },
  { pattern: `platform/user-exports`, methods: ["POST"], query: [] },
  {
    pattern: `platform/user-exports/${identityUUID}(/download)?`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `teams/${identityUUID}/task-usage`,
    methods: ["GET"],
    query: taskUsageQuery,
  },
  {
    pattern: `teams/${identityUUID}/member-statistics`,
    methods: ["GET"],
    query: ["search", "status", "role", "from", "to"],
  },
  {
    pattern: `teams/${identityUUID}/member-exports`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `teams/${identityUUID}/member-exports/${identityUUID}(/download)?`,
    methods: ["GET"],
    query: [],
  },
  { pattern: `me/spaces`, methods: ["GET"], query: [] },
  {
    pattern: `me/authority-proposals`,
    methods: ["GET"],
    query: ["cursor", "limit", "status"],
  },
  {
    pattern: `me/authority-proposals/${identityUUID}/(accept|decline)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `platform/users`,
    methods: ["GET"],
    query: [
      "limit",
      "cursor",
      "search",
      "status",
      "platform_role",
      "order",
      "verified",
      "in_team",
      "from",
      "to",
    ],
  },
  { pattern: `platform/users/${identityUUID}`, methods: ["GET"], query: [] },
  {
    pattern: `platform/users/${identityUUID}/commands/${identityUUID}`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `platform/users/${identityUUID}/(disable|delete|enable|unlock|revoke-admin|revoke-sessions|profile-reset|password-reset)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `platform/teams`,
    methods: ["GET"],
    query: [
      "cursor",
      "limit",
      "id",
      "search",
      "status",
      "administrator_id",
      "created_from",
      "created_to",
      "governance_blocked",
    ],
  },
  {
    pattern: `platform/teams/${identityUUID}`,
    methods: ["GET", "PATCH"],
    query: [],
  },
  {
    pattern: `platform/teams/${identityUUID}/avatar`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `platform/teams/${identityUUID}/(suspend|restore)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `platform/teams/${identityUUID}/invitations/${identityUUID}/revoke`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `platform/teams/${identityUUID}/invitations`,
    methods: ["GET", "POST"],
    query: ["cursor", "limit", "status"],
  },
  { pattern: `teams/${identityUUID}/avatar`, methods: ["GET"], query: [] },
  {
    pattern: `teams/${identityUUID}/members/${identityUUID}/avatar`,
    methods: ["GET"],
    query: [],
  },
  { pattern: `platform/settings`, methods: ["GET", "PATCH"], query: [] },
  {
    pattern: `platform/admin-grants`,
    methods: ["GET", "POST"],
    query: ["cursor", "limit", "status"],
  },
  {
    pattern: `platform/admin-grants/${identityUUID}/cancel`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `platform/teams/${identityUUID}/admin-transfers`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: "platform/log-center(/export)?",
    methods: ["GET"],
    query: [
      "environment",
      "lookup",
      "group",
      "from",
      "to",
      "service",
      "outcome",
      "min_ms",
      "q",
      "cursor",
    ],
  },
  {
    pattern: "platform/log-center/analytics",
    methods: ["GET"],
    query: ["environment", "from", "to", "service", "outcome"],
  },
  {
    pattern: "platform/log-center/investigations",
    methods: ["POST"],
    query: [],
  },
  {
    pattern: "platform/diagnostics/overview",
    methods: ["GET"],
    query: ["from", "to", "service", "level", "request_id", "trace_id"],
  },
  {
    pattern: "platform/diagnostics/logs",
    methods: ["GET"],
    query: [
      "from",
      "to",
      "service",
      "level",
      "request_id",
      "trace_id",
      "limit",
      "cursor",
    ],
  },
  {
    pattern: `platform/diagnostics/logs/${identityUUID}`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: "analytics/creation",
    methods: ["GET"],
    query: ["scope", "from", "to", "project_id", "model_id", "origin"],
  },
  { pattern: "analytics/business", methods: ["GET"], query: [] },
  {
    pattern: `platform/audit-events`,
    methods: ["GET"],
    query: [
      "cursor",
      "limit",
      "action",
      "from",
      "to",
      "actor_id",
      "target_user_id",
      "team_id",
    ],
  },
  {
    pattern: `platform/account-invitations`,
    methods: ["GET", "POST"],
    query: ["cursor", "limit", "status"],
  },
  {
    pattern: `platform/account-invitations/${identityUUID}/(resend|revoke)`,
    methods: ["POST"],
    query: [],
  },
  { pattern: `teams`, methods: ["POST"], query: [] },
  { pattern: `teams/${identityUUID}`, methods: ["GET", "PATCH"], query: [] },
  {
    pattern: `teams/${identityUUID}/members`,
    methods: ["GET"],
    query: ["limit", "cursor", "search", "role", "status", "from", "to"],
  },
  {
    pattern: `teams/${identityUUID}/members/${identityUUID}`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `teams/${identityUUID}/members/${identityUUID}/role`,
    methods: ["PATCH"],
    query: [],
  },
  {
    pattern: `teams/${identityUUID}/members/${identityUUID}/(suspend|restore|remove)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `teams/${identityUUID}/(leave|archive|restore)`,
    methods: ["POST"],
    query: [],
  },
  { pattern: `teams/${identityUUID}/settings`, methods: ["PATCH"], query: [] },
  {
    pattern: `teams/${identityUUID}/admin-transfers`,
    methods: ["GET", "POST"],
    query: ["cursor", "limit", "status"],
  },
  {
    pattern: `teams/${identityUUID}/admin-transfers/${identityUUID}/cancel`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `teams/${identityUUID}/audit-events`,
    methods: ["GET"],
    query: ["cursor", "limit", "action", "from", "to"],
  },
  {
    pattern: `teams/${identityUUID}/invitations`,
    methods: ["GET", "POST"],
    query: ["cursor", "limit", "status"],
  },
  {
    pattern: `teams/${identityUUID}/invitations/${identityUUID}/(resend|revoke)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `invitations/(preview|accept|decline)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `canvases/${identityUUID}/invitations(/${identityUUID}/link)?`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `canvas-invitations/accept`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `invitations/continuation(/${identityUUID})?`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `me/agent/reminder-settings`,
    methods: ["GET", "PUT"],
    query: [],
  },
  {
    pattern: `me/invitations/preview`,
    methods: ["POST"],
    query: [],
  },
];

// Explicit editor and catalog contracts; authorization remains with the backend.
const editorCatalogRoutes: typeof identityRoutes = [
  {
    pattern: `projects/${identityUUID}/knowledge/sources`,
    methods: ["GET", "POST"],
    query: ["cursor", "limit", "kind", "status", "view"],
  },
  {
    pattern: `projects/${identityUUID}/knowledge/sources/${identityUUID}/(retry|publish|withdraw)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/knowledge/(search|resolve-citation)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/episodes/${identityUUID}/production`,
    methods: ["GET", "PUT"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/episodes/${identityUUID}/(takes|timeline|storyboard)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/memory/preferences`,
    methods: ["GET", "PUT"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/memory/preferences/${identityUUID}`,
    methods: ["DELETE"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/sessions`,
    methods: ["GET", "POST"],
    query: ["limit", "cursor"],
  },
  {
    pattern: `projects/${identityUUID}/agent/sessions/${identityUUID}`,
    methods: ["GET", "PATCH"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/sessions/${identityUUID}/runs`,
    methods: ["GET", "POST"],
    query: ["limit", "cursor"],
  },
  {
    pattern: `projects/${identityUUID}/agent/sessions/${identityUUID}/runs/${identityUUID}`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/sessions/${identityUUID}/runs/${identityUUID}/commands`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/sessions/${identityUUID}/runs/${identityUUID}/commands/current`,
    methods: ["GET"],
    query: ["request_id"],
  },
  {
    pattern: `projects/${identityUUID}/agent/sessions/${identityUUID}/runs/${identityUUID}/events`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/sessions/${identityUUID}/runs/${identityUUID}/messages`,
    methods: ["GET"],
    query: ["limit", "before", "through"],
  },
  {
    pattern: `projects/${identityUUID}/agent/sessions/${identityUUID}/runs/${identityUUID}/messages/${identityUUID}`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/sessions/${identityUUID}/submissions/(current|${identityUUID})`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/skills`,
    methods: ["GET", "POST"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/agent/skills/${identityUUID}/versions/[a-zA-Z0-9._+-]{1,128}/enabled`,
    methods: ["POST"],
    query: [],
  },

  {
    pattern: `projects/${identityUUID}/prompt-drafts`,
    methods: ["GET", "POST"],
    query: ["cursor"],
  },
  {
    pattern: `projects/${identityUUID}/prompt-drafts/${identityUUID}`,
    methods: ["GET", "PUT"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/prompt-references/validate`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/prompt-uploads/${identityUUID}`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/prompt-submissions/current`,
    methods: ["GET"],
    query: ["owner_kind", "draft_id", "canvas_id", "node_id"],
  },
  {
    pattern: `projects/${identityUUID}/prompt-submissions/${identityUUID}/resolve`,
    methods: ["POST"],
    query: [],
  },
  { pattern: `projects/${identityUUID}/quotes`, methods: ["POST"], query: [] },
  { pattern: `batches/${identityUUID}`, methods: ["GET"], query: [] },
  {
    pattern: `batches/${identityUUID}/(confirm|cancel|resume)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `projects/${identityUUID}/model-defaults`,
    methods: ["GET", "PATCH"],
    query: [],
  },
  { pattern: `settings/prompt-preferences`, methods: ["GET"], query: [] },
  {
    pattern: `settings/prompt-preferences/[a-z][a-z0-9_.-]{0,127}`,
    methods: ["PUT"],
    query: [],
  },
  { pattern: `admin/ai-trials`, methods: ["POST"], query: [] },
  { pattern: `admin/ai-trials/${identityUUID}`, methods: ["GET"], query: [] },
  {
    pattern: `admin/ai-trials/${identityUUID}/(turns|cancel|recover)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `admin/ai-trials/${identityUUID}/artifacts/1`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: "admin/providers",
    methods: ["GET", "POST"],
    query: ["limit", "cursor", "name", "adapter_key", "status"],
  },
  { pattern: "admin/providers/custom", methods: ["POST"], query: [] },
  {
    pattern: `admin/providers/${identityUUID}/logo`,
    methods: ["PATCH"],
    query: [],
  },
  {
    pattern: "admin/models",
    methods: ["GET", "POST"],
    query: [
      "limit",
      "cursor",
      "provider_id",
      "name",
      "capability",
      "status",
      "pricing_review",
      "billing_status",
    ],
  },
  {
    pattern: `admin/providers/${identityUUID}`,
    methods: ["GET", "PATCH", "DELETE"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/deletion-preview`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/checks`,
    methods: ["GET"],
    query: ["offset"],
  },
  {
    pattern: `admin/providers/${identityUUID}/checks/reachability`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/test-models`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `admin/provider-checks/${identityUUID}/(query|end-tracking)`,
    methods: ["POST"],
    query: [],
  },
  { pattern: `projects/${identityUUID}/budget`, methods: ["GET"], query: [] },
  { pattern: "billing/personal-activity", methods: ["GET"], query: ["year"] },
  { pattern: "billing/wallet", methods: ["GET"], query: ["cursor", "limit"] },
  { pattern: "admin/model-price-preview", methods: ["POST"], query: [] },
  {
    pattern: `admin/model-releases/${identityUUID}/route-pool`,
    methods: ["GET", "PUT"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/credentials/${identityUUID}/pool`,
    methods: ["PUT"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/onboarding`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/onboarding/activate`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/credentials/${identityUUID}/models/${identityUUID}/test`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/credentials`,
    methods: ["GET", "PUT"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/credentials/${identityUUID}/(disable|test|model-directory)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/models`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/config`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `admin/providers/${identityUUID}/(upgrade-preview|apply-preset)`,
    methods: ["POST"],
    query: [],
  },
  { pattern: `admin/models/${identityUUID}`, methods: ["GET"], query: [] },
  {
    pattern: `admin/models/${identityUUID}/configuration-check`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `admin/models/${identityUUID}/(versions|prices)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `admin/models/${identityUUID}/status`,
    methods: ["PATCH"],
    query: [],
  },
  {
    pattern: `admin/models/${identityUUID}/releases`,
    methods: ["GET", "POST"],
    query: [],
  },
  {
    pattern: `admin/model-releases/${identityUUID}/activate`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `admin/(capabilities|capability-defaults)`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `admin/provider-checks/${identityUUID}`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `admin/config-requests/${identityUUID}`,
    methods: ["GET"],
    query: ["action", "target_id"],
  },
  { pattern: `admin/provider-adapters`, methods: ["GET"], query: [] },
  { pattern: `admin/provider-presets`, methods: ["GET", "POST"], query: [] },
  {
    pattern: `admin/provider-presets/import-preview`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `admin/provider-presets/${identityUUID}/(versions|connections|model-directory)`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `admin/provider-presets/${identityUUID}/state`,
    methods: ["PATCH"],
    query: [],
  },
  {
    pattern: `admin/provider-presets/${identityUUID}/export`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: "platform/agent-governance/knowledge/projects",
    methods: ["GET"],
    query: ["limit"],
  },
  {
    pattern: "platform/agent-governance/knowledge/audits",
    methods: ["GET"],
    query: ["projectId", "status", "limit"],
  },
  {
    pattern: "platform/agent-governance/knowledge/audit-preview",
    methods: ["POST"],
    query: [],
  },
  {
    pattern: "platform/agent-governance/memory/overview",
    methods: ["GET"],
    query: ["projectId"],
  },
  {
    pattern: "platform/agent-governance/evals/graders",
    methods: ["GET"],
    query: [],
  },
  {
    pattern: "platform/agent-governance/evals/datasets",
    methods: ["GET", "POST"],
    query: ["domain"],
  },
  {
    pattern: `platform/agent-governance/evals/datasets/${identityUUID}/cases`,
    methods: ["GET"],
    query: ["includeDisabled"],
  },
  {
    pattern: "platform/agent-governance/evals/cases",
    methods: ["POST"],
    query: [],
  },
  {
    pattern: `platform/agent-governance/evals/cases/${identityUUID}`,
    methods: ["PATCH"],
    query: [],
  },
  {
    pattern: "platform/agent-governance/evals/suites",
    methods: ["GET", "POST"],
    query: ["datasetId"],
  },
  {
    pattern: `platform/agent-governance/evals/suites/${identityUUID}`,
    methods: ["PATCH"],
    query: [],
  },
  {
    pattern: "platform/agent-governance/evals/suites/[A-Za-z0-9_-]+/run",
    methods: ["POST"],
    query: [],
  },
  {
    pattern: "platform/agent-governance/evals/runs",
    methods: ["GET"],
    query: ["suiteId", "limit"],
  },
  {
    pattern: `platform/agent-governance/evals/runs/${identityUUID}`,
    methods: ["GET"],
    query: [],
  },
  {
    pattern: `platform/agent-governance/evals/capture-run/${identityUUID}`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: "platform/agent-governance/hitl/metrics",
    methods: ["GET"],
    query: [],
  },
  {
    pattern: "platform/agent-governance/hitl/interrupts",
    methods: ["GET"],
    query: ["status", "kind", "sessionId", "limit"],
  },
  {
    pattern: `platform/agent-governance/hitl/interrupts/${identityUUID}/respond`,
    methods: ["POST"],
    query: [],
  },
  {
    pattern: "platform/agent-governance/hitl/policies",
    methods: ["GET", "PUT"],
    query: ["scopeType", "scopeId"],
  },
];

// The browser cannot choose an upstream host or use this slice as a general proxy.
const resources: Record<string, readonly string[]> = {
  projects: ["GET", "POST"],
  "creation-context": ["POST"],
  "independent-canvases": ["POST"],
  "media/library": ["GET"],
  "media/library/commands": ["POST"],
  "media/library/uploads": ["POST"],
};
const noStore = { "Cache-Control": "no-store" };
async function proxy(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  const resource = path.join("/");
  if (
    !bffLoggingEnabled() ||
    resource.startsWith("platform/log-center") ||
    resource.startsWith("platform/diagnostics")
  )
    return forward(request, resource);
  const started = Date.now();
  const incomingID = request.headers.get("X-Request-Id") ?? "";
  const validID =
    new RegExp("^" + identityUUID + "$", "i").test(incomingID) &&
    incomingID !== "00000000-0000-0000-0000-000000000000";
  const requestID = validID ? incomingID.toLowerCase() : crypto.randomUUID();
  const result = await forward(request, resource, requestID);
  result.headers.set("X-Request-Id", requestID);
  recordBffResponse(requestID, started, result.status);
  return result;
}
async function forward(request: Request, resource: string, requestID?: string) {
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  const matches = (pattern: string) =>
    new RegExp(`^${pattern}$`, "i").test(resource);
  const flowMethods =
    resource === "models"
      ? ["GET"]
      : matches(`projects/${uuid}/(operations|media)`)
        ? ["GET"]
        : matches(
              `projects/${uuid}/(free-operations|generation-estimate|media/uploads)`,
            )
          ? ["POST"]
          : matches(`projects/${uuid}/media/${uuid}/preview`)
            ? ["GET"]
            : matches(`operations/${uuid}`)
              ? ["GET"]
              : matches(`operations/${uuid}/(confirm|cancel|recover)`)
                ? ["POST"]
                : matches(`projects/${uuid}/bible/(character|location|prop)`)
                  ? ["GET", "POST"]
                  : matches(
                        `projects/${uuid}/bible/(character|location|prop)/${uuid}`,
                      )
                    ? ["GET", "PUT", "DELETE"]
                    : matches(
                          `projects/${uuid}/bible/(character|location|prop)/${uuid}/(restore|confirm|looks)`,
                        )
                      ? ["POST"]
                      : matches(
                            `projects/${uuid}/bible/character/${uuid}/looks/${uuid}/references`,
                          )
                        ? ["PUT"]
                        : matches(
                              `projects/${uuid}/bible/(character|location|prop)/${uuid}/versions`,
                            )
                          ? ["GET"]
                          : undefined;
  const boundedRoute = [
    {
      pattern: `projects/${identityUUID}/short-drama/roles`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `projects/${identityUUID}/short-drama/roles/${identityUUID}`,
      methods: ["DELETE"],
      query: [],
    },
    {
      pattern: `projects/${identityUUID}/short-drama/roles/${identityUUID}/open`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `operations/${identityUUID}/text`,
      methods: ["GET"],
      query: ["project_id"],
    },
    {
      pattern: "style-library",
      methods: ["GET", "POST"],
      query: ["q", "category", "mine", "limit", "cursor"],
    },
    {
      pattern: `style-library/${identityUUID}`,
      methods: ["GET", "PATCH", "DELETE"],
      query: [],
    },
    { pattern: "media/library/video-links", methods: ["POST"], query: [] },
    {
      pattern: "media/library/transfers",
      methods: ["GET", "POST"],
      query: ["scope", "project_id", "page", "page_size"],
    },
    {
      pattern: `media/library/transfers/${identityUUID}`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: `media/library/transfers/${identityUUID}/(cancel|retry|reconcile)`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `projects/${identityUUID}/script-workspace`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: `projects/${identityUUID}/script-sources`,
      methods: ["GET", "POST"],
      query: ["version_id", "after", "limit"],
    },
    {
      pattern: `projects/${identityUUID}/script-sources/${identityUUID}`,
      methods: ["GET", "PUT"],
      query: ["version_id"],
    },
    {
      pattern: `projects/${identityUUID}/script-file-imports`,
      methods: ["GET", "POST"],
      query: ["after", "limit"],
    },
    {
      pattern: `projects/${identityUUID}/script-file-imports/${identityUUID}`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: `projects/${identityUUID}/script-file-imports/${identityUUID}/(cancel|retry|reconcile)`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `projects/${identityUUID}/episodes`,
      methods: ["GET"],
      query: ["version_id"],
    },
    {
      pattern: `projects/${identityUUID}/episodes/split/(confirm|resplit)`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `projects/${identityUUID}/script-versions/${identityUUID}/source-text`,
      methods: ["GET"],
      query: ["from", "to"],
    },
    {
      pattern: `projects/${identityUUID}/script-versions/${identityUUID}/adopt`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `projects/${identityUUID}/media-exports`,
      methods: ["GET", "POST"],
      query: ["canvas_id", "node_id", "limit", "cursor"],
    },
    {
      pattern: `media-exports/${identityUUID}(/(preview|download|subtitles))?`,
      methods: ["GET"],
      query: ["project_id"],
    },
    {
      pattern: `media-exports/${identityUUID}/(cancel|retry|review)`,
      methods: ["POST"],
      query: [],
    },
    { pattern: "subjects/voice-options", methods: ["GET"], query: [] },
    { pattern: "subjects/voice-jobs", methods: ["POST"], query: [] },
    {
      pattern: `subjects/voice-jobs/${identityUUID}`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: `subject-voice-commands/${identityUUID}`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: "subjects/sources",
      methods: ["GET"],
      query: [
        "kind",
        "search",
        "favorite_only",
        "quality",
        "page",
        "page_size",
      ],
    },
    { pattern: "subjects/sources/uploads", methods: ["POST"], query: [] },
    {
      pattern: `subjects/sources/${identityUUID}(/preview)?`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: "subjects",
      methods: ["GET", "POST"],
      query: [
        "type",
        "q",
        "favorite",
        "from",
        "to",
        "time_field",
        "order",
        "page",
        "page_size",
        "limit",
        "cursor",
      ],
    },
    { pattern: "subjects/(batch|export)", methods: ["POST"], query: [] },
    {
      pattern: `subjects/${identityUUID}`,
      methods: ["GET", "PUT", "DELETE"],
      query: [],
    },
    {
      pattern: `subjects/${identityUUID}/favorite`,
      methods: ["PUT"],
      query: [],
    },
    {
      pattern: `subjects/${identityUUID}/versions/${identityUUID}`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: `subjects/${identityUUID}/versions/${identityUUID}/media/${identityUUID}`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: `subject-commands/${identityUUID}`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: "operations/history/(commands|publications)",
      methods: ["POST"],
      query: [],
    },
    { pattern: `works/${identityUUID}`, methods: ["GET"], query: [] },
    { pattern: "canvas-assets", methods: ["POST"], query: [] },
    { pattern: "canvas-assets/templates", methods: ["GET"], query: ["kind"] },
    { pattern: "canvas-assets/commands", methods: ["POST"], query: [] },
    {
      pattern: `canvases/${identityUUID}/assistant-sessions`,
      methods: ["GET", "POST"],
      query: [],
    },
    {
      pattern: `canvases/${identityUUID}/assistant-sessions/${identityUUID}`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: `canvases/${identityUUID}/assistant-sessions/${identityUUID}/turns`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `projects/${identityUUID}/media/${identityUUID}/original`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: "operations/history",
      methods: ["GET"],
      query: [
        "kind",
        "capability",
        "favorite_only",
        "process_types",
        "resolutions",
        "ratios",
        "generation_modes",
        "search",
        "created_from",
        "created_before",
        "time_zone",
        "from_day",
        "through_day",
        "order",
        "limit",
        "cursor",
      ],
    },
    {
      pattern: "canvases",
      methods: ["GET"],
      query: [
        "kind",
        "collection",
        "favorite_only",
        "search",
        "created_from",
        "created_before",
        "sort",
        "order",
        "limit",
        "cursor",
      ],
    },
    {
      pattern: `projects/${identityUUID}/copies`,
      methods: ["GET", "POST"],
      query: ["limit", "cursor"],
    },
    {
      pattern: `project-copies/${identityUUID}`,
      methods: ["GET"],
      query: [] as string[],
    },
    {
      pattern: `projects/${identityUUID}`,
      methods: ["GET", "PATCH", "DELETE"],
      query: [] as string[],
    },
    {
      pattern: `projects/${identityUUID}/(archive|unarchive|restore)`,
      methods: ["POST"],
      query: [] as string[],
    },
    {
      pattern: `project-creations/${identityUUID}`,
      methods: ["GET"],
      query: [] as string[],
    },
    {
      pattern: `canvas-locations/${identityUUID}`,
      methods: ["GET"],
      query: [] as string[],
    },
    {
      pattern: `canvases/${identityUUID}/director-recovery/${identityUUID}`,
      methods: ["GET", "PUT", "DELETE"],
      query: [],
    },
    {
      pattern: `canvases/${identityUUID}/information`,
      methods: ["GET"],
      query: ["page", "page_size"],
    },
    ...identityRoutes,
    ...editorCatalogRoutes,
    {
      pattern: "ai/admin/presets",
      methods: ["GET"],
      query: [],
    },
    {
      pattern: "ai/admin/channels",
      methods: ["GET", "POST"],
      query: [],
    },
    {
      pattern: "ai/admin/channels/fetch-models",
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `ai/admin/channels/${identityUUID}`,
      methods: ["PUT", "DELETE"],
      query: [],
    },
    {
      pattern: `ai/admin/channels/${identityUUID}/credentials`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `ai/admin/channels/${identityUUID}/credentials/${identityUUID}`,
      methods: ["PUT"],
      query: [],
    },
    {
      pattern: "ai/admin/models",
      methods: ["GET"],
      query: [],
    },
    {
      pattern: `ai/admin/models/${identityUUID}`,
      methods: ["PUT"],
      query: [],
    },
    {
      pattern: "ai/admin/requests",
      methods: ["GET"],
      query: ["id", "model", "state"],
    },
    {
      pattern: `ai/admin/requests/${identityUUID}`,
      methods: ["GET"],
      query: [],
    },
    { pattern: "ai/admin/configuration", methods: ["GET"], query: [] },
    {
      pattern:
        "ai/admin/(models|routes|routes/delete|credits/issue|credits/preview|reconciliations|ark-video-estimate|onboarding|onboarding/preset|supplier-accounts/(discover|onboard))",
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `ai/admin/supplier-accounts/${identityUUID}/rotate`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `ai/admin/models/${identityUUID}/price/preview`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `ai/admin/(models|routes)/${identityUUID}/price`,
      methods: ["PUT"],
      query: [],
    },
    {
      pattern: "ai/admin/credits/flow",
      methods: ["GET"],
      query: ["days", "scope_id"],
    },
    {
      pattern: "ai/admin/credits/accounts",
      methods: ["GET"],
      query: ["days", "q", "page", "limit"],
    },
    {
      pattern: "ai/admin/credits/heatmap",
      methods: ["GET"],
      query: ["year", "scope_id"],
    },
    {
      pattern: "ai/admin/credits/(accounts/)?movements",
      methods: ["GET"],
      query: ["days", "scope_id", "as_of", "kind", "cursor", "limit"],
    },
    {
      pattern: "ai/admin/credits/orders",
      methods: ["GET"],
      query: ["state", "q", "page", "limit"],
    },
    {
      pattern: "ai/admin/credits/recipients",
      methods: ["GET"],
      query: ["q", "kind"],
    },
    {
      pattern: `ai/admin/credits/${identityUUID}/(issue|withdraw)`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `ai/admin/onboarding/${identityUUID}`,
      methods: ["GET"],
      query: [],
    },
    {
      pattern: `ai/admin/onboarding/${identityUUID}/(verify|rollback)`,
      methods: ["POST"],
      query: [],
    },
    {
      pattern: `ai/admin/(budgets|credentials/${identityUUID})`,
      methods: ["PUT"],
      query: [],
    },
    {
      pattern: `ai/(bills|wallet|requests/${identityUUID})`,
      methods: ["GET"],
      query: [],
    },
  ].find((rule) => new RegExp(`^${rule.pattern}$`, "i").test(resource));
  const methods =
    boundedRoute?.methods ??
    flowMethods ??
    resources[resource] ??
    (matches(`projects/${uuid}/canvases`) ? ["GET", "POST"] : undefined) ??
    (/^media\/library\/items\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\/(preview|download))?$/i.test(
      resource,
    )
      ? ["GET"]
      : undefined) ??
    (/^sessions\/[0-9a-f-]{36}$/i.test(resource)
      ? ["DELETE"]
      : /^(projects|canvases)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            resource,
          )
        ? ["GET"]
        : undefined);
  if (!methods)
    return Response.json(
      { code: "not_found" },
      { status: 404, headers: noStore },
    );
  if (!methods.includes(request.method))
    return Response.json(
      { code: "method_not_allowed" },
      { status: 405, headers: { ...noStore, Allow: methods.join(", ") } },
    );
  const incoming = new URL(request.url);
  if (boundedRoute) {
    for (const key of incoming.searchParams.keys()) {
      if (
        request.method !== "GET" ||
        !("query" in boundedRoute ? boundedRoute.query : []).includes(key) ||
        incoming.searchParams.getAll(key).length !== 1
      )
        return Response.json(
          { code: "invalid_request" },
          { status: 422, headers: noStore },
        );
    }
  }
  if (
    resource === "projects" &&
    incoming.searchParams.has("order") &&
    (request.method !== "GET" ||
      incoming.searchParams.getAll("order").length !== 1 ||
      incoming.searchParams.get("order") !== "recent_content")
  )
    return Response.json(
      { code: "invalid_request" },
      { status: 422, headers: noStore },
    );
  let uploadTooLarge = false;
  try {
    const upstream = new URL(`/api/${resource}`, getBackendOrigin());
    if (boundedRoute)
      for (const [key, value] of incoming.searchParams)
        upstream.searchParams.set(key, value);
    if (resource === "projects")
      for (const key of [
        "q",
        "limit",
        "cursor",
        "order",
        "status",
        "deleted",
        "include_expired",
        "include_independent_canvases",
      ])
        if (incoming.searchParams.has(key))
          upstream.searchParams.set(key, incoming.searchParams.get(key)!);
    if (flowMethods && request.method === "GET")
      for (const key of [
        "project_id",
        "kind",
        "capability",
        "mode",
        "limit",
        "cursor",
        "status",
        "canvas_id",
        "node_id",
        "origin",
        "row_id",
        "model_key",
        "deleted",
      ])
        if (incoming.searchParams.has(key))
          upstream.searchParams.set(key, incoming.searchParams.get(key)!);
    if (
      (resource === "media/library" ||
        matches(`media/library/items/${identityUUID}(/(preview|download))?`)) &&
      request.method === "GET"
    ) {
      const scope = incoming.searchParams.get("scope") ?? "personal";
      const projectID = incoming.searchParams.get("project_id");
      if (
        incoming.searchParams.getAll("scope").length > 1 ||
        incoming.searchParams.getAll("project_id").length > 1 ||
        incoming.searchParams.getAll("limit").length > 1 ||
        incoming.searchParams.getAll("cursor").length > 1 ||
        !["personal", "project"].includes(scope) ||
        (scope === "project"
          ? !projectID || !new RegExp(`^${identityUUID}$`, "i").test(projectID)
          : projectID !== null)
      )
        return Response.json(
          { code: "invalid_request" },
          { status: 422, headers: noStore },
        );
      const allowed =
        resource === "media/library"
          ? [
              "scope",
              "project_id",
              "page",
              "page_size",
              "limit",
              "cursor",
              "kind",
              "category",
              "folder_id",
              "root_only",
              "favorite_only",
              "recent_only",
              "resolutions",
              "catalog_state",
              "search",
              "order",
            ]
          : ["scope", "project_id"];
      for (const key of allowed)
        if (incoming.searchParams.has(key))
          upstream.searchParams.set(key, incoming.searchParams.get(key)!);
      // The backend checks membership and asset ownership for the explicit library scope.
      upstream.searchParams.set("scope", scope);
    }
    const headers = new Headers();
    for (const key of [
      "Cookie",
      "Origin",
      "Idempotency-Key",
      "Content-Type",
      "X-Request-Id",
      "X-CSRF-Token",
      "X-Creation-Scope",
      "Last-Event-ID",
    ]) {
      const value = request.headers.get(key);
      if (value) headers.set(key, value);
    }
    if (requestID) headers.set("X-Request-Id", requestID);
    if (
      resource === "me/avatar/uploads" ||
      resource === "admin/provider-logos" ||
      resource === "media/library/uploads" ||
      resource === "subjects/sources/uploads" ||
      matches(`projects/${uuid}/media/uploads`)
    ) {
      let bytes = 0;
      const maxUploadBytes =
        resource === "admin/provider-logos"
          ? 6 * 1024 * 1024
          : 501 * 1024 * 1024;
      const body = request.body?.pipeThrough(
        new TransformStream({
          transform(chunk, controller) {
            bytes += chunk.byteLength;
            if (bytes > maxUploadBytes) {
              uploadTooLarge = true;
              controller.error(new Error("upload_too_large"));
              return;
            }
            controller.enqueue(chunk);
          },
        }),
      );
      const response = await fetch(upstream, {
        method: "POST",
        headers,
        body,
        duplex: "half",
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(120000)]),
      } as RequestInit & { duplex: "half" });
      return new Response(response.body, {
        status: response.status,
        headers: {
          ...noStore,
          "Content-Type":
            response.headers.get("Content-Type") ?? "application/json",
        },
      });
    }
    // Read incrementally so a hostile body cannot allocate unbounded memory.
    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    const maxBodyBytes = matches(
      `projects/${identityUUID}/script-sources(?:/${identityUUID})?`,
    )
      ? 8 * 1024 * 1024
      : 1024 * 1024;
    if (reader) {
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > maxBodyBytes) {
            await reader.cancel();
            return Response.json(
              { code: "request_too_large" },
              { status: 413, headers: noStore },
            );
          }
          chunks.push(next.value);
        }
      } finally {
        reader.releaseLock();
      }
    }
    const body = size ? Buffer.concat(chunks) : undefined;
    const response = await fetch(upstream, {
      method: request.method,
      headers,
      body,
      cache: "no-store",
      redirect: "manual",
      signal: matches(
        `projects/${uuid}/agent/sessions/${uuid}/runs/${uuid}/events`,
      )
        ? request.signal
        : AbortSignal.any([
            request.signal,
            AbortSignal.timeout(
              resource === "media/library/video-links" &&
                request.method === "POST"
                ? 310000
                : new RegExp(
                      `^projects/${identityUUID}/media/${identityUUID}/original$`,
                      "i",
                    ).test(resource) ||
                    matches(`media-exports/${identityUUID}/download`) ||
                    matches(`media/library/items/${identityUUID}/download`) ||
                    matches(`platform/user-exports/${identityUUID}/download`) ||
                    matches(
                      `teams/${identityUUID}/member-exports/${identityUUID}/download`,
                    ) ||
                    resource === "platform/log-center/export"
                  ? 120000
                  : resource === "session/refresh"
                    ? 35000
                    : 10000,
            ),
          ]),
    });
    const outgoing = new Headers(noStore);
    for (const key of [
      "Content-Type",
      "X-Request-Id",
      "Content-Disposition",
      "Retry-After",
      "X-Content-Type-Options",
    ]) {
      const value = response.headers.get(key);
      if (value) outgoing.set(key, value);
    }
    for (const cookie of response.headers.getSetCookie())
      outgoing.append("Set-Cookie", cookie);
    return new Response(response.body, {
      status: response.status,
      headers: outgoing,
    });
  } catch {
    if (uploadTooLarge)
      return Response.json(
        { code: "request_too_large" },
        { status: 413, headers: noStore },
      );
    return Response.json(
      { code: "dependency_unavailable" },
      { status: 503, headers: noStore },
    );
  }
}
export const GET = proxy;
export const POST = proxy;
export const DELETE = proxy;

export const PUT = proxy;

export const PATCH = proxy;
