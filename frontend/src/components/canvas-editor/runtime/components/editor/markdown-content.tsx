"use client";

import { MarkdownManager } from "@tiptap/markdown";
import { Extension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { useMemo } from "react";
import { RichTextContent } from "./rich-text/rich-text-content.tsx";
import { documentText } from "./lib/rich-text-document.ts";

const literalHtml = Extension.create({
  name: "glowloom-literal-html",
  markdownTokenName: "html",
  parseMarkdown: (token, helpers) => {
    const text = String(token.raw ?? token.text ?? "");
    if (!text) return [];
    const content = helpers.createTextNode(text.trimEnd());
    return token.block
      ? helpers.createNode("paragraph", undefined, [content])
      : content;
  },
});

// StarterKit has no table node. Without a handler the parser silently drops
// the entire table, including the rows of a partial or unfamiliar storyboard.
const literalTable = Extension.create({
  name: "glowloom-literal-table",
  markdownTokenName: "table",
  parseMarkdown: (token, helpers) => {
    const source = token.raw?.trimEnd();
    return source
      ? helpers.createNode("codeBlock", undefined, [
          helpers.createTextNode(source),
        ])
      : [];
  },
});

export function MarkdownContent({
  value,
  className,
  plainText = false,
}: {
  value: string;
  className?: string;
  plainText?: boolean;
}) {
  const markdown = useMemo(
    () =>
      new MarkdownManager({
        extensions: [StarterKit, literalHtml, literalTable],
      }),
    [],
  );
  const content = useMemo(() => markdown.parse(value), [markdown, value]);
  const text = documentText(content);
  if (plainText) return (text.trim() || value).replace(/\s+/g, " ").trim();
  return (
    <RichTextContent
      value={text}
      document={{ schemaVersion: 1, content }}
      className={className}
    />
  );
}
