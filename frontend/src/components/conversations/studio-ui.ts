import { markdownBlocks } from "@/lib/markdown";
import { z } from "zod";

const label = z.string().trim().min(1).max(80);
const noteText = z.string().trim().min(1).max(500);
const options = z
  .array(z.string().trim().min(1).max(160))
  .min(2)
  .max(8)
  .refine((values) => new Set(values).size === values.length);
const when = z
  .strictObject({ label, equals: z.string().trim().min(1).max(160) })
  .optional();
const selectionCount = z.int().min(1).max(8).optional();
const field = z.discriminatedUnion("component", [
  z.strictObject({ component: z.literal("Heading"), label }),
  // A stored reply can put the explanation in text and a caption in label.
  // Keep the same non-interactive field for live rendering, replay and copy.
  z
    .strictObject({
      component: z.literal("Note"),
      when,
      label: noteText,
      text: noteText.optional(),
    })
    .transform(({ text, ...note }) => (text ? { ...note, label: text } : note)),
  z.strictObject({ component: z.literal("Choice"), label, options, when }),
  z.strictObject({
    component: z.literal("Multi"),
    label,
    options,
    when,
    min: selectionCount,
    max: selectionCount,
  }),
  z.strictObject({
    component: z.literal("Text"),
    when,
    label,
    optional: z.boolean().optional(),
    placeholder: z.string().trim().max(160).optional(),
  }),
  z.strictObject({
    component: z.literal("Range"),
    when,
    label,
    min: z.int().min(0),
    max: z.int().max(10000),
  }),
]);
export type StudioField = z.infer<typeof field>;
export type StudioPart =
  string | { fields: StudioField[]; status: "loading" | "ready" | "invalid" };

export function answerPrefix(field: StudioField) {
  return field.label.replace(/[？?：:]$/u, "") + "：";
}

// A draft can be edited or discarded. Only replay unambiguous, complete
// option lines that survived in the next submitted message.
export function submittedOptions(fields: StudioField[], text: string) {
  const answers: Record<string, string[]> = {};
  const lines = text.split(/\r?\n/);
  for (const field of fields) {
    if (!("options" in field)) continue;
    const prefix = answerPrefix(field);
    if (
      fields.some((other) => other !== field && answerPrefix(other) === prefix)
    )
      continue;
    const matches = lines.filter((line) => line.startsWith(prefix));
    if (matches.length !== 1) continue;
    const raw = matches[0]!.slice(prefix.length);
    const values = field.component === "Choice" ? [raw] : raw.split("、");
    if (
      field.component === "Multi" &&
      (field.options.some((option) => option.includes("、")) ||
        values.length < (field.min ?? 1) ||
        values.length > (field.max ?? field.options.length) ||
        new Set(values).size !== values.length)
    )
      continue;
    if (values.every((v) => field.options.includes(v)))
      answers[JSON.stringify(field)] = values;
  }
  return answers;
}

const marker = "```studio-ui";
// Payment decisions are rendered exclusively from structured server proposals,
// never from assistant prose or studio-ui fields, including saved transcripts.
const quoteNotice =
  "这条回复没有可核验的正式报价。请在生成面板核对模型、数量和费用。";
const quoteAction =
  /(?:报价|估价|扣费|付费|支付|提交生成|确认下单|消耗积分|确认生成|确认扣款|确认购买|\b(?:quote|pay|payment|charge|submit generation|confirm generation)\b)/iu;
export function unverifiedStudioQuote(text: string) {
  if (
    /"status"\s*:\s*"mock_(?:catalog|quote)_result"|<call>\s*operation_quote\s*<\/call>|"quote_id"\s*:\s*"q_demo_/iu.test(
      text,
    )
  )
    return true;
  const start = text.indexOf(marker);
  if (start < 0) return false;
  // A reminder that pricing comes later is fine before a creative brief.
  return (
    quoteAction.test(text.slice(start)) ||
    /已(?:经)?(?:取得|获取|拿到|收到|生成|核实|核对).{0,12}(?:报价|估价)/u.test(
      text.slice(0, start),
    )
  );
}

