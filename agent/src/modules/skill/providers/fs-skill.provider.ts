import {readFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import type {Logger} from 'pino';
import {type SkillParserService} from '../skill-parser.service.js';
import type {
  DynamicSkillPackage,
  SkillProvider,
  SkillSourceKind,
} from '../skill.types.js';

async function readDirectoryFiles(dir: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  async function walk(relative: string): Promise<void> {
    const entries = await readdir(path.join(dir, relative), {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        throw new Error(`Unsupported symlink inside Skill: ${entry.name}`);
      }
      const next = path.posix.join(relative, entry.name);
      if (entry.isDirectory()) {
        await walk(next);
      } else if (entry.isFile()) {
        files.set(next, await readFile(path.join(dir, next)));
      }
    }
  }
  await walk('');
  return files;
}

/**
 * Fault-isolated filesystem Skill provider.
 * A malformed SKILL.md logs a warning and is skipped without taking down
 * the rest of the catalog.
 */
export class FsSkillProvider implements SkillProvider {
  readonly providerName: string;
  private builtinCache: Promise<DynamicSkillPackage[]> | undefined;

  constructor(
    private readonly directories: readonly string[],
    private readonly sourceKind: SkillSourceKind,
    private readonly parser: SkillParserService,
    private readonly logger?: Pick<Logger, 'warn'>,
  ) {
    this.providerName = `fs:${sourceKind}`;
  }

  async list(): Promise<DynamicSkillPackage[]> {
    if (this.sourceKind === 'builtin') {
      this.builtinCache ??= this.scan().catch(error => {
        this.builtinCache = undefined;
        throw error;
      });
      return this.builtinCache;
    }
    return this.scan();
  }

  private async scan(): Promise<DynamicSkillPackage[]> {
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

      for (const entry of entries.sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (entry.name.startsWith('.')) continue;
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
          packages.set(pkg.name, pkg);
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
    }
    return [...packages.values()];
  }
}
