import {reasoningEffortSchema as skillReasoningEffortSchema} from '@/modules/reasoning/reasoning.types.js';
import {z} from 'zod';
import {
  requiredSkillInput,
  skillRoleSchema,
  skillDeliveryKindSchema,
  pinnedSkillSchema,
  type PinnedSkill,
} from '@/modules/skill/skill-definition.loader.js';

export const skillScopeSchema = z.enum([
  'submitted-text',
  'current-project',
  'canvas-selection',
]);
export type SkillScope = z.infer<typeof skillScopeSchema>;

export {skillDeliveryKindSchema} from '@/modules/skill/skill-definition.loader.js';
export type SkillDeliveryKind = z.infer<typeof skillDeliveryKindSchema>;

export {skillRoleSchema} from '@/modules/skill/skill-definition.loader.js';
export type SkillRole = z.infer<typeof skillRoleSchema>;

export {skillReasoningEffortSchema};
export type SkillReasoningEffort = z.infer<typeof skillReasoningEffortSchema>;

export const skillSourceKindSchema = z.enum([
  'builtin',
  'mounted',
  'marketplace',
  'team',
  'project',
  'private',
]);
export type SkillSourceKind = z.infer<typeof skillSourceKindSchema>;

export const skillRuntimeMetadataSchema = z.object({
  canvasOrder: z.number().int().positive().optional(),
  requiredInput: requiredSkillInput.optional(),
  version: z.string().default('1.0.0'),
  title: z.string().trim().min(1).max(128).optional(),
  source: z.string().optional(),
  scope: skillScopeSchema.default('submitted-text'),
  entries: z.array(z.string().trim().min(1)).default([]),
  deliveryKind: skillDeliveryKindSchema.default('text'),
  deliveryKinds: z.array(z.string().trim().min(1)).default([]),
  deliveryCount: z.number().int().min(1).max(100).optional(),
  deliveryShape: z.literal('shot-list').optional(),
  deliveryMinEpisodes: z.number().int().min(1).max(8).optional(),
  role: skillRoleSchema.optional(),
  studioSpecialist: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,63}$/)
    .optional(),
  contextRead: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,63}$/)
    .optional(),
  tools: z.array(z.string().trim().min(1)).default([]),
  optionalTools: z.array(z.string().trim().min(1)).default([]),
  mcpServers: z.array(z.string().trim().min(1)).default([]),
  studioPhrases: z.array(z.string().trim().min(2).max(100)).default([]),
  reasoningEffort: skillReasoningEffortSchema.default('low'),
});
export type SkillRuntimeMetadata = z.infer<typeof skillRuntimeMetadataSchema>;

export const dynamicSkillPackageSchema = pinnedSkillSchema.extend({
  sourceKind: skillSourceKindSchema,
  runtime: skillRuntimeMetadataSchema,
});
export type DynamicSkillPackage = z.infer<typeof dynamicSkillPackageSchema>;

export interface SkillCatalogProjection {
  name: string;
  title: string;
  description: string;
  digest: string;
  version: string;
  sourceKind: SkillSourceKind;
  scope: SkillScope;
  deliveryKind: SkillDeliveryKind;
  deliveryKinds: string[];
  requiredInput?: z.infer<typeof requiredSkillInput>;
  deliveryCount?: number;
  deliveryShape?: 'shot-list';
  flowEligible: boolean;
  entries: string[];
  role?: SkillRole;
  reasoningEffort: SkillReasoningEffort;
  previewImage?: string;
  generationKind?: 'image' | 'video';
}

export interface SkillProvider {
  readonly providerName: string;
  list(
    projectId?: string,
    excludedNames?: ReadonlySet<string>,
  ): Promise<DynamicSkillPackage[]>;
}

export type PinnedSkillRef = Pick<PinnedSkill, 'name' | 'digest'>;
