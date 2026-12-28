import type {Logger} from 'pino';
import {type SkillParserService} from '@/modules/skill/skill-parser.service.js';
import type {
  DynamicSkillPackage,
  SkillProvider,
  SkillSourceKind,
} from '@/modules/skill/skill.types.js';

export interface RemoteSkillRecord {
  name: string;
  enabled?: boolean;
  resourceHash?: string;
  sourceKind: SkillSourceKind;
  body: string;
  resources?: Record<string, string | Uint8Array>;
}

export type RemoteSkillFetcher = (
  projectId?: string,
) => Promise<RemoteSkillRecord[]>;

/**
 * Runtime DB/Go Skill provider fetching published builtin, marketplace,
 * team, and project-private immutable Skill versions via Go authority.
 */
export class DbSkillProvider implements SkillProvider {
  readonly providerName = 'db:go-business';

  constructor(
    private readonly fetcher: RemoteSkillFetcher,
    private readonly parser: SkillParserService,
    private readonly logger?: Pick<Logger, 'warn'>,
  ) {}

  async list(projectId?: string): Promise<DynamicSkillPackage[]> {
    return (await this.catalog(projectId)).packages;
  }

  async catalog(projectId?: string) {
    const records = await this.fetcher(projectId);
    const blocked = new Set<string>();
    const packages: DynamicSkillPackage[] = [];
    for (const record of records) {
      if (record.enabled === false) {
        blocked.add(record.name);
        continue;
      }
      try {
        const files = new Map<string, Buffer>();
        files.set('SKILL.md', Buffer.from(record.body, 'utf8'));
        for (const [relPath, encoded] of Object.entries(
          record.resources ?? {},
        )) {
          if (relPath === 'SKILL.md')
            throw new Error('Skill body must not be shadowed by a resource');
          // gRPC already delivers bytes. Legacy JSON providers use base64.
          files.set(
            relPath,
            typeof encoded === 'string'
              ? Buffer.from(encoded, 'base64')
              : Buffer.isBuffer(encoded)
                ? encoded
                : Buffer.from(encoded),
          );
        }
        const pkg = this.parser.parsePackage(
          record.name,
          files,
          record.sourceKind,
        );
        if (record.resourceHash && record.resourceHash !== pkg.digest)
          throw new Error('Published Skill digest mismatch');
        packages.push(pkg);
      } catch (error: unknown) {
        blocked.add(record.name);
        this.logger?.warn(
          {
            skill: record.name,
            err: error instanceof Error ? error.message : String(error),
          },
          'Skipping malformed remote Skill record from DB provider',
        );
      }
    }
    return {packages: packages.filter(pkg => !blocked.has(pkg.name)), blocked};
  }
}
