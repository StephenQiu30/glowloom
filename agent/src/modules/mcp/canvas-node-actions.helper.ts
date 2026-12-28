import type {CanvasSceneChange} from '@/modules/tool-calling/canvas-receipt.helper.js';

// Only the verified tool result can propose controls. The client resolves
// labels, eligibility and handlers from the current authorized canvas.
export function sceneSurface(change: CanvasSceneChange, created: string[]) {
  const ids =
    change.kind === 'create' ? created : change.targets.map(t => t.node_id);
  if (!ids.length || ids.length > 64 || new Set(ids).size !== ids.length)
    return;
  return {
    version: 1,
    type: 'canvas.nodes',
    items: ids.map(node_id => ({node_id, actions: ['focus', 'continue']})),
  };
}
