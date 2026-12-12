import type {Logger} from 'pino';
import {type SkillParserService} from '../skill-parser.service.js';
import type {
  DynamicSkillPackage,
  SkillProvider,
  SkillSourceKind,
} from '../skill.types.js';

export interface RemoteSkillRecord {
  name: string;
  sourceKind: SkillSourceKind;
  body: string;
  resources?: Record<string, string>;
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
    const records = await this.fetcher(projectId);
    const packages: DynamicSkillPackage[] = [];
    for (const record of records) {
      try {
        const files = new Map<string, Buffer>();
        files.set('SKILL.md', Buffer.from(record.body, 'utf8'));
        for (const [relPath, encoded] of Object.entries(
          record.resources ?? {},
        )) {
          files.set(relPath, Buffer.from(encoded, 'base64'));
        }
        packages.push(
          this.parser.parsePackage(record.name, files, record.sourceKind),
        );
      } catch (error: unknown) {
        this.logger?.warn(
          {
            skill: record.name,
            err: error instanceof Error ? error.message : String(error),
          },
          'Skipping malformed remote Skill record from DB provider',
        );
      }
    }
    return packages;
  }
}
