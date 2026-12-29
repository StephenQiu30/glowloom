import {
  readStoryboardTable,
  storyboardBlocks,
  shotTime,
} from "./storyboard-table";
import { visibleStudioText } from "./studio-ui";

type Position = Pick<API.StoryboardQuote, "board" | "position">;
export type ShotSelection = Position & { source: string; round: string };

export function quotedShotLabel(text: string, { board, position }: Position) {
  const value = visibleStudioText(text, false);
  const legacy = !value.includes("|") && readStoryboardTable(value);
  const groups = legacy ? [legacy] : storyboardBlocks(value);
  const shots = groups[board - 1]?.shots;
  const shot = shots?.[position - 1];
  if (!shots || !shot) return;
  return [
    groups.length > 1 ? `第 ${board} 组` : undefined,
    shot.localNumber && shot.clip ? `片段 ${shot.clip}` : undefined,
    `第 ${shot.number.padStart(2, "0")} 镜`,
    shotTime(shots, position - 1),
  ]
    .filter(Boolean)
    .join(" · ");
}

export async function pinShot(
  text: string,
  selection: ShotSelection,
): Promise<API.StoryboardQuote | undefined> {
  if (
    text.trim() !== selection.source.trim() ||
    !quotedShotLabel(text, selection)
  )
    return;
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 65536) return;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const version = Array.from(new Uint8Array(digest), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
  return { board: selection.board, position: selection.position, version };
}

// Undefined denotes an ordinary quote. A malformed selector must never turn
// into an ordinary quote when the user retries a previously scoped request.
export function readQuotedShot(quote: API.QuotedMessage) {
  const value = quote.shot;
  if (value === undefined) return;
  if (!value || typeof value !== "object") return null;
  const { board, position, version } = value;
  if (
    !Number.isInteger(board) ||
    board < 1 ||
    board > 1024 ||
    !Number.isInteger(position) ||
    position < 1 ||
    position > 100 ||
    typeof version !== "string" ||
    !/^[a-f0-9]{64}$/.test(version)
  )
    return null;
  return { board, position, version };
}
