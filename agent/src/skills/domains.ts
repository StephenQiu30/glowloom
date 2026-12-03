import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { asSchema } from 'ai';
import { resourceDirectory } from '../config.js';
import { isBillableTool } from '../business/canvas-bridge.js';
import { draftCardKind, parseDraftResult } from './draft-result.js';
import { SkillRegistry } from './loader.js';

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
  z.strictObject({ type: z.literal('shot-field'), description }),
  z.strictObject({
    type: z.literal('canvas-cards'),
    description,
    kinds: z.array(draftCardKind).min(1).max(5),
    count: z.number().int().min(1).max(100).optional(),
  }),
]);
const effect = z.enum(['read', 'write', 'billable']);
const dependency = z.strictObject({
  server: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,23}$/)
    .optional(),
  name,
  effect,
  optional: z.boolean(),
  inputSchema: z
    .record(z.string(), z.json())
    .and(z.object({ type: z.literal('object') })),
});
export function domainToolName(tool: z.infer<typeof dependency>): string {
  return tool.server && tool.server !== 'glowloom'
    ? `mcp__${tool.server}__${tool.name}`
    : tool.name;
}

export const studioContext = z.strictObject({
  episode_id: z.uuid().optional(),
});

const unique = (items: readonly string[]) =>
  new Set(items).size === items.length;

const contractSchema = z
  .strictObject({
    id: name,
    title: description,
    version,
    source: description,
    appliesTo: description,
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
      .refine((items) => unique(items.map((item) => item.id))),
    tools: z
      .array(dependency)
      .max(64)
      .refine((items) => unique(items.map(domainToolName))),
  })
  .refine(
    (item) =>
      item.tools.every(
        (tool) =>
          !domainToolName(tool).startsWith('mcp__') ||
          (tool.server &&
            tool.server !== 'glowloom' &&
            tool.effect === 'read' &&
            domainToolName(tool).length <= 64),
      ),
    'External dependencies require an explicit read-only server binding',
  )
  .refine(
    (item) =>
      !item.studioPhrases ||
      (item.tools.every((t) => t.effect === 'read') &&
        item.scope !== 'canvas-selection' &&
        ['text', 'json-string-list', 'evidence-review'].includes(
          item.output.type,
        )),
    'Studio discovery requires a read-only domain',
  )
  .refine(
    (item) =>
      item.output.type !== 'canvas-cards' || item.scope === 'current-project',
    'Canvas delivery requires project scope',
  )
  .refine(
    (item) =>
      item.output.type !== 'shot-field' || item.scope === 'canvas-selection',
    'Shot changes require a selected node',
  )
  .refine(
    (item) => item.skills.length + item.experts.length > 0,
    'A domain requires a Skill or expert',
  )
  .refine(
    (item) => item.scope !== 'submitted-text' || item.tools.length === 0,
    'Submitted-text domains only receive the current input',
  );

const registration = z.strictObject({
  contract: contractSchema,
  access: z.strictObject({
    discoverable: z.boolean().optional(),
    projects: z.array(z.uuid()).refine(unique).optional(),
    revokedVersions: z.array(version).refine(unique).default([]),
  }),
});
function canDiscover(
  { contract, access }: z.infer<typeof registration>,
  projectId?: string,
) {
  if (access.revokedVersions.includes(contract.version)) return false;
  if (access.projects && (!projectId || !access.projects.includes(projectId)))
    return false;
  const publicMethod =
    !access.projects &&
    !contract.experts.length &&
    contract.scope === 'submitted-text';
  return projectId
    ? (access.discoverable ?? publicMethod)
    : publicMethod && access.discoverable !== false;
}

