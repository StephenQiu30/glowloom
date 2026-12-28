import {z} from 'zod';
import {AgentError} from '@/common/errors/agent.errors.js';
import type {PinnedSkill} from '@/modules/skill/skill-definition.loader.js';
import type {DynamicSkillPackage} from '@/modules/skill/skill.types.js';
import {
  dynamicSkillToDomainSnapshot,
  hasRuntimeContract,
} from '@/modules/skill/skill-contract.adapter.js';
import {
  checkDomainSelection,
  domainSelectionSchema,
  DomainError,
  validateDomainValue,
  studioContext,
  type DomainSnapshot,
} from '@/modules/skill/skill-domains.loader.js';
import {resolveBuiltinSkills} from '@/modules/skill/skill-catalog.service.js';
import {
  matchStudioSkill,
  type DynamicSkillRegistryService,
} from '@/modules/skill/skill-registry.service.js';

export async function resolveAdmissionSkills(input: {
  registry: Pick<DynamicSkillRegistryService, 'discover'>;
  projectId: string;
  goal: string;
  manifest: Record<string, unknown>;
  workflowSkills?: readonly string[];
  omitDefaultSkills?: boolean;
  loadPrivate: () => Promise<PinnedSkill[]>;
}): Promise<{skills: PinnedSkill[]; domain?: DomainSnapshot}> {
  const {registry, projectId, goal, manifest, workflowSkills, loadPrivate} =
    input;
  // This snapshot lives only for admission. Execution must still reauthorize each action.
  let catalog: Promise<DynamicSkillPackage[]> | undefined;
  const discover = () => (catalog ??= registry.discover(projectId));
  const studio = studioContext.optional().safeParse(manifest.studio_context);
  if (!studio.success)
    throw new AgentError('invalid_request', '无效的工作室上下文。');
  checkDomainSelection(manifest);
  if (
    studio.data?.source_segment &&
    (manifest.shot_production !== undefined ||
      manifest.character_turnaround !== undefined)
  )
    throw new AgentError('invalid_request', '请单独核对原片段。');
  const sheet = manifest.character_turnaround;
  if (sheet !== undefined) {
    const target = z
      .object({
        entry_id: z.string().uuid(),
        version_id: z.string().uuid(),
        expected_revision: z.number().int().positive().max(2147483647),
        look_id: z.string().uuid().optional(),
      })
      .strict();
    if (
      !z
        .union([
          target,
          z
            .array(target)
            .min(2)
            .max(20)
            .refine(
              items =>
                new Set(items.map(t => t.entry_id)).size === items.length,
            ),
        ])
        .safeParse(sheet).success ||
      [
        'creation_flow',
        'shot_production',
        'creative_brief_id',
        'canvas_selection',
        'canvas_references',
        'shot_field',
        'script_episode',
        'script_excerpt',
        'workflow',
        'approval_operation_id',
        'approval_batch_id',
        'requires_approval',
        'project_evidence',
        'pipeline_id',
      ].some(key => manifest[key] !== undefined)
    )
      throw new AgentError('invalid_request', '请单独选择已确认的角色和造型。');
  }
  if (manifest.shot_production !== undefined || sheet !== undefined) {
    if (
      workflowSkills ||
      manifest.domain_package !== undefined ||
      manifest.builtin_skills !== undefined ||
      manifest.skill_names !== undefined ||
      (manifest.skills !== undefined &&
        (!Array.isArray(manifest.skills) || manifest.skills.length))
    )
      throw new AgentError(
        'invalid_request',
        sheet !== undefined
          ? '三视图任务不能同时启用其他技能。'
          : '请单独为所选分镜发起制作。',
      );
    return {skills: []};
  }
  const allowStudioMatch = Boolean(
    manifest.studio_context &&
    !workflowSkills &&
    !manifest.requires_approval &&
    [
      'domain_package',
      'builtin_skills',
      'skill_names',
      'script_episode',
      'script_excerpt',
      'canvas_selection',
      'shot_field',
      'project_evidence',
      'approval_operation_id',
      'approval_batch_id',
    ].every(key => manifest[key] === undefined) &&
    (manifest.skills === undefined ||
      (Array.isArray(manifest.skills) && manifest.skills.length === 0)),
  );
  const selectedDomain = await selectDynamicSkillContract(
    manifest,
    discover,
    goal,
    allowStudioMatch,
  );

  if (studio.data?.source_segment) {
    const contract = selectedDomain?.domain.contract;
    const tool = contract?.tools[0];
    if (
      !selectedDomain?.domain.catalogDigest ||
      contract?.output.type !== 'text' ||
      contract.scope !== 'current-project' ||
      contract.tools.length !== 1 ||
      tool?.name !== 'media_reference_inspect' ||
      tool.effect !== 'read' ||
      (tool.server && tool.server !== 'glowloom') ||
      typeof manifest.reference_images !== 'number' ||
      manifest.reference_images < 3 ||
      workflowSkills
    )
      throw new AgentError(
        'invalid_request',
        '请为原片段选择只读核对方法和支持三帧参考的模型。',
      );
  }
  if (selectedDomain) {
    checkDomainSelection(manifest, selectedDomain.domain);
    const metadata = selectedDomain.skills[0].runtime;
    if (metadata?.requiredInput === 'single_image_flow')
      throw new AgentError(
        'invalid_request',
        '请在创作流程的最后一步使用单张画面报价。',
      );
    if (
      (metadata?.requiredInput === 'source_segment' &&
        !studio.data?.source_segment) ||
      (metadata?.requiredInput === 'creative_brief' &&
        !z.uuid().safeParse(manifest.creative_brief_id).success) ||
      (metadata?.requiredInput === 'script_excerpt' && !manifest.script_excerpt)
    ) {
      throw new AgentError(
        'invalid_request',
        '请先在工作室选择这项方法需要的原片段、商品版本或剧本选段。',
      );
    }
    if (
      metadata?.deliveryShape === 'shot-list' &&
      !z.number().int().min(1).max(100).safeParse(manifest.card_count).success
    ) {
      throw new AgentError(
        'invalid_request',
        '请先为剧本选段指定 1 到 100 的分镜数。',
      );
    }
    return studio.data
      ? {
          ...selectedDomain,
          domain: {...selectedDomain.domain, studioContext: studio.data},
        }
      : selectedDomain;
  }
  const names =
    workflowSkills ??
    z.array(z.string()).max(32).optional().parse(manifest.skill_names);
  if (
    input.omitDefaultSkills &&
    names === undefined &&
    manifest.builtin_skills === undefined &&
    (manifest.skills === undefined ||
      (Array.isArray(manifest.skills) && manifest.skills.length === 0))
  )
    return {skills: []};
  const [all, privateSkills] = await Promise.all([discover(), loadPrivate()]);
  const explicitBuiltin = resolveBuiltinSkills(all, manifest.builtin_skills);
  if ('error' in explicitBuiltin) {
    throw new AgentError('invalid_request', explicitBuiltin.error);
  }
  const selected =
    names === undefined
      ? privateSkills.length === 0 && manifest.builtin_skills === undefined
        ? all
        : explicitBuiltin.skills
      : [...new Set(names)].map(name => {
          const skill =
            privateSkills.find(pkg => pkg.name === name) ??
            all.find(pkg => pkg.name === name);
          if (!skill)
            throw new AgentError('invalid_request', `Unknown Skill: ${name}`);
          return skill;
        });
  const allowsInput = (pkg: PinnedSkill) =>
    !pkg.runtime?.requiredInput ||
    (pkg.runtime.requiredInput === 'single_image_flow' &&
      !!workflowSkills &&
      manifest.creation_flow !== undefined &&
      !pkg.imported);
  if (
    (names || manifest.builtin_skills !== undefined) &&
    selected.some(skill => !allowsInput(skill))
  )
    throw new AgentError(
      'invalid_request',
      '请单独使用已绑定工作室材料的方法。',
    );
  const packages = [
    ...selected.filter(allowsInput),
    ...privateSkills.filter(pkg => !selected.includes(pkg)),
  ];
  if (new Set(packages.map(pkg => pkg.name)).size !== packages.length)
    throw new AgentError('invalid_request', 'Duplicate Skill in run');

  return {skills: packages};
}
async function selectDynamicSkillContract(
  manifest: Record<string, unknown>,
  discover: () => Promise<DynamicSkillPackage[]>,
  goal: string,
  allowStudioMatch: boolean,
): Promise<
  | {
      domain: DomainSnapshot;
      skills: [PinnedSkill];
    }
  | undefined
