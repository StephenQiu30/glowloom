import {promptByRole} from '../../../config/agent-prompts.config.js';
import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import type {SkillRegistry} from '../../skill/skill-definition.loader.js';

export type PipelineSkillCatalog =
  Pick<SkillRegistry, 'get'> | {discover(): Promise<readonly {name: string}[]>};

const roles = z.custom<keyof typeof promptByRole>(
  value => typeof value === 'string' && Object.hasOwn(promptByRole, value),
  'Unknown Agent role',
);

export const pipelineApprovalGateSchema = z.object({
  required: z.boolean().default(true),
  stageKey: z.string().min(1),
  quoteTool: z.string().min(1).optional(),
  summary: z.string().optional(),
});

export const pipelineStageSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    role: roles,
    skill: z.string().min(1),
    reviewer: roles.optional(),
    remoteReview: z.literal(true).optional(),
    maxReviewRounds: z.number().int().min(1).max(5).default(2),
    approvalGate: pipelineApprovalGateSchema.optional(),
  })
  .refine(
    stage =>
      !stage.remoteReview ||
      (stage.role === 'continuity_reviewer' && !stage.approvalGate),
    'Remote review must be read-only',
  );

export const pipelineDefinitionSchema = z
  .object({
    id: z.string().min(1),
    version: z.string().min(1).default('1.0.0'),
    description: z.string().default(''),
    defaultAspectRatio: z
      .string()
      .regex(/^[1-9]\d*:[1-9]\d*$/)
      .default('9:16'),
    stages: z.array(pipelineStageSchema).min(1),
  })
  .refine(
    ({stages}) => new Set(stages.map(stage => stage.id)).size === stages.length,
    'Duplicate stage ID',
  )
  .refine(({stages}) => {
    const gates = stages.flatMap(stage =>
      stage.approvalGate ? [stage.approvalGate.stageKey] : [],
    );
    return new Set(gates).size === gates.length;
  }, 'Duplicate approval stage key');

export type PipelineStage = z.infer<typeof pipelineStageSchema>;
export type PipelineDefinition = z.infer<typeof pipelineDefinitionSchema>;

export class PipelineRegistry {
  private readonly pipelines = new Map<string, PipelineDefinition>();
  private readonly dirs: string[];

  constructor(dirs: string[] = []) {
    this.dirs = dirs;
  }

  async reload(skills?: PipelineSkillCatalog): Promise<PipelineDefinition[]> {
    const discovered = new Map<string, PipelineDefinition>();
    const knownSkillNames =
      skills && 'discover' in skills
        ? new Set((await skills.discover()).map(pkg => pkg.name))
        : undefined;
    for (const dir of this.dirs) {
      const entries = await readdir(dir, {withFileTypes: true});
      for (const entry of entries) {
        if (!entry.name.endsWith('.json')) continue;
        const file = path.join(dir, entry.name);
        try {
          if (!entry.isFile()) throw new Error('Expected a regular JSON file');
          const raw = await readFile(file, 'utf8');
          const parsed = pipelineDefinitionSchema.parse(JSON.parse(raw));
          if (discovered.has(parsed.id))
            throw new Error(`Duplicate pipeline ID: ${parsed.id}`);
          if (skills) {
            for (const stage of parsed.stages) {
              const found = knownSkillNames
                ? knownSkillNames.has(stage.skill)
                : 'get' in skills && Boolean(skills.get(stage.skill));
              if (!found)
                throw new Error(
                  `Unknown Skill ${stage.skill} in stage ${stage.id}`,
                );
            }
          }
          discovered.set(parsed.id, parsed);
        } catch (cause) {
          throw new Error(`Invalid pipeline file: ${file}: ${String(cause)}`, {
            cause,
          });
        }
      }
    }
    this.pipelines.clear();
    for (const [id, definition] of discovered)
      this.pipelines.set(id, definition);
    return this.list();
  }

  register(definition: PipelineDefinition): void {
    this.pipelines.set(
      definition.id,
      pipelineDefinitionSchema.parse(definition),
    );
  }

  get(id: string): PipelineDefinition | undefined {
    return this.pipelines.get(id);
  }

  list(): PipelineDefinition[] {
    return Array.from(this.pipelines.values());
  }
}
