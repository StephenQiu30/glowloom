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
// One bounded JSON record per line. Never render unfinished model tokens as props.
export function studioParts(text: string, live: boolean): StudioPart[] {
  const parts: StudioPart[] = [];
  let block: Exclude<StudioPart, string> | undefined;
  let prose = "";
  let length = 0;
  let count = 0;
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const tail = live && index === lines.length - 1;
    const token = line.trim();
    if (!block) {
      if (tail && token && marker.startsWith(token)) break;
      if (token !== marker) {
        prose += line + (index < lines.length - 1 ? "\n" : "");
        continue;
      }
      if (prose.trim()) parts.push(prose);
      prose = "";
      block = { fields: [], status: ++count > 4 ? "invalid" : "loading" };
      parts.push(block);
      length = 0;
      continue;
    }
    if (token === "```") {
      if (block.status !== "invalid")
        block.status = block.fields.length ? "ready" : "invalid";
      block = undefined;
      continue;
    }
    if (tail || !token || block.status === "invalid") continue;
    length += line.length;
    if (length > 12000 || block.fields.length >= 12) {
      block.status = "invalid";
      continue;
    }
    try {
      const item = field.parse(JSON.parse(token));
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
  if (block && !live) block.status = "invalid";
  if (prose.trim()) parts.push(prose);
  return parts;
}
export function readableReply(text: string) {
  if (!text.includes(marker)) return text;
  return studioParts(text, false)
    .map((part) =>
      typeof part === "string"
        ? part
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
