import type { CanvasNodeData } from "../types/canvas.ts";

export function shotPresentation(node: CanvasNodeData) {
  if (node.type !== "text") return;
  const raw = node.documentData?.parameters?.values?.storyboard;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const { version, board, position, count } = raw as Record<string, unknown>;
  if (
    version !== 1 ||
    typeof board !== "string" ||
    !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(board) ||
    typeof position !== "number" ||
    !Number.isInteger(position) ||
    position < 1 ||
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count < position ||
    count > 100
  )
    return;
  return { board, position, count };
}

// The original title remains available for rename, search and references.
export function shotHeading(node: CanvasNodeData, title: string) {
  const texts = node.metadata?.texts;
  if (!title.startsWith("分镜 · ") || (texts && texts.length > 1)) return title;
  const content = texts?.[0]?.content || node.metadata?.content;
  const action = content?.match(/^画面描述[：:][ \t]*(.+)$/mu)?.[1]?.trim();
  return action && title === "分镜 · " + action ? "分镜" : title;
}
