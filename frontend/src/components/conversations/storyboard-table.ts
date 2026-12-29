import { markdownBlocks } from "@/lib/markdown";

// A table is a read-only presentation of the public reply. It never supplies
// canvas identities, editor actions, URLs or generation parameters.
export type ShotSummary = {
  duration?: string;
  framing?: string;
  angle?: string;
  movement?: string;
};

export type TableShot = ShotSummary & {
  number: string;
  picture: string;
  clip?: string;
  localNumber?: boolean;
  details: [string, string][];
};

function cells(line: string) {
  return line
    .trim()
    .replace(/^\||(?<!\\)\|$/gu, "")
    .split(/(?<!\\)\|/u)
    .map((s) =>
      s
        .trim()
        .replaceAll("\\|", "|")
        .replace(/<br\s*\/?>/giu, "\n"),
    );
}

const columns = {
  number: /^(?:镜号|(?:分镜|镜头)(?:号|编号)?)$/u,
  picture: /^(?:画面(?:内容|描述|起止)?|镜头描述)$/u,
  duration: /^时长(?:[（(](?:秒|s)[）)])?$/iu,
  framing: /^景别(?:\/机位)?$/u,
  angle: /^(?:摄影角度|机位|拍摄角度)$/u,
  movement: /^(?:运镜|镜头运动)$/u,
  clip: /^(?:所属\s*)?(?:clip|片段)(?:编号)?$/iu,
};
type Column = keyof typeof columns;

// Only a short clip ID can disambiguate repeated shot numbers in a prompt.
// Free-form clip names remain display text, never instructions.
function clipID(label?: string) {
  return label?.match(
    /^(?:(?:片段|clip)\s*)?([a-z]?\d{1,4}(?:[.-]\d{1,3})?|[a-z]|[一二三四五六七八九十]{1,3})$/iu,
  )?.[1];
}

