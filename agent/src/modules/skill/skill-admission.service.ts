import {z} from 'zod';
import {AgentError} from '../../common/errors/agent.errors.js';
import type {PinnedSkill} from './skill-definition.loader.js';
import type {DynamicSkillPackage} from './skill.types.js';
import {
  dynamicSkillToDomainSnapshot,
  hasRuntimeContract,
} from './skill-contract.adapter.js';
import {
  checkDomainSelection,
  domainSelectionSchema,
  DomainError,
  validateDomainValue,
  type DomainSnapshot,
} from './skill-domains.loader.js';
import {resolveBuiltinSkills} from './skill-catalog.service.js';
import {
  matchStudioSkill,
  type DynamicSkillRegistryService,
} from './skill-registry.service.js';

export async function resolveAdmissionSkills(input: {
  registry: Pick<DynamicSkillRegistryService, 'discover'>;
  projectId: string;
  goal: string;
  manifest: Record<string, unknown>;
  workflowSkills?: readonly string[];
  loadPrivate: () => Promise<PinnedSkill[]>;
}): Promise<{skills: PinnedSkill[]; domain?: DomainSnapshot}> {
  const {registry, projectId, goal, manifest, workflowSkills, loadPrivate} =
    input;
  // This snapshot lives only for admission. Execution must still reauthorize each action.
  let catalog: Promise<DynamicSkillPackage[]> | undefined;
  const discover = () => (catalog ??= registry.discover(projectId));
  checkDomainSelection(manifest);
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

  if (selectedDomain) {
    checkDomainSelection(manifest, selectedDomain.domain);
    return selectedDomain;
  }
  const names =
    workflowSkills ??
    z.array(z.string()).max(32).optional().parse(manifest.skill_names);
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
  const packages = [
    ...selected,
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
