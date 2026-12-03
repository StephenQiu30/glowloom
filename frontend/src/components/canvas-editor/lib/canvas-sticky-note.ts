import type { CanvasNodeData } from "../types/canvas.ts";

export const stickyNoteType = "sticky_note";
export const stickyNoteTitle = "便签";
export const stickyNoteSize = { width: 320, height: 320 };
export const stickyNoteTextLimit = 2000;
export const stickyNoteColors = [
  { id: "neutral", label: "灰色", color: "#dcdee0" },
  { id: "cyan", label: "青色", color: "#83dbe5" },
  { id: "indigo", label: "靛蓝色", color: "#909bfe" },
  { id: "purple", label: "紫色", color: "#d3a2f8" },
  { id: "orange", label: "橙色", color: "#f2b57f" },
  { id: "yellow", label: "黄色", color: "#f2db7f" },
] as const;
export const stickyNoteFonts = [
  { id: "auto", label: "自动", size: 0 },
  { id: "small", label: "小字", size: 16 },
  { id: "body", label: "正文", size: 24 },
  { id: "title", label: "标题", size: 40 },
  { id: "large", label: "大标题", size: 64 },
] as const;
export const stickyNoteReactions = [
  "👍",
  "❤️",
  "🔥",
  "🎉",
  "✅",
  "🚀",
] as const;
export type NoteActor = { id: string; name: string };
export type NoteSetting = Record<string, unknown>;

export function changeStickyNote(node: CanvasNodeData, patch: NoteSetting) {
  const parameters = node.documentData?.parameters;
  const values = { ...parameters?.values, ...patch };
  for (const key of Object.keys(patch))
    if (values[key] === undefined) delete values[key];
  return {
    ...node,
    documentData: {
      ...node.documentData,
      id: node.id,
      title: node.title,
      type: stickyNoteType,
      width: node.width,
      height: node.height,
      position: node.position,
      zIndex: node.documentData?.zIndex ?? 1,
      nodeTypeVersion: 1,
      parameters: { ...parameters, mode: "MANUAL", values },
    },
  };
}

export function noteSettings(node: CanvasNodeData, actor?: NoteActor) {
  const values = node.documentData?.parameters?.values ?? {};
  const color =
    stickyNoteColors.find((choice) => choice.id === values.color) ??
    stickyNoteColors[5];
  const font =
    stickyNoteFonts.find((choice) => choice.id === values.fontSize) ??
    stickyNoteFonts[0];
  const reactionKey = actor ? `reaction:${actor.id}` : undefined;
  const mine = reactionKey ? values[reactionKey] : undefined;
  const reactions = Object.entries(values).filter(([key]) =>
    key.startsWith("reaction:"),
  );
  return {
    color,
    font,
    author: typeof values.author === "string" ? values.author : "",
    showAuthor: values.showAuthor === true,
    reactionKey,
    mine: Array.isArray(mine)
      ? mine.filter((emoji): emoji is string => typeof emoji === "string")
      : [],
    counts: stickyNoteReactions.map((emoji) => ({
      emoji,
      count: reactions.filter(
        ([, selected]) => Array.isArray(selected) && selected.includes(emoji),
      ).length,
    })),
  };
}
