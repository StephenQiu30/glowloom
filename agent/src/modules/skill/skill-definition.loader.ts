import {createHash} from 'node:crypto';
import {isUtf8} from 'node:buffer';
import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {parse, parseDocument} from 'yaml';
import {agentRoleSchema} from '@/common/agent-role.types.js';
import {
  BUILTIN_SKILL_DIRECTORY,
  resourceDirectory,
} from '@/config/agent.config.js';
import {canonicalToolName} from '@/modules/tool-calling/tool-capability.policy.js';
import {z} from 'zod';

export const declarativeSkillSchema = z.object({
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  allowedTools: z.array(z.string()),
  catalogTitle: z.string().trim().min(1).max(128).optional(),
  catalogDescription: z.string().optional(),
  generationKind: z.enum(['image', 'video']).optional(),
});
export type DeclarativeSkill = z.infer<typeof declarativeSkillSchema>;

const fileSchema = z.object({
  blobHash: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().nonnegative(),
  mimeType: z.string().optional(),
  encoding: z.enum(['utf-8', 'base64']).optional(),
});

export const skillRoleSchema = agentRoleSchema;
export const skillDeliveryKindSchema = z.enum([
  'text',
  'json-string-list',
  'evidence-review',
  'shot-field',
  'canvas-cards',
  'canvas-scene',
]);
export const requiredSkillInput = z.enum([
  'single_image_flow',
  'source_segment',
  'creative_brief',
  'script_excerpt',
]);
const toolScopeSchema = z.object({
  requiredInput: requiredSkillInput.optional(),
  deliveryShape: z.literal('shot-list').optional(),
  entries: z.array(z.string()).optional(),
  scope: z.string().optional(),
  optionalTools: z.array(z.string()).optional(),
  deliveryKinds: z.array(z.string()).optional(),
  deliveryCount: z.number().int().min(1).max(100).optional(),
  deliveryKind: skillDeliveryKindSchema.optional(),
  role: skillRoleSchema.optional(),
  studioSpecialist: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,63}$/)
    .optional(),
  tools: z.array(z.string()),
  mcpServers: z.array(z.string()),
  studioPhrases: z.array(z.string()),
});
export const pinnedSkillSchema = declarativeSkillSchema.extend({
  runtime: toolScopeSchema.optional(),
  explicitToolList: z.boolean().optional(),
  imported: z.literal(true).optional(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  tree: z.object({entries: z.record(z.string(), fileSchema)}),
  blobs: z.array(
    z.object({
      hash: z.string(),
      content: z.string(),
      size: z.number().int().nonnegative(),
      mimeType: z.string().optional(),
      createdAt: z.coerce.date(),
    }),
  ),
});
export type PinnedSkill = z.infer<typeof pinnedSkillSchema>;

// A Skill can restrict an existing grant. Only the host can grant a new tool.
export function skillToolBinding(tool: string, servers: readonly string[]) {
  const qualified =
    /^mcp__([a-z][a-z0-9-]{0,23})__([a-z][a-z0-9_-]{0,79})$/.exec(tool);
  const server =
    qualified?.[1] ?? (servers.length === 1 ? servers[0] : undefined);
  if (
    (qualified && !servers.includes(qualified[1]!)) ||
    (!qualified && (servers.length > 1 || tool.startsWith('mcp__'))) ||
    (server && !/^[a-z][a-z0-9-]{0,23}$/.test(server))
  ) {
    throw new Error('Skill 工具必须明确绑定已声明的服务。');
  }
  const name = qualified?.[2] ?? tool;
  return server && server !== 'glowloom' ? {server, name} : {name};
}

export function skillToolScope(pkg: PinnedSkill) {
  const runtime = pkg.runtime;
  if (
    !runtime ||
    (!runtime.tools.length && !runtime.role && !runtime.studioPhrases.length)
  ) {
    return pkg.explicitToolList || pkg.allowedTools.length
      ? {tools: pkg.allowedTools, readOnly: false}
      : undefined;
  }
  const declared = runtime.tools.map(tool => {
    const {server, name} = skillToolBinding(tool, runtime.mcpServers);
    return server ? 'mcp__' + server + '__' + name : name;
  });
  return {
    role: runtime.role,
    tools: pkg.explicitToolList
      ? declared.filter(n => pkg.allowedTools.includes(n))
      : declared,
    readOnly:
      runtime.role === 'continuity_reviewer' ||
      runtime.studioPhrases.length > 0,
  };
}

// Existing immutable rows can predate explicitToolList. Recompute only the
// missing flag from the pinned, digest-verified package, never today's catalog.
// Unknown legacy formats stay closed even when their names are still published.
export function restorePinnedSkill(raw: unknown): PinnedSkill {
  const pkg = pinnedSkillSchema.parse(raw);
  if (
    pkg.explicitToolList !== undefined ||
    !pkg.runtime ||
    pkg.allowedTools.length
  )
    return pkg;
  const blobs = new Map(pkg.blobs.map(blob => [blob.hash, blob]));
  const files = new Map<string, Buffer>();
  for (const [name, entry] of Object.entries(pkg.tree.entries)) {
    const blob = blobs.get(entry.blobHash);
    if (!blob) return pkg;
    const bytes = Buffer.from(blob.content, entry.encoding ?? 'utf-8');
    if (bytes.length !== entry.size || bytes.length !== blob.size) return pkg;
    files.set(name, bytes);
  }
  try {
    const original = pinSkill(pkg.name, files);
    if (
      original.digest === pkg.digest &&
      original.instructions === pkg.instructions &&
      original.explicitToolList === false
    )
      return {...pkg, explicitToolList: false};
  } catch {
    // A malformed snapshot is never evidence of an omitted restriction.
  }
  return pkg;
}

// Older bundles may not distinguish an omitted allowlist from an empty one.
// Never widen a previously restricted snapshot during recovery.
export function pinnedToolScope(pkg: PinnedSkill) {
  return (
    skillToolScope(pkg) ??
    (pkg.explicitToolList === false
      ? undefined
      : {tools: pkg.allowedTools, readOnly: false})
  );
}

export interface SkillSummary {
  deliveryKind?: z.infer<typeof skillDeliveryKindSchema>;
  toolScope?: ReturnType<typeof skillToolScope>;
  name: string;
  description: string;
  instructions: string;
  files: string[];
}

export interface SkillWorkspaceHandle {
  list(): Promise<SkillSummary[]>;
  getInstructions(skillName: string): Promise<string | undefined>;
  getAsset(
    skillName: string,
    relativePath: string,
  ): Promise<Buffer | undefined>;
}

export interface SkillWorkspace {
  skills: SkillWorkspaceHandle;
}

function validateSkillContent(input: {
  content: string;
  directoryName: string;
}): {valid: boolean; instructions?: string; errors: string[]} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/.exec(
    input.content,
  );
  if (!match) {
    return {valid: false, errors: ['Missing YAML frontmatter']};
  }
  const frontmatterRaw = match[1] ?? '';
  const body = (match[2] ?? '').trim();
  let frontmatter: unknown;
  try {
    frontmatter = parse(frontmatterRaw);
  } catch (error: unknown) {
    return {
      valid: false,
      errors: [
        `Invalid YAML frontmatter: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  const parsed = z
    .object({
      name: z.string().trim().min(1),
      description: z.string().trim().min(1),
    })
    .safeParse(frontmatter);
  if (!parsed.success) {
    return {
      valid: false,
      errors: ['Frontmatter requires non-empty name and description'],
    };
  }
  if (parsed.data.name !== input.directoryName) {
    return {
      valid: false,
      errors: [
        `Frontmatter name "${parsed.data.name}" does not match directory "${input.directoryName}"`,
      ],
    };
  }
  if (!body) {
    return {valid: false, errors: ['SKILL.md body must not be empty']};
  }
  return {valid: true, instructions: body, errors: []};
}

function normalizeRelativeSkillPath(relativePath: string): string | undefined {
  const cleaned = relativePath.replace(/^\.\/+/, '');
  if (
    !cleaned ||
    cleaned.startsWith('/') ||
    cleaned.includes('\\') ||
    cleaned.includes('\0')
  ) {
    return undefined;
  }
  const parts = cleaned.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) {
    return undefined;
  }
  return parts.join('/');
}

export async function readSkillDirectoryFiles(
  directory: string,
): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  async function walk(relative: string): Promise<void> {
    const entries = await readdir(path.join(directory, relative), {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        throw new Error(`Unsupported symlink inside Skill: ${entry.name}`);
      }
      const file = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) {
        await walk(file);
      } else if (entry.isFile()) {
        files.set(file, await readFile(path.join(directory, file)));
      } else {
        throw new Error(`Unsupported entry in Skill package: ${file}`);
      }
    }
  }
  await walk('');
  return files;
}

const readPackage = readSkillDirectoryFiles;

export function pinSkill(
  name: string,
  files: ReadonlyMap<string, Buffer>,
  publish = false,
): PinnedSkill {
  const content = files.get('SKILL.md');
  if (!content || !isUtf8(content) || content.includes(0))
    throw new Error(`Missing or invalid UTF-8 SKILL.md: ${name}`);
  const body = content.toString('utf8');
  const validation = validateSkillContent({
    content: body,
    directoryName: name,
  });
  if (!validation.valid || !validation.instructions) {
    throw new Error(`Invalid Skill ${name}: ${validation.errors.join(', ')}`);
  }
  const meta = z
    .object({
      name: z.string(),
      description: z.string(),
      metadata: z
        .object({'glowloom-output': z.enum(['image', 'video']).optional()})
        .optional(),
      'catalog-title': z.string().trim().min(1).max(128).optional(),
      'allowed-tools': z.union([z.string(), z.array(z.string())]).optional(),
    })
    .parse(
      parse(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)?.[1] ?? ''),
    );
  // Standard method packages contribute instructions and references. Business tools
  // are granted only through the existing host or versioned domain contracts.
  const tools = publish ? [] : meta['allowed-tools'];
  const interfaceYaml = publish && files.get('agents/openai.yaml');
  const presentationDocument = interfaceYaml
    ? parseDocument(interfaceYaml.toString('utf8'))
    : undefined;
  const presentation =
    presentationDocument && !presentationDocument.errors.length
      ? z
          .object({
            interface: z
              .object({
                display_name: z.string().optional(),
                short_description: z.string().optional(),
              })
              .optional(),
          })
          .safeParse(presentationDocument.toJSON())
      : undefined;
  const ui = presentation?.success ? presentation.data.interface : undefined;
  const headline = /^#\s+(.+)$/m.exec(validation.instructions)?.[1]?.trim();
  const title =
    meta['catalog-title'] ??
    (publish ? ui?.display_name?.trim() || headline || name : undefined);
  const tree: PinnedSkill['tree'] = {entries: Object.create(null)};
  const blobs = new Map<string, PinnedSkill['blobs'][number]>();
  const identities = [];
  for (const file of [...files.keys()].sort()) {
    if (!normalizeRelativeSkillPath(file)) {
      throw new Error('Invalid Skill resource path');
    }
    const data = files.get(file);
    if (!data) throw new Error(`Missing Skill file: ${file}`);
    const hash = createHash('sha256').update(data).digest('hex');
    const encoding = isUtf8(data) && !data.includes(0) ? 'utf-8' : 'base64';
    tree.entries[file] = {blobHash: hash, size: data.length, encoding};
    blobs.set(hash, {
      hash,
      content: data.toString(encoding),
      size: data.length,
      createdAt: new Date(0),
    });
    identities.push([file, hash]);
  }
  return {
    name,
    description: meta.description,
    instructions: validation.instructions,
    ...(title ? {catalogTitle: Array.from(title).slice(0, 128).join('')} : {}),
    ...(ui?.short_description?.trim()
      ? {catalogDescription: ui.short_description.trim()}
      : {}),
    ...(publish && meta.metadata?.['glowloom-output']
      ? {generationKind: meta.metadata['glowloom-output']}
      : {}),
    explicitToolList: meta['allowed-tools'] !== undefined,
    allowedTools:
      typeof tools === 'string'
        ? tools.split(/\s+/).filter(Boolean)
        : (tools ?? []),
    digest: createHash('sha256')
      .update(JSON.stringify(identities))
      .digest('hex'),
    tree,
    blobs: [...blobs.values()],
  };
}

export async function skillWorkspace(
  packages: readonly PinnedSkill[],
): Promise<SkillWorkspace> {
  const byName = new Map<string, PinnedSkill>();
  const blobMaps = new Map<string, Map<string, PinnedSkill['blobs'][number]>>();
  for (const pkg of packages) {
    if (byName.has(pkg.name)) throw new Error(`Duplicate Skill: ${pkg.name}`);
    byName.set(pkg.name, pkg);
    blobMaps.set(pkg.name, new Map(pkg.blobs.map(blob => [blob.hash, blob])));
  }

  return {
    skills: {
      async list(): Promise<SkillSummary[]> {
        return [...byName.values()].map(pkg => ({
          name: pkg.name,
          description: pkg.description,
          instructions: pkg.instructions,
          files: Object.keys(pkg.tree.entries).sort(),
          toolScope: pinnedToolScope(pkg),
          ...(pkg.runtime?.deliveryKind
            ? {deliveryKind: pkg.runtime.deliveryKind}
            : {}),
        }));
      },
      async getInstructions(skillName: string): Promise<string | undefined> {
        return byName.get(skillName)?.instructions;
      },
      async getAsset(
        skillName: string,
        relativePath: string,
      ): Promise<Buffer | undefined> {
        const pkg = byName.get(skillName);
        if (!pkg) return undefined;
        const safe = normalizeRelativeSkillPath(relativePath);
        if (!safe) return undefined;
        const entry = pkg.tree.entries[safe];
        if (!entry) return undefined;
        const blob = blobMaps.get(skillName)?.get(entry.blobHash);
        if (!blob) return undefined;
        return Buffer.from(
          blob.content,
          entry.encoding === 'base64' ? 'base64' : 'utf8',
        );
      },
    },
  };
}

const activateInputSchema = z.object({
  name: z.string().trim().min(1),
});
const readSkillFileInputSchema = z.object({
  skillName: z.string().trim().min(1),
  path: z.string().trim().min(1),
});

export function createSkillTools(
  skills: SkillWorkspaceHandle,
  onActivated?: (name: string) => Promise<void>,
  onReferenceRead?: (name: string, path: string) => Promise<void>,
  available: readonly SkillSummary[] = [],
): Record<string, unknown> {
  // Mirror the pinned workspace, never the global catalog. The handles
  // below still verify the exact package and file independently.
  const names = available.map(skill => skill.name);
  const skillName = {
    type: 'string',
    description: 'Exact Skill name',
    ...(names.length && names.length <= 64 ? {enum: names} : {}),
  };
  const paths = available.length === 1 ? available[0]!.files : [];
  return {
    skill_activate: {
      description:
        'Load the full pinned SKILL.md instructions and file list for an available Skill.',
      inputSchema: {
        type: 'object',
        properties: {
          name: skillName,
        },
        required: ['name'],
        additionalProperties: false,
      },
      async execute(input: unknown) {
        const {name} = activateInputSchema.parse(input);
        const list = await skills.list();
        const found = list.find(item => item.name === name);
        if (!found) {
          return {isError: true, error: `Unknown Skill: ${name}`};
        }
        await onActivated?.(found.name);
        return {
          name: found.name,
          description: found.description,
          instructions: found.instructions,
          files: found.files,
        };
      },
    },
    skill_read: {
      description:
        'Read a pinned UTF-8 reference file or template inside an active Skill package.',
      inputSchema: {
        type: 'object',
        properties: {
          skillName,
          path: {
            type: 'string',
            description: 'Relative path inside the Skill package',
            ...(paths.length &&
            paths.length <= 32 &&
            paths.join('').length <= 1600
              ? {enum: paths}
              : {}),
          },
        },
        required: ['skillName', 'path'],
        additionalProperties: false,
      },
      async execute(input: unknown) {
        const {skillName, path: relPath} =
          readSkillFileInputSchema.parse(input);
        const content = await skills.getAsset(skillName, relPath);
        if (!content) {
          return {
            isError: true,
            error: `Skill asset not found: ${skillName}/${relPath}`,
          };
        }
        if (!isUtf8(content) || content.includes(0)) {
          return {
            isError: true,
            error: `Binary asset cannot be read as text: ${skillName}/${relPath}`,
          };
        }
        await onReferenceRead?.(skillName, relPath);
        return content.toString('utf8');
      },
    },
  };
}

export class SkillRegistry {
  private skills = new Map<string, DeclarativeSkill>();
  private pending: Promise<PinnedSkill[]> | undefined;
  constructor(
    private readonly dirs: string[] = [],
    private readonly publishedDir = resourceDirectory(BUILTIN_SKILL_DIRECTORY),
  ) {}

  directories(): readonly string[] {
    return this.dirs;
  }

  discover(): Promise<PinnedSkill[]> {
    this.pending ??= this.scan().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }

  private async scan(): Promise<PinnedSkill[]> {
    const packages = new Map<string, PinnedSkill>();
    for (const dir of new Set(this.dirs)) {
      const entries = await readdir(dir, {withFileTypes: true});
      for (const entry of entries.sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (entry.name.startsWith('.')) continue;
        if (entry.isSymbolicLink())
          throw new Error(`Unsupported Skill symlink: ${entry.name}`);
        if (!entry.isDirectory()) continue;
        const directory = path.join(dir, entry.name);
        const contents = await readdir(directory, {withFileTypes: true});
        if (!contents.some(file => file.name === 'SKILL.md')) continue;
        if (packages.has(entry.name))
          throw new Error(`Duplicate Skill: ${entry.name}`);
        packages.set(
          entry.name,
          pinSkill(
            entry.name,
            await readPackage(directory),
            path.resolve(dir) === path.resolve(this.publishedDir) ||
              (path.basename(dir) === 'skills' &&
                path.basename(path.dirname(dir)) === '.agents'),
          ),
        );
      }
    }
    return [...packages.values()];
  }

  async reload(): Promise<DeclarativeSkill[]> {
    const packages = await this.discover();
    this.skills = new Map(packages.map(pkg => [pkg.name, pkg]));
    return this.list();
  }
  register(skill: DeclarativeSkill): void {
    this.skills.set(skill.name, skill);
  }
  get(name: string): DeclarativeSkill | undefined {
    return this.skills.get(name);
  }
  list(): DeclarativeSkill[] {
    return [...this.skills.values()];
  }
}

export function loadDeclarativeSkills(
  dir?: string,
): Promise<DeclarativeSkill[]> {
  return new SkillRegistry(dir ? [dir] : undefined).reload();
}

export function filterToolsByAllowlist<T>(
  tools: Record<string, T>,
  allowedTools: readonly string[],
): Record<string, T> {
  const allowSet = new Set(allowedTools);
  return Object.fromEntries(
    Object.entries(tools).filter(
      ([key]) => allowSet.has(key) || allowSet.has(canonicalToolName(key)),
    ),
  );
}
