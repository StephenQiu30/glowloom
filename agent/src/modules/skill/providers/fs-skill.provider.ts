import {readdir} from 'node:fs/promises';
import path from 'node:path';
import type {Logger} from 'pino';
import {readSkillDirectoryFiles} from '@/modules/skill/skill-definition.loader.js';
import {type SkillParserService} from '@/modules/skill/skill-parser.service.js';
import type {
  DynamicSkillPackage,
  SkillProvider,
  SkillSourceKind,
} from '@/modules/skill/skill.types.js';

const readDirectoryFiles = readSkillDirectoryFiles;

/**
 * Fault-isolated filesystem Skill provider.
 * A malformed SKILL.md logs a warning and is skipped without taking down
 * the rest of the catalog.
 */
export class FsSkillProvider implements SkillProvider {
  readonly providerName: string;
  private scanInFlight: Promise<DynamicSkillPackage[]> | undefined;

  constructor(
    private readonly directories: readonly string[],
    private readonly sourceKind: SkillSourceKind,
    private readonly parser: SkillParserService,
    private readonly logger?: Pick<Logger, 'warn'>,
  ) {
    this.providerName = `fs:${sourceKind}`;
  }

  async list(
    _projectId?: string,
    excludedNames?: ReadonlySet<string>,
  ): Promise<DynamicSkillPackage[]> {
    // The full scan can be shared, a filtered scan depends on project visibility.
    if (excludedNames?.size) return this.scan(excludedNames);
    if (this.sourceKind === 'builtin') {
      this.scanInFlight ??= this.scan().finally(() => {
        this.scanInFlight = undefined;
      });
      return this.scanInFlight;
    }
    return this.scan();
  }

  private async scan(
    excludedNames?: ReadonlySet<string>,
  ): Promise<DynamicSkillPackage[]> {
    const packages = new Map<string, DynamicSkillPackage>();
    for (const root of new Set(this.directories)) {
      let entries;
      try {
        entries = await readdir(root, {withFileTypes: true});
      } catch (error: unknown) {
        this.logger?.warn(
          {
            dir: root,
            err: error instanceof Error ? error.message : String(error),
          },
          'Skill directory unavailable; skipping',
        );
        continue;
      }

      const ordered = entries.sort((a, b) => a.name.localeCompare(b.name));
      // Never cache visibility or skip reading a changed file. A small pool
      // overlaps package reads while the merge keeps directory precedence.
      const loaded: (DynamicSkillPackage | undefined)[] = [];
      let cursor = 0;
      const scanNext = async () => {
        while (cursor < ordered.length) {
          const index = cursor++;
          const entry = ordered[index]!;
          if (entry.name.startsWith('.') || excludedNames?.has(entry.name))
            continue;
          if (entry.isSymbolicLink()) {
            this.logger?.warn(
              {skill: entry.name, dir: root},
              'Ignoring symlinked Skill directory',
            );
            continue;
          }
          if (!entry.isDirectory()) continue;
          const skillDir = path.join(root, entry.name);
          try {
            const files = await readDirectoryFiles(skillDir);
            if (!files.has('SKILL.md')) continue;
            const pkg = this.parser.parsePackage(
              entry.name,
              files,
              this.sourceKind,
            );
            loaded[index] = pkg;
          } catch (error: unknown) {
            this.logger?.warn(
              {
                skill: entry.name,
                dir: root,
                err: error instanceof Error ? error.message : String(error),
              },
              'Malformed Skill package skipped (fault isolated)',
            );
          }
        }
      };
      const concurrency = this.sourceKind === 'builtin' ? 6 : 1;
      await Promise.all(
        Array.from({length: Math.min(ordered.length, concurrency)}, scanNext),
      );
      for (const pkg of loaded) if (pkg) packages.set(pkg.name, pkg);
    }
    return [...packages.values()];
  }
}
