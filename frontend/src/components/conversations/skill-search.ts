import type { CatalogSkill } from "./conversation-skill-picker";

// These are search terms only. Eligibility, version pinning and execution
// always use the scoped catalogue, including an author's own methods.
const tasks = new Map<string, string[]>([
  ["编剧", ["short-drama-write", "novel-script", "em-outline-to-script"]],
  ["写剧本", ["short-drama-write", "novel-script", "em-outline-to-script"]],
  [
    "剧本医生",
    [
      "short-drama-review",
      "episode-continuity-review",
      "episode-hook-review",
      "project-evidence-review",
    ],
  ],
  ["改对白", ["sw-dialogue"]],
  ["台词", ["sw-dialogue"]],
  [
    "分镜",
    [
      "short-drama-storyboard",
      "drama-shot-list",
      "drama-scene-shots",
      "director-master",
      "novel-storyboard",
      "product-storyboard",
    ],
  ],
  ["视频拆解", ["short-drama-breakdown", "canvas-video-analysis"]],
]);

export function matchSkills(skills: CatalogSkill[], search: string) {
  const query = search.trim().toLowerCase();
  if (!query) return skills;
  const aliases = tasks.get(
    ["拆分镜", "分镜师", "分镜脚本", "分镜表"].includes(query) ? "分镜" : query,
  );
  const rank = (skill: CatalogSkill) => {
    const name = skill.name?.toLowerCase();
    if (name === query) return 0;
    const priority = aliases?.indexOf(skill.builtin_name ?? "") ?? -1;
    if (priority >= 0) return 1 + priority;
    if (
      name?.includes(query) ||
      skill.builtin_name?.toLowerCase().includes(query)
    )
      return 20;
    if (
      (!aliases || !skill.builtin_name) &&
      skill.description?.toLowerCase().includes(query)
    )
      return 30;
    return -1;
  };
  return skills
    .map((skill) => ({ skill, priority: rank(skill) }))
    .filter((row) => row.priority >= 0)
    .sort((a, b) => a.priority - b.priority)
    .map((row) => row.skill);
}
