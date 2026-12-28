import {createHash} from 'node:crypto';
import {Injectable} from '@nestjs/common';
import {parse} from 'yaml';
import {z} from 'zod';
import {
  pinSkill,
  skillToolBinding,
} from '@/modules/skill/skill-definition.loader.js';
import {
  skillRuntimeMetadataSchema,
  type DynamicSkillPackage,
  type SkillSourceKind,
} from '@/modules/skill/skill.types.js';

function csvList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map(item => String(item).trim())
      .filter(item => item.length > 0);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map(item => item.trim())
      .filter(item => item.length > 0);
  }
  return [];
}

function optionalInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return undefined;
}

// Only immutable built-in contents can be reused. The providers still read
// publication state, visibility, and every current file on each discovery.
const maxBuiltinBytes = 16 * 1024 * 1024;
const maxBuiltins = 128;
function matchesFiles(
  pkg: DynamicSkillPackage,
  files: ReadonlyMap<string, Buffer>,
) {
  const {entries} = pkg.tree;
  if (files.size !== Object.keys(entries).length) return false;
  for (const [path, data] of files) {
    const entry = Object.hasOwn(entries, path) ? entries[path] : undefined;
    if (
      !entry ||
      data.length !== entry.size ||
      createHash('sha256').update(data).digest('hex') !== entry.blobHash
    )
      return false;
  }
  return true;
}

@Injectable()
export class SkillParserService {
  private readonly builtins = new Map<
    string,
    {pkg: DynamicSkillPackage; bytes: number}
  >();
  private builtinBytes = 0;

  parsePackage(
    name: string,
    files: ReadonlyMap<string, Buffer>,
    sourceKind: SkillSourceKind,
  ): DynamicSkillPackage {
    const previous =
      sourceKind === 'builtin' ? this.builtins.get(name) : undefined;
    if (previous && matchesFiles(previous.pkg, files))
      return structuredClone(previous.pkg);
    const pinned = pinSkill(name, files, sourceKind !== 'mounted');
    const rawSkillMd = files.get('SKILL.md')?.toString('utf8') ?? '';
    const frontmatterRaw =
      /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(rawSkillMd)?.[1] ?? '';
    const frontmatter = z
      .object({
        metadata: z.record(z.string(), z.unknown()).optional(),
      })
      .passthrough()
      .parse(parse(frontmatterRaw));

    const meta = frontmatter.metadata ?? {};
    const runtime = skillRuntimeMetadataSchema.parse({
      version:
        typeof meta['glowloom.version'] === 'string'
          ? meta['glowloom.version']
          : '1.0.0',
      ...(typeof meta['glowloom.title'] === 'string'
        ? {title: meta['glowloom.title']}
        : pinned.catalogTitle
          ? {title: pinned.catalogTitle}
          : {}),
      ...(typeof meta['glowloom.source'] === 'string'
        ? {source: meta['glowloom.source']}
        : {}),
      ...(typeof meta['glowloom.scope'] === 'string'
        ? {scope: meta['glowloom.scope']}
        : {}),
      entries: csvList(meta['glowloom.entries']),
      canvasOrder: optionalInt(meta['glowloom.canvas_order']),
      ...(typeof meta['glowloom.delivery'] === 'string'
        ? {deliveryKind: meta['glowloom.delivery']}
        : {}),
      deliveryKinds: csvList(meta['glowloom.delivery_kinds']),
      deliveryShape: meta['glowloom.delivery_shape'],
      requiredInput: meta['glowloom.required_input'],
      ...(optionalInt(meta['glowloom.delivery_count']) !== undefined
        ? {deliveryCount: optionalInt(meta['glowloom.delivery_count'])}
        : {}),
      ...(optionalInt(meta['glowloom.delivery_min_episodes']) !== undefined
        ? {
            deliveryMinEpisodes: optionalInt(
              meta['glowloom.delivery_min_episodes'],
            ),
          }
        : {}),
      ...(typeof meta['glowloom.role'] === 'string'
        ? {role: meta['glowloom.role']}
        : {}),
      ...(typeof meta['glowloom.studio_specialist'] === 'string'
        ? {studioSpecialist: meta['glowloom.studio_specialist']}
        : {}),
      contextRead: meta['glowloom.context_read'],
      tools: csvList(meta['glowloom.tools']),
      optionalTools: csvList(meta['glowloom.tools_optional']),
      mcpServers: csvList(meta['glowloom.mcp_servers']),
      studioPhrases: csvList(meta['glowloom.studio_phrases']),
      ...(typeof meta['glowloom.reasoning_effort'] === 'string'
        ? {reasoningEffort: meta['glowloom.reasoning_effort']}
        : {}),
    });

    if (
      runtime.requiredInput === 'single_image_flow' &&
      sourceKind !== 'builtin'
    )
      throw new Error('A media approval step requires a built-in method');
    if (
      runtime.contextRead &&
      (sourceKind !== 'builtin' ||
        runtime.scope !== 'current-project' ||
        runtime.deliveryKind !== 'text' ||
        runtime.studioPhrases.length ||
        runtime.mcpServers.length ||
        !runtime.tools.includes(runtime.contextRead) ||
        runtime.optionalTools.includes(runtime.contextRead))
    )
      throw new Error(
        'A context reader must be a required built-in project read',
      );
    for (const tool of runtime.tools)
      skillToolBinding(tool, runtime.mcpServers);
    const pkg = {
      ...pinned,
      ...(runtime.title ? {catalogTitle: runtime.title} : {}),
      sourceKind,
      runtime,
    };
    if (sourceKind === 'builtin') {
      const bytes = Object.values(pkg.tree.entries).reduce(
        (n, e) => n + e.size,
        0,
      );
      if (bytes <= maxBuiltinBytes) {
        this.builtinBytes -= previous?.bytes ?? 0;
        if (
          this.builtinBytes + bytes > maxBuiltinBytes ||
          (!previous && this.builtins.size >= maxBuiltins)
        ) {
          this.builtins.clear();
          this.builtinBytes = 0;
        }
        this.builtins.set(name, {pkg: structuredClone(pkg), bytes});
        this.builtinBytes += bytes;
      }
    }
    return pkg;
  }
}
