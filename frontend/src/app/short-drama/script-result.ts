export const scriptSections = ["故事设定", "分集大纲", "剧本正文"] as const;
export type ScriptSection = (typeof scriptSections)[number];

// Free-form replies remain ordinary messages. Only explicit headings create document links.
export function scriptResult(
  text: string,
): Partial<Record<ScriptSection, string>> {
  const parts: Partial<Record<ScriptSection, string[]>> = {};
  let section: ScriptSection | undefined;
  for (const line of text.split(/\r?\n/)) {
    const title = line
      .trim()
      .replace(/^#{1,6}\s*/, "")
      .replace(/\*\*/g, "")
      .replace(/[：:]$/, "");
    const heading = scriptSections.find((name) => name === title);
    if (heading) {
      section = heading;
      parts[heading] ??= [];
    } else if (section) {
      parts[section]!.push(line);
    }
  }
  return Object.fromEntries(
    Object.entries(parts)
      .map(([key, lines]) => [key, lines.join("\n").trim()])
      .filter(([, value]) => value),
  );
}