> {
  if (manifest.domain_package !== undefined) {
    const ref = domainSelectionSchema.safeParse(manifest.domain_package);
    if (!ref.success) {
      throw new DomainError(
        'domain_contract_mismatch',
        'Invalid Skill package reference',
      );
    }
    const packages = await discover();
    const found = packages.find(
      pkg =>
        pkg.name === ref.data.id && pkg.runtime.version === ref.data.version,
    );
    if (!found) {
      throw new DomainError(
        'domain_contract_mismatch',
        `Unknown Skill version: ${ref.data.id}@${ref.data.version}`,
      );
    }
    const domain = {
      ...dynamicSkillToDomainSnapshot(found),
      allowPartial: ref.data.allow_partial,
    };
    validateDomainValue(goal, domain.contract.input);
    return {domain, skills: [found]};
  }

  if (
    Array.isArray(manifest.builtin_skills) &&
    manifest.builtin_skills.length === 1
  ) {
    const pin = z
      .object({
        name: z.string().min(1),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .safeParse(manifest.builtin_skills[0]);
    if (pin.success) {
      const packages = await discover();
      const found = packages.find(pkg => pkg.name === pin.data.name);
      if (found && hasRuntimeContract(found)) {
        if (found.digest !== pin.data.digest) {
          throw new DomainError(
            'domain_contract_mismatch',
            'Selected Skill changed or is unavailable',
          );
        }
        const domain = {
          ...dynamicSkillToDomainSnapshot(found),
          catalogDigest: found.digest,
        };
        validateDomainValue(goal, domain.contract.input);
        return {domain, skills: [found]};
      }
    }
  }

  if (allowStudioMatch) {
    const match = matchStudioSkill(goal, await discover());
    if (match.ambiguous && match.ambiguous.length > 1) {
      throw new DomainError(
        'domain_contract_mismatch',
        `匹配到多个审稿技能（${match.ambiguous.map(m => m.skill.runtime.title ?? m.skill.name).join('、')}），请显式选择。`,
      );
    }
    if (match.matched) {
      const domain = dynamicSkillToDomainSnapshot(match.matched.skill);
      validateDomainValue(goal, domain.contract.input);
      return {domain, skills: [match.matched.skill]};
    }
  }

  return undefined;
}
