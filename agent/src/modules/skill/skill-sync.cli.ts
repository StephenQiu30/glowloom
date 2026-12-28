import {createHash} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createSkillSyncPool} from '@/infrastructure/postgres/postgres-pool.factory.js';
import {
  BUILTIN_SKILL_DIRECTORY,
  resourceDirectory,
} from '@/config/agent.config.js';
import {FsSkillProvider} from '@/modules/skill/providers/fs-skill.provider.js';
import {SkillParserService} from '@/modules/skill/skill-parser.service.js';
import type {DynamicSkillPackage} from '@/modules/skill/skill.types.js';

const SYSTEM_NIL_UUID = '00000000-0000-0000-0000-000000000000';

export interface BuiltinSkillSyncRecord {
  skillId: string;
  name: string;
  version: string;
  resourceHash: string;
  sourceKind: 'builtin';
  description: string;
  body: string;
  resources: Record<string, string>;
  metadata: Record<string, unknown>;
}

function deterministicUuidV5Like(seed: string): string {
  const hex = createHash('sha256')
    .update(`glowloom:skill:builtin:${seed}`)
    .digest('hex')
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Builds idempotent database sync records from the Git source-of-truth
 * `resources/skills/` directory. Never executes DDL; safe for offline CI/deploy
 * sync into `agent_business.skill_version`.
 */
export async function buildBuiltinSkillSyncRecords(
  skillsDir = resourceDirectory(BUILTIN_SKILL_DIRECTORY),
): Promise<BuiltinSkillSyncRecord[]> {
  const parser = new SkillParserService();
  const provider = new FsSkillProvider([skillsDir], 'builtin', parser);
  const packages: DynamicSkillPackage[] = await provider.list();

  return packages.map(pkg => {
    const blobByHash = new Map(pkg.blobs.map(b => [b.hash, b]));
    let body = '';
    const resources: Record<string, string> = {};
    for (const [relPath, entry] of Object.entries(pkg.tree.entries)) {
      const blob = blobByHash.get(entry.blobHash);
      if (!blob) continue;
      if (relPath === 'SKILL.md') {
        body =
          entry.encoding === 'base64'
            ? Buffer.from(blob.content, 'base64').toString('utf8')
            : blob.content;
      } else {
        resources[relPath] =
          entry.encoding === 'base64'
            ? blob.content
            : Buffer.from(blob.content, 'utf8').toString('base64');
      }
    }
    return {
      skillId: deterministicUuidV5Like(pkg.name),
      name: pkg.name,
      version: pkg.runtime.version,
      resourceHash: pkg.digest,
      sourceKind: 'builtin',
      description: pkg.description,
      body,
      resources,
      metadata: pkg.runtime,
    };
  });
}

/**
 * Idempotently publishes immutable builtin Skill versions into `agent_business.skill_version`
 * using an authorized app/operator DSN (zero DDL, parameterized SQL).
 */
export async function syncBuiltinSkillsToDatabase(
  dsn: string,
  skillsDir = resourceDirectory(BUILTIN_SKILL_DIRECTORY),
): Promise<{synced: number; names: string[]}> {
  const records = await buildBuiltinSkillSyncRecords(skillsDir);
  const pool = createSkillSyncPool(dsn);
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const record of records) {
        const result = await client.query(
          `INSERT INTO agent_business.skill_version (
            skill_id, version, resource_hash,
            owner_actor_id, org_id, scope_id,
            name, description, body, resources,
            enabled, source_kind, metadata, published_at, revoked_at
          ) VALUES (
            $1, $2, $3,
            $4, $4, $4,
            $5, $6, $7, $8::jsonb,
            true, 'builtin', $9::jsonb, clock_timestamp(), NULL
          )
          ON CONFLICT (skill_id, version) DO UPDATE SET
            published_at = COALESCE(agent_business.skill_version.published_at, clock_timestamp())
          WHERE agent_business.skill_version.source_kind = 'builtin'
            AND agent_business.skill_version.resource_hash = EXCLUDED.resource_hash
          RETURNING skill_id`,
          [
            record.skillId,
            record.version,
            record.resourceHash,
            SYSTEM_NIL_UUID,
            record.name,
            record.description,
            record.body,
            JSON.stringify(record.resources),
            JSON.stringify(record.metadata),
          ],
        );
        if (result.rowCount !== 1) {
          throw new Error(
            `Skill ${record.name}@${record.version} already exists with different content; publish a new version`,
          );
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
  return {
    synced: records.length,
    names: records.map(r => r.name),
  };
}

function readFlag(args: readonly string[], name: string): string | undefined {
  const prefix = `${name}=`;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === name) return args[i + 1];
    if (arg?.startsWith(prefix)) return arg.slice(prefix.length);
  }
  return undefined;
}

async function runCli(argv: readonly string[]): Promise<void> {
  const dryRun = argv.includes('--dry-run');
  const skillsDir =
    readFlag(argv, '--skills-dir') ??
    resourceDirectory(BUILTIN_SKILL_DIRECTORY);
  const dsn =
    readFlag(argv, '--dsn') ??
    process.env.GLOWLOOM_SKILL_SYNC_DB_DSN?.trim() ??
    process.env.DATABASE_URL?.trim();

  if (dryRun || !dsn) {
    const records = await buildBuiltinSkillSyncRecords(skillsDir);
    process.stdout.write(
      `${JSON.stringify(
        {
          mode: 'dry-run',
          skillsDir,
          count: records.length,
          skills: records.map(r => ({
            name: r.name,
            version: r.version,
            sourceKind: r.sourceKind,
            deliveryKind: r.metadata.deliveryKind,
            scope: r.metadata.scope,
            digest: r.resourceHash.slice(0, 12),
          })),
        },
        null,
        2,
      )}\n`,
    );
    if (!dryRun && !dsn) {
      process.stderr.write(
        'No --dsn or GLOWLOOM_SKILL_SYNC_DB_DSN provided; executed dry-run only.\n',
      );
    }
    return;
  }

  const result = await syncBuiltinSkillsToDatabase(dsn, skillsDir);
  process.stdout.write(
    `${JSON.stringify({mode: 'sync', ...result}, null, 2)}\n`,
  );
}

const entrypoint = process.argv[1];
const isDirectExecution =
  entrypoint !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(entrypoint)).href;

if (isDirectExecution) {
  await runCli(process.argv.slice(2));
}