function identifierKey(id: string) {
  return id
    .toUpperCase()
    .replace(/\s/gu, "")
    .replace(/^([A-Z#]?)0+(?=\d)/u, "$1");
}

// Older replies may use a numbered list with explicit field names. Do not
// infer omitted columns from the position of an unlabelled value.
function labeledShot(
  number: string,
  heading: string,
  lines: string[],
  timed: boolean,
): TableShot | undefined {
  const fields = new Map<string, string>();
  for (const line of lines) {
    const pair =
      /^[-*]\s+(?:\*\*([^*：:]+)\*\*|([^*：:]+))\s*[：:]\s*(.+)$/u.exec(
        line.trim(),
      );
    if (!pair) return;
    const label = (pair[1] ?? pair[2]).trim();
    if (!label || label.length > 24 || fields.size >= 16 || fields.has(label))
      return;
    fields.set(label, pair[3]);
  }
  // A heading can carry the time range instead of the framing. Keep
  // conflicting time or picture fields as text rather than guessing.
  const duration = timed ? heading : fields.get("时长");
  const framing = fields.get("景别");
  const pictures = ["画面", "画面内容", "画面描述", "描述"].filter((key) =>
    fields.has(key),
  );
  if (
    !(Number(seconds(duration)) > 0) ||
    pictures.length !== 1 ||
    (timed
      ? fields.has("时长") || !(framing || fields.has("视角"))
      : framing !== heading)
  )
    return;
  const details = [...fields].filter(
    ([key]) => ![pictures[0], "时长", "景别", "视角", "运镜"].includes(key),
  );
  return {
    number,
    duration,
    framing,
    picture: fields.get(pictures[0])!,
    angle: fields.get("视角"),
    movement: fields.get("运镜"),
    details,
  };
}

// Require two or more consecutive timed shots, never a mention in prose.
function timedBoard(text: string) {
  if (!/镜/u.test(text) || !/[秒s:]/iu.test(text)) return;
  const blocks = text.trim().split(/\r?\n[ \t]*\r?\n+/u);
  const shots: TableShot[] = [];
  let start = -1;
  let end = -1;
  for (const [index, block] of blocks.entries()) {
    const [first, ...rest] = block.split(/\r?\n/u);
    const line = first.trim().replace(/^#{1,5}\s+/u, "");
    const prefix = /^(\d{1,3})[.、]\s+/u.exec(line);
    const heading = line
      .slice(prefix?.[0].length ?? 0)
      .replace(/^\*\*(.+)\*\*$/u, "$1");
    const match =
      /^(?:第([一二三四五六七八九十]|\d{1,3})镜(?:头)?|镜头\s*([一二三四五六七八九十]|\d{1,3}))\s*(?:[·｜：:]\s*(.+)|\(([^()]+)\)|（([^（）]+)）)$/u.exec(
        heading,
      );
    if (!match) continue;
    const number = match[1] ?? match[2];
    const order = /^\d+$/u.test(number)
      ? Number(number)
      : "零一二三四五六七八九十".indexOf(number);
    if (
      order !== shots.length + 1 ||
      (prefix && Number(prefix[1]) !== order) ||
      order > 100 ||
      (end !== -1 && index !== end)
    )
      return;
    const label = (match[3] ?? match[4] ?? match[5]).trim();
    const timed = Number(seconds(label)) > 0;
    if (!match[3] && !timed) return;
    if (timed && !/^\s*[-*]\s+/u.test(rest[0] ?? "")) {
      const picture = rest.join("\n").trim();
      if (!picture || /[\x60*[\]<>]|\n(?:第|镜头)/u.test(picture)) return;
      shots.push({
        number: String(order),
        duration: label,
        picture,
        details: [],
      });
    } else {
      const shot = labeledShot(String(order), label, rest, timed);
      if (!shot) return;
      shots.push(shot);
    }
    if (start === -1) start = index;
    end = index + 1;
  }
  if (shots.length < 2) return;
  return {
    before: blocks.slice(0, start).join("\n\n"),
    shots,
    after: blocks.slice(end).join("\n\n"),
  };
}

export function readStoryboardTable(text: string, live = false) {
  if (text.length > 65536 || /\x60{3}|~~~|<(?!br\s*\/?>)\/?[a-z]/iu.test(text))
    return;
  if (!text.includes("|")) return live ? undefined : timedBoard(text);
  if (!/镜号|镜头|分镜/u.test(text)) return;
  const lines = text.split(/\r?\n/u);
  const start = lines.findIndex(
    (line, index) =>
      line.includes("|") &&
      /镜号|镜头|分镜/u.test(line) &&
      /^\s*\|?\s*:?-+:?\s*\|/u.test(lines[index + 1] ?? ""),
  );
  const header = lines[start];
  const ruler = lines[start + 1];
  if (!header || !ruler || /^(?: {4}|\t)/u.test(header)) return;
  const labels = cells(header).map((label) =>
    label.replace(/^\*\*(.+)\*\*$/u, "$1"),
  );
  const separators = cells(ruler);
  if (
    labels.length < 3 ||
    labels.length > 16 ||
    labels.some((name) => !name || name.length > 24) ||
    new Set(labels).size !== labels.length ||
    separators.length !== labels.length ||
    !separators.every((s) => /^:?-+:?$/u.test(s))
  )
    return;

  const fields = new Map<Column, number>();
  const extras: number[] = [];
  for (const [index, label] of labels.entries()) {
    const key = (Object.keys(columns) as Column[]).find((k) =>
      columns[k].test(label),
    );
    if (!key) extras.push(index);
    else if (fields.has(key)) return;
    else fields.set(key, index);
  }
  if (
    !fields.has("number") ||
    !fields.has("picture") ||
    !(fields.has("framing") || fields.has("duration") || fields.has("movement"))
  )
    return;
  const shots: TableShot[] = [];
  const seen = new Map<string, Set<string>>();
  let end = start + 2;
  while (end < lines.length && lines[end].includes("|")) {
    // Do not surface a partial row during streaming. A malformed final row
    // returns the complete original reply to the regular Markdown renderer.
    if (live && end === lines.length - 1) {
      end++;
      break;
    }
    const row = cells(lines[end++]);
    if (row.length !== labels.length) return;
    const value = (key: Column) => row[fields.get(key) ?? -1] || undefined;
    const number = value("number")
      ?.replace(/^\*\*(.+)\*\*$/u, "$1")
      .replace(/^(?:分镜|镜头?)\s*(?=\d)/u, "");
    const picture = value("picture");
    // In a director's table additional dialogue can occupy a line of its
    // own. Only join a sound-only line to an existing shot.
    if (!number && shots.length) {
      const sound = labels.findIndex(
        (name) => name === "声音" || name === "对白",
      );
      if (row[sound] && row.every((v, i) => !v || i === sound)) {
        const details = shots[shots.length - 1].details;
        const line = details.find(([name]) => name === labels[sound]);
        if (line) line[1] += "\n" + row[sound];
        else details.push([labels[sound], row[sound]]);
        continue;
      }
    }
    if (
      shots.length >= 100 ||
      !number ||
      !/^(?:S|#)?\s*\d{1,4}(?:[.-]\d{1,3})?$/iu.test(number) ||
      !picture
    )
      return;
    const id = clipID(value("clip"));
    const scope = identifierKey(id ?? "");
    const key = identifierKey(number);
    const prior = seen.get(key) ?? new Set<string>();
    if (prior.size && (!scope || prior.has("") || prior.has(scope))) return;
    prior.add(scope);
    seen.set(key, prior);
    const duration = value("duration");
    const unit =
      labels[fields.get("duration") ?? -1]?.match(/[（(](秒|s)[）)]$/iu)?.[1];
    shots.push({
      number,
      picture,
      clip: id ?? value("clip"),
      duration:
        duration && unit && /^\d+(?:\.\d+)?$/u.test(duration)
          ? duration + unit
          : duration,
      framing: value("framing"),
      angle: value("angle"),
      movement: value("movement"),
      details: extras.filter((i) => row[i]).map((i) => [labels[i], row[i]]),
    });
  }
  if (!shots.length && !live) return;
  for (const shot of shots) {
    if ((seen.get(identifierKey(shot.number))?.size ?? 0) > 1)
      shot.localNumber = true;
  }
  return {
    before: lines.slice(0, start).join("\n").trimEnd(),
    after: lines.slice(end).join("\n").trimStart(),
    shots,
  };
}

// Validate each original GFM table separately. The parser excludes quoted
// examples and code and provides offsets even if several boards share a reply.
export function storyboardBlocks(
  text: string,
  live = false,
  nodes = markdownBlocks(text),
) {
  if (text.length > 65536) return [];
  return nodes.flatMap((node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (node.type !== "table" || start === undefined || end === undefined)
      return [];
    const board = readStoryboardTable(
      text.slice(start, end),
      live && end === text.length,
    );
    if (!board || board.before || board.after) return [];
    return [{ start, shots: board.shots }];
  });
}

function timing(
  raw?: string,
): { start?: number; duration: number } | undefined {
  const value = raw?.replace(/\s/gu, "");
  if (!value) return;
  const plain = /^(\d{1,4}(?:\.\d{1,3})?)(?:s|秒)$/iu.exec(value);
  if (plain) return { duration: Number(plain[1]) };
  const interval =
    /^(\d{1,4}(?:\.\d{1,3})?)(?:s|秒)?[–—~至-](\d{1,4}(?:\.\d{1,3})?)(?:s|秒)$/iu.exec(
      value,
    );
  if (interval)
    return {
      start: Number(interval[1]),
      duration: Number(interval[2]) - Number(interval[1]),
    };
  const range = /^(\d{1,3}):([0-5]\d)[–—~至-](\d{1,3}):([0-5]\d)$/u.exec(value);
  if (range) {
    const start = Number(range[1]) * 60 + Number(range[2]);
    return {
      start,
      duration: Number(range[3]) * 60 + Number(range[4]) - start,
    };
  }
}
function seconds(raw?: string) {
  return timing(raw)?.duration;
}

// Preserve explicit timestamps. An unknown duration breaks the cumulative
// clock until another absolute time appears.
export function shotTime(shots: TableShot[], index: number) {
  let elapsed: number | undefined = 0;
  for (let i = 0; i <= index; i++) {
    const shot = shots[i];
    if (!shot) return;
    const time = timing(shot.duration);
    if (!time || time.duration <= 0) {
      elapsed = undefined;
      continue;
    }
    if (i > 0 && shot.clip !== shots[i - 1].clip) elapsed = undefined;
    const start: number | undefined = time.start ?? elapsed;
    if (start === undefined) {
      if (i === index) return time.duration + " 秒";
      continue;
    }
    elapsed = Math.round((start + time.duration) * 1000) / 1000;
    if (i === index) return `${start}–${elapsed} 秒`;
  }
}

export function totalDuration(shots: readonly ShotSummary[]) {
  let total = 0;
  for (const shot of shots) {
    const duration = seconds(shot.duration);
    if (!duration || duration < 0) return;
    total += duration;
  }
  return total ? Math.round(total * 1000) / 1000 + " 秒" : undefined;
}
