import { getScriptVersionSourceText } from "@/api/script";
import { RequestError } from "@/lib/request";
import { layoutLine, placeHeading, scriptAssets } from "./script-assets";

export function partition(view: API.EpisodeView, pid: string, vid: string) {
  const set = view.head?.confirmed_split_set_id;
  const rows: API.Episode[] = set
    ? (view.episodes ?? [])
        .filter(
          (e) =>
            !e.is_delete &&
            e.project_id === pid &&
            e.script_version_id === vid &&
            e.split_set_id === set,
        )
        .sort((a, b) => a.span_start! - b.span_start!)
    : (view.candidate?.boundaries ?? []);
  if (
    view.version_id !== vid ||
    !rows.length ||
    (!set && view.candidate?.version_id !== vid)
  )
    throw new RequestError("invalid_receipt");
  let end = rows[0]!.span_start!;
  if (!set && end !== (view.candidate?.preface?.end ?? 0))
    throw new RequestError("invalid_receipt");
  for (const row of rows) {
    if (
      !Number.isSafeInteger(row.span_start) ||
      !Number.isSafeInteger(row.span_end) ||
      row.span_start !== end ||
      end < 0 ||
      row.span_end! <= end ||
      row.span_end! > 1500000 ||
      (set && !row.id)
    )
      throw new RequestError("invalid_receipt");
    end = row.span_end!;
  }
  return rows;
}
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
