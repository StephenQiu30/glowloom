import {flowMethod} from '@/modules/skill/skill-flow-eligibility.helper.js';
import {Injectable} from '@nestjs/common';
import type {
  DynamicSkillPackage,
  SkillCatalogProjection,
  SkillProvider,
} from '@/modules/skill/skill.types.js';

export interface SkillRegistryOptions {
  /** Authoritative production DB/Go provider (builtin + marketplace + project private). */
  dbProvider?: SkillProvider & {
    catalog?(
      projectId?: string,
    ): Promise<{packages: DynamicSkillPackage[]; blocked: ReadonlySet<string>}>;
  };
  /** Built-in Git source provider (`resources/skills/`). */
  localProvider?: SkillProvider;
  /** Optional operator-mounted read-only directories. */
  mountedProvider?: SkillProvider;
  /** When true (local/dev only), local `resources/skills/` overrides DB packages of the same name. */
  localOverride: boolean;
}

export interface StudioPhraseMatch {
  skill: DynamicSkillPackage;
  phrase: string;
}

/**
 * Unified zero-hardcoding Skill Registry implementing:
 * Git-as-Source (`resources/skills/`) -> DB Runtime Registry -> Dev Local Override.
 */
@Injectable()
export class DynamicSkillRegistryService {
  // Share only the current display read. Run admission and reauthorization
  // always call discover directly to see the latest Go decisions.
  private readonly catalogReads = new Map<
    string | undefined,
    Promise<DynamicSkillPackage[]>
  >();

  constructor(private readonly options: SkillRegistryOptions) {}

  async discover(projectId?: string): Promise<DynamicSkillPackage[]> {
    const db = this.options.dbProvider;
    const [catalog, mountedSkills] = await Promise.all([
      db?.catalog
        ? db.catalog(projectId)
        : (db?.list(projectId) ?? Promise.resolve([])).then(packages => ({
            packages,
            blocked: new Set<string>(),
          })),
      this.options.mountedProvider
        ? this.options.mountedProvider.list(projectId)
        : Promise.resolve([]),
    ]);

    const {packages: dbSkills, blocked} = catalog;
    // A published or mounted package shadows the same directory in the
    // built-in tree. Still rescan fallbacks on every read for hot changes.
    const excluded = new Set(blocked);
    if (!this.options.localOverride) {
      for (const pkg of [...dbSkills, ...mountedSkills]) excluded.add(pkg.name);
    }
    const localSkills =
      (await this.options.localProvider?.list(projectId, excluded)) ?? [];
    const merged = new Map<string, DynamicSkillPackage>();
    const layers = this.options.localOverride
      ? [dbSkills, mountedSkills, localSkills]
      : [localSkills, mountedSkills, dbSkills];

    for (const layer of layers) {
      for (const pkg of layer) {
        if (!blocked.has(pkg.name)) merged.set(pkg.name, pkg);
      }
    }
    return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async catalog(filter?: {
    projectId?: string;
    entry?: string;
  }): Promise<SkillCatalogProjection[]> {
    const projectId = filter?.projectId;
    let read = this.catalogReads.get(projectId);
    if (!read) {
      read = this.discover(projectId).finally(() => {
        this.catalogReads.delete(projectId);
      });
      this.catalogReads.set(projectId, read);
    }
    const packages = await read;
    let previewBudget = 512 * 1024;

    // Order only the public catalog, not discovery or automatic selection.
    return packages
      .filter(pkg => {
        if (
          !pkg.catalogTitle ||
          (!filter?.projectId &&
            !['builtin', 'marketplace'].includes(pkg.sourceKind))
        ) {
          return false;
        }
        if (
          filter?.entry &&
          pkg.runtime.entries.length > 0 &&
          !pkg.runtime.entries.includes(filter.entry)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => canvasOrder(a) - canvasOrder(b))
      .map((pkg): SkillCatalogProjection => {
        let previewImage: string | undefined;
        const previewEntry = pkg.tree.entries['assets/preview.webp'];
        if (
          previewEntry &&
          previewEntry.size <= 24 * 1024 &&
          previewEntry.size <= previewBudget &&
          previewEntry.encoding === 'base64'
        ) {
          const blob = pkg.blobs.find(b => b.hash === previewEntry.blobHash);
          if (blob) {
            previewBudget -= previewEntry.size;
            previewImage = `data:image/webp;base64,${blob.content}`;
          }
        }
        return {
          name: pkg.name,
          title: pkg.runtime.title ?? pkg.catalogTitle ?? pkg.name,
          description: pkg.catalogDescription ?? pkg.description,
          digest: pkg.digest,
          version: pkg.runtime.version,
          sourceKind: pkg.sourceKind,
          scope: pkg.runtime.scope,
          deliveryKind: pkg.runtime.deliveryKind,
          deliveryKinds: [...pkg.runtime.deliveryKinds],
          ...(pkg.runtime.requiredInput
            ? {requiredInput: pkg.runtime.requiredInput}
            : {}),
          ...(pkg.runtime.deliveryCount
            ? {deliveryCount: pkg.runtime.deliveryCount}
            : {}),
          ...(pkg.runtime.deliveryShape
            ? {deliveryShape: pkg.runtime.deliveryShape}
            : {}),
          flowEligible: !!flowMethod(pkg),
          entries: [...pkg.runtime.entries],
          ...(pkg.runtime.role ? {role: pkg.runtime.role} : {}),
          reasoningEffort: pkg.runtime.reasoningEffort,
          ...(previewImage ? {previewImage} : {}),
          ...(pkg.generationKind ? {generationKind: pkg.generationKind} : {}),
        };
      });
  }

  /**
   * Matches user utterance against read-only Skills declaring `studioPhrases`.
   * Returns exact highest-specificity matches; ambiguous ties require explicit user selection.
   */
  async matchStudioPhrase(
    utterance: string,
    projectId: string,
  ): Promise<{matched?: StudioPhraseMatch; ambiguous?: StudioPhraseMatch[]}> {
    if (!utterance.trim()) return {};
    return matchStudioSkill(utterance, await this.discover(projectId));
  }
}

function canvasOrder(pkg: DynamicSkillPackage) {
  const {entries, canvasOrder} = pkg.runtime;
  if (entries.length === 1 && entries[0] === 'canvas' && canvasOrder)
    return canvasOrder;
  return Number.MAX_SAFE_INTEGER;
}

export function matchStudioSkill(
  utterance: string,
  packages: readonly DynamicSkillPackage[],
): {matched?: StudioPhraseMatch; ambiguous?: StudioPhraseMatch[]} {
  const normalized = utterance.trim().toLowerCase();
  const candidates: StudioPhraseMatch[] = [];
  for (const pkg of packages) {
    if (pkg.runtime.scope === 'canvas-selection') continue;
    if (
      !['text', 'json-string-list', 'evidence-review'].includes(
        pkg.runtime.deliveryKind,
      )
    ) {
      continue;
    }
    const best = pkg.runtime.studioPhrases
      .filter(phrase => normalized.includes(phrase.toLowerCase()))
      .sort((a, b) => b.length - a.length)[0];
    if (best) {
      candidates.push({skill: pkg, phrase: best});
    }
  }
  if (candidates.length === 0) return {};
  candidates.sort((a, b) => b.phrase.length - a.phrase.length);
  const topLen = candidates[0]!.phrase.length;
  const tied = candidates.filter(c => c.phrase.length === topLen);
  if (tied.length > 1) return {ambiguous: tied};
  return {matched: tied[0]!};
}
