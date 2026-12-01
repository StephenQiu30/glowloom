import { z } from 'zod';
import type { PinnedSkill } from './loader.js';

const builtinSkillPins = z
  .array(
    z
      .object({
        name: z.string().max(128),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
  )
  .max(32)
  .optional();

export interface BuiltinSkill {
  name: string;
  title: string;
  description: string;
  digest: string;
  domain_kind?: string;
  version?: string;
}

export function builtinSkillCatalog(
  skills: readonly PinnedSkill[],
): BuiltinSkill[] {
  return skills.flatMap((skill) =>
    skill.catalogTitle
      ? [
          {
            name: skill.name,
            title: skill.catalogTitle,
            description: skill.description,
            digest: skill.digest,
          },
        ]
      : [],
  );
}

export function resolveBuiltinSkills(
  skills: readonly PinnedSkill[],
  request: unknown,
): { skills: PinnedSkill[] } | { error: string } {
  const parsed = builtinSkillPins.safeParse(request);
  if (!parsed.success) {
    return { error: 'Invalid Skill selection' };
  }
  const pins = parsed.data ?? [];
  const catalog = new Map(
    builtinSkillCatalog(skills).map((skill) => [skill.name, skill.digest]),
  );
  const selected = new Map<string, PinnedSkill>();
  for (const { name, digest } of pins) {
    const pkg = skills.find((skill) => skill.name === name);
    if (!pkg || catalog.get(name) !== digest || selected.has(name)) {
      return { error: 'Selected Skill changed or is unavailable' };
    }
    selected.set(name, pkg);
  }
  return { skills: [...selected.values()] };
}
