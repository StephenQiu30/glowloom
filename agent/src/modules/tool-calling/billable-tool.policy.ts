const BILLABLE_TOOLS = new Set([
  'media_submit_image',
  'media_submit_video_i2v',
  'media_submit_tts',
  'media_submit_lipsync',
  'canvas_split_grid_2x2',
  'timeline_export_render',
]);

export function isBillableTool(name: string): boolean {
  return BILLABLE_TOOLS.has(name);
}
