import { z } from 'zod';
import type { PinnedSkill } from './loader.js';

const publicTitles = new Map([
  ['episode-script-analysis', '剧本解析'],
  ['chapter-asset-extraction', '章节资产提取'],
  ['short-drama-storyboard', '短剧分镜'],
  ['character-turnaround-sheet', '角色三视图'],
  ['shot-delivery-review', '镜头交付核查'],
]);

const builtinSkillPins = z
  .array(
    z
      .object({
        name: z.string().max(128),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .strict(),
  )
  .max(publicTitles.size)
  .optional();

export interface BuiltinSkill {
  name: string;
  title: string;
  description: string;
  digest: string;
}

export function builtinSkillCatalog(
  skills: readonly PinnedSkill[],
): BuiltinSkill[] {
  return [...publicTitles].flatMap(([name, title]) => {
    const pkg = skills.find((skill) => skill.name === name);
    return pkg
      ? [{ name, title, description: pkg.description, digest: pkg.digest }]
      : [];
  });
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
