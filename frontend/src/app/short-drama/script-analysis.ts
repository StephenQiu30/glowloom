import { getScriptVersionSourceText } from "@/api/script";
import { RequestError } from "@/lib/request";
import { layoutLine, placeHeading, scriptAssets } from "./script-assets";

export async function readBook(
  pid: string,
  vid: string,
  end: number,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const parts: string[] = [];
  let hash: string | undefined;
  for (let from = 0; from < end; from += 65536) {
    const to = Math.min(end, from + 65536);
    const p = await getScriptVersionSourceText(
      { pid, vid, from, to },
      { signal },
    );
    signal.throwIfAborted();
    if (
      p.script_version_id !== vid ||
      p.span_start !== from ||
      p.span_end !== to ||
      !p.content_hash ||
      (hash && p.content_hash !== hash) ||
      !p.text ||
      Array.from(p.text).length !== to - from
    )
      throw new RequestError("invalid_receipt");
    hash = p.content_hash;
    parts.push(p.text);
    progress(Math.round((to / end) * 100));
  }
  return Array.from(parts.join(""));
}
export function inspectBook(rows: API.Episode[], chars: string[]) {
  return rows.map((row) => {
    const body = chars.slice(row.span_start, row.span_end).join("");
    const lines = body.split("\n");
    const scenes = lines.flatMap((l, i) =>
      placeHeading.test(layoutLine(l)) ? [i] : [],
    );
    const assets = scriptAssets(body);
    return { row, lines, scenes, assets };
  });
}