const selection = z.strictObject({
  id: name,
  version,
  allow_partial: z.boolean().default(false),
});
export const domainSnapshotSchema = z.strictObject({
  contract: contractSchema,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  allowPartial: z.boolean(),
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
  if (spec.type === 'text' && value.trim()) return;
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
    ].some((field) => manifest[field] !== undefined) ||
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
    const parsed = selection.safeParse(request);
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

function matchesCatalogPin(request: unknown, id: string, digest: string) {
  return z
    .tuple([z.strictObject({ name: z.literal(id), digest: z.literal(digest) })])
    .safeParse(request).success;
}

export class DomainRegistry {
  constructor(
    private readonly roots: readonly string[] = [
      resourceDirectory('capabilities'),
    ],
  ) {}

  private async definitions() {
    const definitions = new Map<
      string,
      z.infer<typeof registration> & { directory: string }
    >();
    for (const root of this.roots) {
      const files = await readdir(root, { withFileTypes: true });
      for (const file of files) {
        if (file.name.startsWith('.')) continue;
        if (file.isSymbolicLink())
          throw new Error('Domain directories cannot be symbolic links');
        if (!file.isDirectory()) continue;
        const directory = path.join(root, file.name);
        const manifest = path.join(directory, 'domain.json');
        if (!(await lstat(manifest)).isFile())
          throw new Error('Domain manifest must be a regular file');
        const item = registration.parse(
          JSON.parse(await readFile(manifest, 'utf8')),
        );
        if (file.name !== item.contract.id)
          throw new Error('Domain ID must match the directory');
        if (definitions.has(item.contract.id))
          throw new Error(`Duplicate domain package: ${item.contract.id}`);
        definitions.set(item.contract.id, { ...item, directory });
      }
    }
    return definitions;
  }

  private async readSkills(directory: string, contract: DomainContract) {
    if (!contract.skills.length) return [];
    const root = path.join(directory, 'skills');
    const rootInfo = await lstat(root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!rootInfo?.isDirectory())
      throw new DomainError(
        'domain_dependency_unavailable',
        `Missing Skills directory for ${contract.id}`,
      );
    const skills = await new SkillRegistry([root]).discover();
    if (
      skills.length !== contract.skills.length ||
      !contract.skills.every((name) =>
        skills.some((skill) => skill.name === name),
      )
    )
      throw new DomainError(
        'domain_dependency_unavailable',
        `Packaged Skills do not match ${contract.id}`,
      );
    return skills;
  }

  async validate() {
    for (const { contract, directory } of (await this.definitions()).values())
      await this.readSkills(directory, contract);
  }

  async catalogEntries(projectId?: string) {
    const catalog = [];
    for (const { access, contract, directory } of (
      await this.definitions()
    ).values()) {
      if (!canDiscover({ contract, access }, projectId)) continue;
      const skills = await this.readSkills(directory, contract);
      catalog.push({
        name: contract.id,
        title: contract.title,
        domain_kind: contract.experts.length ? 'expert' : 'method',
        version: contract.version,
        description: contract.appliesTo,
        digest: digest([contract, skills.map((s) => s.digest)]),
      });
    }
    return catalog;
  }

  async selectForStudio(projectId: string, goal: string) {
    const normalize = (text: string) =>
      text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
    const query = normalize(goal);
    const matches = [];
    for (const item of (await this.definitions()).values()) {
      const { contract } = item;
      if (!contract.studioPhrases || !canDiscover(item, projectId)) continue;
      const terms = [contract.title, ...contract.studioPhrases].map(normalize);
      const score = Math.max(
        0,
        ...terms
          .filter((term) => query.includes(term))
          .map((term) => term.length),
      );
      if (score) matches.push({ item, score });
    }
    const best = Math.max(0, ...matches.map((m) => m.score));
    const candidates = matches.filter((m) => m.score === best);
    if (candidates.length > 1)
      throw new DomainError(
        'domain_contract_mismatch',
        '请在技能目录中选择：' +
          candidates.map((m) => m.item.contract.title).join('、'),
      );
    const chosen = candidates[0]?.item;
    if (!chosen) return;
    validateDomainValue(goal, chosen.contract.input);
    return {
      domain: {
        contract: chosen.contract,
        digest: digest(chosen.contract),
        allowPartial: false,
      },
      skills: await this.readSkills(chosen.directory, chosen.contract),
    };
  }

  async selectBuiltin(request: unknown, projectId: string, goal: string) {
    const ids = z.array(z.object({ name: z.string() })).safeParse(request);
    if (!ids.success || !ids.data.length) return;
    const packages = await this.definitions();
    if (!ids.data.some((entry) => packages.has(entry.name))) return;
    const id = ids.data[0]?.name ?? '';
    const item = packages.get(id);
    if (!item || !canDiscover(item, projectId))
      throw new DomainError(
        'domain_contract_mismatch',
        'Select a listed domain package with its current digest',
      );
    const result = await this.select(
      { id, version: item.contract.version },
      projectId,
      goal,
    );
    const catalogDigest = digest([
      result.domain.contract,
      result.skills.map((s) => s.digest),
    ]);
    if (!matchesCatalogPin(request, id, catalogDigest))
      throw new DomainError(
        'domain_contract_mismatch',
        'Select one listed domain package with its current digest',
      );
    return { ...result, domain: { ...result.domain, catalogDigest } };
  }

  private async authorized(
    id: string,
    requestedVersion: string,
    projectId: string,
  ) {
    const item = (await this.definitions()).get(id);
    if (
      !item ||
      (item.access.projects && !item.access.projects.includes(projectId)) ||
      item.access.revokedVersions.includes(requestedVersion)
    )
      throw new DomainError(
        'domain_access_revoked',
        'Domain package or version is unavailable in this project',
      );
    return item;
  }

  async select(request: unknown, projectId: string, goal: string) {
    const parsed = selection.safeParse(request);
    if (!parsed.success)
      throw new DomainError(
        'domain_contract_mismatch',
        'Select exactly one domain ID and version',
      );
    const { id, version, allow_partial } = parsed.data;
    const { contract, directory } = await this.authorized(
      id,
      version,
      projectId,
    );
    if (contract.version !== version)
      throw new DomainError(
        'domain_contract_mismatch',
        'The selected domain version changed',
      );
    validateDomainValue(goal, contract.input);
    const skills = await this.readSkills(directory, contract);
    return {
      domain: {
        contract,
        digest: digest(contract),
        allowPartial: allow_partial,
      },
      skills,
    };
  }

  async reauthorize(pin: DomainSnapshot, projectId: string) {
    const contract = pin.contract;
    const { contract: current } = await this.authorized(
      contract.id,
      contract.version,
      projectId,
    );
    if (
      (current.version === contract.version &&
        digest(current) !== pin.digest) ||
      contract.experts.some(
        (expert) =>
          !current.experts.some(
            (active) => active.id === expert.id && active.role === expert.role,
          ),
      ) ||
      contract.scope !== current.scope
    )
      throw new DomainError(
        'domain_access_revoked',
        'The domain contract changed without a compatible grant',
      );
    return current;
  }
}

const metadata = z.object({ mcp: z.object({ _meta: z.object({ effect }) }) });
const approvalTools = new Set([
  'operation_propose',
  'operation_batch_propose',
  'operation_confirm',
  'operation_batch_confirm',
]);

export function grantsDomainTool(
  current: DomainContract,
  required: z.infer<typeof dependency>,
) {
  return current.tools.some(
    (tool) =>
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
      digest({ $schema: expected.$schema, ...schema }) === digest(expected);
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
  return { tools, missing };
}
