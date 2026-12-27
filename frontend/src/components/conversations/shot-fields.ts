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

// Mirrors the one-line editing contract. Don't offer to replace a field
// that is absent or ambiguous in the current collaborative text.
export function editableShotFields(text: string): ShotField[] {
  const lines = text.split(/\r?\n/u);
  return (Object.keys(shotFields) as ShotField[]).filter((key) => {
    const label = shotFields[key];
    const matching = lines.filter(
      (line) => line.startsWith(label + "：") || line.startsWith(label + ":"),
    );
    if (matching.length !== 1) return false;
    const value = matching[0].slice(label.length + 1);
    return !!value.trim() && Array.from(value).length <= 500;
  });
}
