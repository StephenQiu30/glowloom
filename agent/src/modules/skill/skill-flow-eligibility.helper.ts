import {
  pinnedToolScope,
  type PinnedSkill,
} from '@/modules/skill/skill-definition.loader.js';

// Used by both the creator's catalog and admission. The browser cannot
// turn a method into a workflow node by sending a tool or delivery type.
export function flowMethod(skill: PinnedSkill | undefined) {
  const runtime = skill?.runtime;
  if (
    !skill?.catalogTitle ||
    !runtime?.entries?.includes('canvas') ||
    (runtime.requiredInput && runtime.requiredInput !== 'single_image_flow') ||
    runtime.deliveryShape ||
    runtime.scope === 'canvas-selection' ||
    skill.generationKind ||
    runtime.mcpServers.length ||
    !runtime.deliveryKind ||
    !['text', 'canvas-scene', 'canvas-cards'].includes(runtime.deliveryKind)
  )
    return;
  const scene = runtime.deliveryKind === 'canvas-scene';
  const cards = runtime.deliveryKind === 'canvas-cards';
  const scope = pinnedToolScope(skill);
  const allowedTools = (scope?.tools ?? []).filter(
    n => !scene || n !== 'canvas_patch_nodes',
  );
  const approval = runtime.requiredInput === 'single_image_flow';
  if (approval) {
    const required = ['catalog_models', 'operation_quote', 'operation_propose'];
    if (
      skill.imported ||
      runtime.deliveryKind !== 'text' ||
      runtime.scope !== 'current-project' ||
      runtime.role !== 'production' ||
      runtime.optionalTools?.length ||
      runtime.studioPhrases.length ||
      allowedTools.length !== required.length ||
      runtime.tools.length !== required.length ||
      !required.every(
        name => allowedTools.includes(name) && runtime.tools.includes(name),
      )
    )
      return;
    return {runtime, scene, cards, allowedTools, approval};
  }
  if (
    allowedTools.some(
      n =>
        ![
          'canvas_get',
          'canvas_read_guide',
          'canvas_inspect',
          'media_list',
        ].includes(n) && !(scene && n === 'canvas_create_scene'),
    ) ||
    (scene && !allowedTools.includes('canvas_create_scene')) ||
    runtime.tools.some(
      n =>
        !allowedTools.includes(n) &&
        !runtime.optionalTools?.includes(n) &&
        !(scene && n === 'canvas_patch_nodes'),
    )
  )
    return;

  return {runtime, scene, cards, allowedTools, approval};
}
