import { cjk } from "@streamdown/cjk";
import type { Nodes, Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

// GFM discards cells after the last header. A missing escape in a model's
// dialogue must not cut off the rest of the line, even in a partial reply.
function preserveTableText() {
  return (tree: Root) => {
    const pending: Nodes[] = [tree];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.type === "table") {
        const width = node.children[0]?.children.length;
        if (!width) continue;
        for (const row of node.children) {
          if (row.children.length <= width) continue;
          const last = row.children[width - 1];
          for (const extra of row.children.splice(width)) {
            last.children.push(
              { type: "text", value: " | " },
              ...extra.children,
            );
          }
        }
      } else if ("children" in node) pending.push(...node.children);
    }
  };
}

export const markdownPlugins = [
  ...cjk.remarkPluginsBefore,
  remarkGfm,
  ...cjk.remarkPluginsAfter,
  preserveTableText,
];
export const lineBreak = /^<br\s*\/?>$/i;

const parser = unified().use(remarkParse).use(markdownPlugins);

export function markdownBlocks(text: string) {
  return parser.parse(text).children;
}
const blocks = new Set([
  "root",
  "blockquote",
  "list",
  "listItem",
  "table",
  "tableRow",
]);

// A quote is a single line. Separate blocks and table cells, but keep inline
// emphasis and links next to the surrounding punctuation.
function plainText(node: Nodes): string {
  if (node.type === "break") return " ";
  if (node.type === "html" && lineBreak.test(node.value)) return " ";
  if ("value" in node) return node.value;
  if ("alt" in node) return node.alt ?? "";
  if (!("children" in node)) return "";
  return node.children.map(plainText).join(blocks.has(node.type) ? " " : "");
}

export function markdownQuote(text: string) {
  const tree = parser.parse(text);
  parser.runSync(tree);
  return (plainText(tree).trim() || text).replace(/\s+/g, " ").trim();
}
