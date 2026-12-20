import {reasoningEffortSchema} from '../reasoning/reasoning.types.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {asSchema} from 'ai';
import {isBillableTool} from '../tool-calling/billable-tool.policy.js';
import {draftCardKind, parseDraftResult} from './skill-draft-result.parser.js';

const name = z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/);
const version = z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/);
const description = z.string().trim().min(1).max(500);
const role = z.enum([
  'scriptwriter',
  'asset_director',
  'production',
  'continuity_reviewer',
]);
const expert = z.strictObject({
  id: name,
  role,
  instructions: z.string().trim().min(1).max(4000),
});
const dataType = z.strictObject({
  type: z.enum(['text', 'json-string-list']),
  description,
});
const outputType = z.union([
  dataType,
  z.strictObject({
    type: z.literal('evidence-review'),
    description,
    minEpisodes: z.int().min(1).max(8).optional(),
  }),
  z.strictObject({type: z.literal('shot-field'), description}),
  z.strictObject({type: z.literal('canvas-scene'), description}),
  z.strictObject({
    type: z.literal('canvas-cards'),
    description,
    kinds: z.array(draftCardKind).min(1).max(5),
    count: z.number().int().min(1).max(100).optional(),
    shape: z.literal('shot-list').optional(),
  }),
]);
const effect = z.enum(['read', 'write', 'billable']);
export const domainToolInputSchema = z
  .record(z.string(), z.json())
  .and(z.object({type: z.literal('object')}));
const dependency = z.strictObject({
  server: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,23}$/)
    .optional(),
  name,
  effect,
  optional: z.boolean(),
  inputSchema: domainToolInputSchema,
});
export function domainToolName(tool: z.infer<typeof dependency>): string {
  return tool.server && tool.server !== 'glowloom'
    ? `mcp__${tool.server}__${tool.name}`
    : tool.name;
}

export const studioContext = z
  .strictObject({
    episode_id: z.uuid().optional(),
    source_segment: z
      .strictObject({
        asset_id: z.uuid(),
        revision: z.int().positive(),
        episode: z.int().positive(),
        start_ms: z.int().nonnegative(),
        end_ms: z.int().positive().max(300000),
      })
      .refine(s => s.end_ms - s.start_ms >= 3)
      .optional(),
  })
  .refine(s => !s.source_segment || !s.episode_id);

const unique = (items: readonly string[]) =>
  new Set(items).size === items.length;

const contractSchema = z
  .strictObject({
    id: name,
    title: description,
    version,
    source: description,
    appliesTo: description,
    contextRead: name.optional(),
    studioPhrases: z
      .array(z.string().trim().min(2).max(100))
      .min(1)
      .max(32)
      .refine(unique)
      .optional(),
    excludes: description,
    input: dataType,
    output: outputType,
    scope: z.enum(['submitted-text', 'current-project', 'canvas-selection']),
    skills: z.array(name).max(32).refine(unique),
    experts: z
      .array(expert)
      .max(16)
      .refine(items => unique(items.map(item => item.id))),
    tools: z
      .array(dependency)
      .max(64)
      .refine(items => unique(items.map(domainToolName))),
  })
  .refine(
    item =>
      item.tools.every(
        tool =>
          !domainToolName(tool).startsWith('mcp__') ||
          (tool.server &&
            tool.server !== 'glowloom' &&
            tool.effect === 'read' &&
            domainToolName(tool).length <= 64),
      ),
    'External dependencies require an explicit read-only server binding',
  )
  .refine(
    item =>
      !item.studioPhrases ||
      (item.tools.every(t => t.effect === 'read') &&
        item.scope !== 'canvas-selection' &&
        ['text', 'json-string-list', 'evidence-review'].includes(
          item.output.type,
        )),
    'Studio discovery requires a read-only domain',
  )
  .refine(
    item =>
      !['canvas-cards', 'canvas-scene'].includes(item.output.type) ||
      item.scope === 'current-project',
    'Canvas delivery requires project scope',
  )
  .refine(
    item =>
      item.output.type !== 'shot-field' || item.scope === 'canvas-selection',
    'Shot changes require a selected node',
  )
  .refine(
    item => item.skills.length + item.experts.length > 0,
    'A domain requires a Skill or expert',
  )
  .refine(
    item => item.scope !== 'submitted-text' || item.tools.length === 0,
    'Submitted-text domains only receive the current input',
  );

export const domainSelectionSchema = z.strictObject({
  id: name,
  version,
  allow_partial: z.boolean().default(false),
});

function matchesCatalogPin(request: unknown, id: string, digest: string) {
  return z
    .tuple([z.strictObject({name: z.literal(id), digest: z.literal(digest)})])
    .safeParse(request).success;
}

