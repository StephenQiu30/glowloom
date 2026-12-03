import { z } from 'zod';
import type { PinnedSkill } from './skill-definition.loader.js';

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
  preview_image?: string;
  generation_kind?: 'image' | 'video';
  version?: string;
  scope?: string;
  delivery_kind?: string;
  delivery_kinds?: string[];
  entries?: string[];
  role?: string;
  reasoning_effort?: string;
  source_kind?: string;
}

export function builtinSkillCatalog(
  skills: readonly PinnedSkill[],
): BuiltinSkill[] {
  let previewBudget = 512 * 1024;
  function preview(skill: PinnedSkill) {
    const file = skill.tree.entries['assets/preview.webp'];
    if (!file || file.size > 24 * 1024 || file.size > previewBudget) return {};
    const blob = skill.blobs.find((b) => b.hash === file.blobHash);
    if (!blob || file.encoding !== 'base64') return {};
    const header = Buffer.from(blob.content.slice(0, 16), 'base64');
    if (
      header.toString('ascii', 0, 4) !== 'RIFF' ||
      header.toString('ascii', 8, 12) !== 'WEBP'
    )
      return {};
    previewBudget -= file.size;
    return { preview_image: 'data:image/webp;base64,' + blob.content };
  }
  return skills.flatMap((skill) =>
    skill.catalogTitle
      ? [
          {
            name: skill.name,
            title: skill.catalogTitle,
            description: skill.catalogDescription ?? skill.description,
            ...preview(skill),
            ...(skill.generationKind
              ? { generation_kind: skill.generationKind }
              : {}),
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
    skills
      .filter((skill) => skill.catalogTitle)
      .map((skill) => [skill.name, skill.digest]),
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