function streamingDraft(text: string) {
  const raw = text.trimStart().replace(/^```json\s*/iu, "");
  if (!raw.startsWith("{")) return false;
  const start = raw.slice(1).trimStart();
  return ['"reply"', '"cards"'].some(
    (key) => key.startsWith(start) || start.startsWith(key),
  );
}

// Buffer only a possible top-level opener. An example inside a longer
// fence must stay byte-for-byte literal, even while it is arriving.
export function visibleStudioText(text: string, live: boolean) {
  if (unverifiedStudioQuote(text)) return quoteNotice;
  if (live && streamingDraft(text)) return "正在整理画布草稿…";
  if (!live || !text.includes("`")) return text;
  const offset = text.lastIndexOf("\n") + 1;
  const tail = text.slice(offset);
  const token = tail.trim();
  if (!token || !marker.startsWith(token)) return text;
  const prefix = text.slice(0, offset + tail.indexOf(token));
  const candidate = markdownBlocks(prefix + marker).at(-1);
  return candidate?.type === "code" &&
    candidate.lang === "studio-ui" &&
    candidate.position?.start.offset === prefix.length
    ? text.slice(0, offset)
    : text;
}

// Validate only records inside the parser's original top-level fence.
function parseForm(source: string, live: boolean, count: number) {
  const block: Exclude<StudioPart, string> = {
    fields: [],
    status: count > 4 ? "invalid" : "loading",
  };
  const lines = source.split(/\r?\n/);
  const closed = lines.length > 1 && /^ {0,3}```[ \t]*$/.test(lines.at(-1)!);
  if (closed) lines.pop();
  else if (!live) block.status = "invalid";
  else lines.pop();
  let length = 0;
  for (const line of lines.slice(1)) {
    if (block.status === "invalid") break;
    length += line.length;
    const token = line.trim();
    if (!token) continue;
    if (length > 12000 || block.fields.length >= 12) {
      block.status = "invalid";
      break;
    }
    try {
      const item = field.parse(JSON.parse(token));
      if (
        quoteAction.test(item.label) ||
        ("options" in item &&
          item.options.some((option) => quoteAction.test(option)))
      ) {
        block.status = "invalid";
        break;
      }
      const condition = "when" in item ? item.when : undefined;
      const parent =
        condition && block.fields.find((f) => f.label === condition.label);

      if (
        (condition &&
          (!parent ||
            !("options" in parent) ||
            !parent.options.includes(condition.equals))) ||
        (item.component === "Range" && item.min >= item.max) ||
        (item.component === "Multi" &&
          ((item.min ?? 1) > (item.max ?? item.options.length) ||
            (item.max ?? 1) > item.options.length)) ||
        block.fields.some((f) => f.label === item.label)
      ) {
        block.status = "invalid";
      } else block.fields.push(item);
    } catch {
      block.status = "invalid";
    }
  }
  if (closed && block.status !== "invalid")
    block.status = block.fields.length ? "ready" : "invalid";
  return block;
}

export function studioForms(
  text: string,
  live: boolean,
  nodes = markdownBlocks(text),
) {
  let count = 0;
  return nodes.flatMap((node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (
      node.type !== "code" ||
      node.lang !== "studio-ui" ||
      start === undefined ||
      end === undefined
    )
      return [];
    const source = text.slice(start, end);
    if (source.split("\n", 1)[0].trim() !== marker) return [];
    return [
      {
        start,
        end,
        part: parseForm(source, live && end === text.length, ++count),
      },
    ];
  });
}

export function studioParts(text: string, live: boolean): StudioPart[] {
  const value = visibleStudioText(text, live);
  const parts: StudioPart[] = [];
  let offset = 0;
  if (value.includes(marker)) {
    for (const { start, end, part } of studioForms(value, live)) {
      const prose = value.slice(offset, start);
      if (prose.trim()) parts.push(prose);
      parts.push(part);
      offset =
        end + (value.startsWith("\r\n", end) ? 2 : value[end] === "\n" ? 1 : 0);
    }
  }
  const tail = value.slice(offset);
  if (tail.trim()) parts.push(tail);
  return parts;
}
export function readableReply(text: string) {
  if (unverifiedStudioQuote(text)) return quoteNotice;
  if (!text.includes(marker)) return text;
  const parts = studioParts(text, false);
  if (parts.every((part) => typeof part === "string")) return text;
  return parts
    .map((part) =>
      typeof part === "string"
        ? part
        : part.status !== "ready"
          ? "（交互内容不完整）"
          : part.fields
              .map((f) =>
                "options" in f
                  ? f.label + "：" + f.options.join("、")
                  : f.component === "Range"
                    ? f.label + "：" + f.min + "–" + f.max
                    : f.label,
              )
              .join("\n"),
    )
    .join("\n")
    .trim();
}
