import { listBibleEntries } from "@/api/bible";

export const assetLabels = {
  character: "角色",
  location: "场景",
  prop: "道具",
} as const;
export type AssetKind = keyof typeof assetLabels;
export type Suggestion = { kind: AssetKind; name: string; description: string };

export function scriptAssets(text: string) {
  const result = new Map<string, Suggestion>();
  function add(kind: AssetKind, value: string, line: string) {
    const name = value
      .trim()
      .replace(/[（(].*$/u, "")
      .trim();
    if (
      !name ||
      name.length > 48 ||
      /^(旁白|字幕|画外音|音效|转场|镜头|对白|动作|时间|人物|角色|道具|场景|内景|外景|第.+[集场])$/u.test(
        name,
      )
    )
      return;
    const key = kind + ":" + name;
    if (!result.has(key))
      result.set(key, {
        kind,
        name,
        description: Array.from(line).slice(0, 150).join(""),
      });
  }
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const list = /^(人物|角色|道具|场景)[：:]\s*(.+)$/u.exec(line);
    if (list) {
      for (const name of list[2]!.split(/[、，,；;]/u))
        add(
          list[1] === "道具"
            ? "prop"
            : list[1] === "场景"
              ? "location"
              : "character",
          name,
          line,
        );
      continue;
    }
    const place =
      /^(?:第[零〇一二三四五六七八九十百两\d]+场|场景\s*\d+|内景|外景|INT\.|EXT\.)[\s:：、.-]+(?:内景\s+|外景\s+)?(.+?)\s*$/iu.exec(
        line,
      );
    if (place) {
      add(
        "location",
        place[1]!.replace(
          /[\s·—-]+(?:日|夜|白天|黄昏|清晨|傍晚|深夜|黎明|内|外|DAY|NIGHT)(?:\s.*)?$/iu,
          "",
        ),
        line,
      );
      continue;
    }
    const speaker = /^([\p{L}\d· ]{1,16})(?:[（(][^）)]*[）)])?[：:]/u.exec(
      line,
    );
    if (speaker) add("character", speaker[1]!, line);
  }
  return [...result.values()];
}

export async function projectDefinitions(projectID: string, kind: AssetKind) {
  const entries: API.Summary[] = [];
  let cursor: string | undefined;
  do {
    const page = await listBibleEntries({
      pid: projectID,
      kind,
      limit: 200,
      cursor,
    });
    entries.push(
      ...(page.entries ?? []).filter((e) => e.head?.project_id === projectID),
    );
    cursor = page.next_cursor;
  } while (cursor);
  return entries;
}
