export const shotFields = {
  framing: "景别",
  dialogue: "对白",
  description: "画面描述",
  image_prompt: "首帧提示词",
  video_prompt: "视频提示词",
} as const;
export type ShotField = keyof typeof shotFields;
export function isShotField(name: unknown): name is ShotField {
  return typeof name === "string" && Object.hasOwn(shotFields, name);
}
