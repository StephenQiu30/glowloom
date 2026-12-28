import {z} from 'zod';

const toolMetaSchema = z.object({
  mcp: z
    .object({
      _meta: z
        .object({
          effect: z.enum(['read', 'write', 'billable']).optional(),
          billable: z.boolean().optional(),
          confirmationOnly: z.boolean().optional(),
          rebasable: z.boolean().optional(),
          idempotent: z.boolean().optional(),
          replay: z.enum(['safe', 'idempotent', 'unsafe']).optional(),
          'glowloom.dev/capability': z
            .object({
              effect: z.enum(['read', 'write', 'billable']).optional(),
              replay: z.enum(['safe', 'idempotent', 'unsafe']).optional(),
            })
            .optional(),
        })
        .optional(),
      annotations: z
        .object({
          idempotentHint: z.boolean().optional(),
          destructiveHint: z.boolean().optional(),
          readOnlyHint: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
});

/**
 * Fallback sets used only when a tool descriptor omits explicit MCP `_meta`
 * capability flags. Keeping all tool-name classifications in this single policy
 * module eliminates cross-module drift across tool-policy, HITL, skill domains,
 * MCP admission, and canvas guards.
 */
const FALLBACK_BILLABLE_TOOLS: ReadonlySet<string> = new Set([
  'media_submit_image',
  'media_submit_video_i2v',
  'media_submit_tts',
  'media_submit_lipsync',
  'canvas_split_grid_2x2',
  'timeline_export_render',
]);

const CONFIRMATION_TOOLS: ReadonlySet<string> = new Set([
  'operation_confirm',
  'operation_batch_confirm',
  'shot_delivery_propose',
  'shot_delivery_create',
]);

const APPROVAL_PROPOSAL_TOOLS: ReadonlySet<string> = new Set([
  'operation_propose',
  'operation_batch_propose',
]);

export const DOMAIN_APPROVAL_TOOLS: ReadonlySet<string> = new Set([
  ...APPROVAL_PROPOSAL_TOOLS,
  ...CONFIRMATION_TOOLS,
]);

export const TIER2_PROTECTED_TOOLS: ReadonlySet<string> = new Set([
  ...DOMAIN_APPROVAL_TOOLS,
  'project_delete',
  'canvas_delete',
  'media_delete',
  'media_purge',
]);

export const REBASABLE_CANVAS_WRITES: ReadonlySet<string> = new Set([
  'canvas_create_scene',
  'canvas_patch_nodes',
  'canvas_commands',
  'canvas_upsert_storyboard_nodes',
  'canvas_node_update',
  'canvas_node_move',
  'canvas_nodes_create',
  'canvas_edge_create',
  'canvas_node_configure',
]);

const NON_REBASABLE_CANVAS_WRITES: ReadonlySet<string> = new Set([
  'canvas_document_commit',
  'canvas_delete_elements',
]);

const IDEMPOTENT_CANVAS_MCP_WRITES: ReadonlySet<string> = new Set([
  'canvas_create_scene',
  'canvas_patch_nodes',
  'canvas_delete_elements',
]);

export const GLOWLOOM_TOOL_PREFIX = 'glowloom_';

export function canonicalToolName(name: string): string {
  const trimmed = name.trim();
  return trimmed.startsWith(GLOWLOOM_TOOL_PREFIX)
    ? trimmed.slice(GLOWLOOM_TOOL_PREFIX.length)
    : trimmed;
}

export function prefixedToolName(canonicalName: string): string {
  return `${GLOWLOOM_TOOL_PREFIX}${canonicalToolName(canonicalName)}`;
}

export function findToolByCanonicalName<T>(
  tools: Record<string, T>,
  canonicalName: string,
): {key: string; tool: T} | undefined {
  const canon = canonicalToolName(canonicalName);
  if (Object.hasOwn(tools, canon)) {
    return {key: canon, tool: tools[canon]!};
  }
  const prefixed = prefixedToolName(canon);
  if (Object.hasOwn(tools, prefixed)) {
    return {key: prefixed, tool: tools[prefixed]!};
  }
  return undefined;
}

function readToolMeta(resource: unknown) {
  const parsed = toolMetaSchema.safeParse(resource);
  return parsed.success ? parsed.data.mcp : undefined;
}

export function isBillableTool(name: string, resource?: unknown): boolean {
  const mcp = readToolMeta(resource);
  if (
    mcp?._meta?.effect === 'billable' ||
    mcp?._meta?.billable === true ||
    mcp?._meta?.['glowloom.dev/capability']?.effect === 'billable'
  ) {
    return true;
  }
  return FALLBACK_BILLABLE_TOOLS.has(canonicalToolName(name));
}

export function isConfirmationTool(name: string, resource?: unknown): boolean {
  const mcp = readToolMeta(resource);
  if (mcp?._meta?.confirmationOnly === true) {
    return true;
  }
  return CONFIRMATION_TOOLS.has(canonicalToolName(name));
}

export function isApprovalTool(name: string, resource?: unknown): boolean {
  return (
    isConfirmationTool(name, resource) ||
    APPROVAL_PROPOSAL_TOOLS.has(canonicalToolName(name))
  );
}

export function isRebasableCanvasWrite(
  name: string,
  resource?: unknown,
): boolean {
  const mcp = readToolMeta(resource);
  if (typeof mcp?._meta?.rebasable === 'boolean') {
    return mcp._meta.rebasable;
  }
  return REBASABLE_CANVAS_WRITES.has(canonicalToolName(name));
}

export function isCanvasWriteTool(name: string, resource?: unknown): boolean {
  const canon = canonicalToolName(name);
  if (
    REBASABLE_CANVAS_WRITES.has(canon) ||
    NON_REBASABLE_CANVAS_WRITES.has(canon)
  ) {
    return true;
  }
  const mcp = readToolMeta(resource);
  return canon.startsWith('canvas_') && mcp?._meta?.effect === 'write';
}

export function isIdempotentCanvasWrite(
  name: string,
  resource?: unknown,
): boolean {
  const canon = canonicalToolName(name);
  if (IDEMPOTENT_CANVAS_MCP_WRITES.has(canon)) return true;
  const mcp = readToolMeta(resource);
  return (
    canon.startsWith('canvas_') &&
    mcp?._meta?.effect === 'write' &&
    (mcp._meta.idempotent === true ||
      mcp._meta.replay === 'idempotent' ||
      mcp._meta['glowloom.dev/capability']?.replay === 'idempotent' ||
      mcp.annotations?.idempotentHint === true)
  );
}