export const domainSnapshotSchema = z.strictObject({
  contract: contractSchema,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  allowPartial: z.boolean(),
  reasoningEffort: reasoningEffortSchema.optional(),
  studioContext: studioContext.optional(),
  mcpBindings: z
    .record(z.string(), z.string().regex(/^[a-f0-9]{64}$/))
    .optional(),
  catalogDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
export type DomainSnapshot = z.infer<typeof domainSnapshotSchema>;
type DomainContract = DomainSnapshot['contract'];
export type DomainExpert = z.infer<typeof expert>;

export class DomainError extends Error {
  constructor(
    readonly code:
      | 'domain_access_revoked'
      | 'domain_dependency_unavailable'
      | 'domain_contract_mismatch',
    message: string,
  ) {
    super(message);
  }
}

function digest(value: unknown) {
  const canonical = JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : item,
  );
  return createHash('sha256').update(canonical).digest('hex');
}

export function validateDomainValue(
  value: string,
  spec: z.infer<typeof outputType>,
) {
  if (spec.type === 'canvas-cards') {
    const result = parseDraftResult(value, new Set(spec.kinds));
    if (
      result &&
      result.cards.length > 0 &&
      (spec.count === undefined || result.cards.length === spec.count)
    )
      return;
  }
  if (
    spec.type === 'shot-field' &&
    value.trim() &&
    Array.from(value.trim()).length <= 500 &&
    !/[\r\n]/.test(value.trim()) &&
    !value.includes('\0')
  )
    return;
  if ((spec.type === 'text' || spec.type === 'canvas-scene') && value.trim())
    return;
  if (spec.type === 'json-string-list') {
    try {
      if (
        z.array(z.string().trim().min(1)).min(1).safeParse(JSON.parse(value))
          .success
      )
        return;
    } catch {
      /* Report the declared type to the caller. */
    }
  }
  throw new DomainError(
    'domain_contract_mismatch',
    `Expected ${spec.type}: ${spec.description}`,
  );
}

export function checkDomainSelection(
  manifest: Record<string, unknown>,
  previous?: DomainSnapshot,
) {
  if (
    manifest.domain_snapshot !== undefined ||
    manifest.domain_resources !== undefined
  )
    throw new DomainError(
      'domain_contract_mismatch',
      'Domain snapshots are assigned by the host',
    );
  const request = manifest.domain_package;
  if (request === undefined && !previous) return;
  if (
    [
      'workflow',
      'skill_names',
      'approval_operation_id',
      'approval_batch_id',
    ].some(field => manifest[field] !== undefined) ||
    (manifest.builtin_skills !== undefined &&
      !(
        previous?.catalogDigest &&
        request === undefined &&
        matchesCatalogPin(
          manifest.builtin_skills,
          previous.contract.id,
          previous.catalogDigest,
        )
      )) ||
    (manifest.skills !== undefined &&
      !(Array.isArray(manifest.skills) && manifest.skills.length === 0)) ||
    manifest.requires_approval
  )
    throw new DomainError(
      'domain_contract_mismatch',
      'Domain packages require one explicit selection',
    );
  if (previous && request !== undefined) {
    const parsed = domainSelectionSchema.safeParse(request);
    if (
      !parsed.success ||
      parsed.data.id !== previous.contract.id ||
      parsed.data.version !== previous.contract.version ||
      parsed.data.allow_partial !== previous.allowPartial
    )
      throw new DomainError(
        'domain_contract_mismatch',
        'A retry retains its original domain selection',
      );
  }
}

const metadata = z.object({mcp: z.object({_meta: z.object({effect})})});
export const domainApprovalTools = new Set([
  'operation_propose',
  'operation_batch_propose',
  'operation_confirm',
  'operation_batch_confirm',
  'shot_delivery_propose',
  'shot_delivery_create',
]);
const approvalTools = domainApprovalTools;

export function grantsDomainTool(
  current: DomainContract,
  required: z.infer<typeof dependency>,
) {
  return current.tools.some(
    tool =>
      domainToolName(tool) === domainToolName(required) &&
      tool.effect === required.effect &&
      digest(tool.inputSchema) === digest(required.inputSchema),
  );
}

export async function domainTools<T>(
  pin: DomainSnapshot,
  current: DomainContract,
  discovered: Record<string, T>,
) {
  const tools: Record<string, T> = {};
  const missing: string[] = [];
  for (const requirement of pin.contract.tools) {
    const binding = domainToolName(requirement);
    const external = requirement.server && requirement.server !== 'glowloom';
    const actual = Object.entries(discovered).find(([key]) =>
      external
        ? key === binding
        : key === binding || key === 'glowloom_' + binding,
    );
    const policy = metadata.safeParse(actual?.[1]);
    const stillAllowed = grantsDomainTool(current, requirement);
    const resource = actual?.[1];
    const schema =
      resource &&
      typeof resource === 'object' &&
      'inputSchema' in resource &&
      resource.inputSchema
        ? await asSchema(resource.inputSchema as Parameters<typeof asSchema>[0])
            .jsonSchema
        : undefined;
    const expected = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      ...requirement.inputSchema,
    };
    const sameInput =
      schema &&
      digest({$schema: expected.$schema, ...schema}) === digest(expected);
    if (
      actual &&
      sameInput &&
      policy.success &&
      policy.data.mcp._meta.effect === requirement.effect &&
      stillAllowed &&
      requirement.effect !== 'billable' &&
      !isBillableTool(requirement.name) &&
      !approvalTools.has(requirement.name)
    ) {
      tools[actual[0]] = actual[1];
    } else if (requirement.optional && pin.allowPartial) {
      missing.push(binding);
    } else {
      throw new DomainError(
        'domain_dependency_unavailable',
        `Unavailable domain tool: ${binding}`,
      );
    }
  }
  return {tools, missing};
}
