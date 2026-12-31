"use client";

// assistant-ui Markdown Text, with project link and media constraints.
import { useMessagePartText } from "@assistant-ui/react";
import {
  MarkdownTextPrimitive,
  memoizeMarkdownComponents,
  type CodeHeaderProps,
} from "@assistant-ui/react-markdown";
import { cn } from "cn";
import { Typeset } from "@/components/ui/typeset";
import { MessageCopy } from "./message-actions";
import type { Nodes, PhrasingContent, Root } from "mdast";
import {
  createContext,
  useContext,
  type ComponentProps,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Options } from "react-markdown";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { safeContentLink } from "@/lib/content-link";
import { lineBreak, markdownPlugins } from "@/lib/markdown";
import styles from "./markdown-text.module.css";

type Blocks = ReadonlyMap<number, ReactNode>;
const BlockContent = createContext<Blocks | undefined>(undefined);
const Incomplete = createContext(false);
export const ReplyCitations = createContext<
  ReadonlyMap<string, ReactNode> | undefined
>(undefined);

// Parse the tokens in prose, never inside an anchor, code sample or HTML.
// A marker is text until this specific turn has an authorized source for it.
function citationMarkers() {
  const pattern =
    /\[((?:E[1-9]\d*|W[0-9a-f]{8})(?:\s*[,，、]\s*(?:E[1-9]\d*|W[0-9a-f]{8}))*)\]/g;
  return (tree: Root) => {
    const pending: Nodes[] = [tree];
    while (pending.length) {
      const node = pending.pop()!;
      if (
        !("children" in node) ||
        node.type === "link" ||
        node.type === "linkReference"
      )
        continue;
      pending.push(...node.children);
      if (
        node.type !== "paragraph" &&
        node.type !== "tableCell" &&
        node.type !== "heading" &&
        node.type !== "emphasis" &&
        node.type !== "strong" &&
        node.type !== "delete"
      )
        continue;
      node.children = node.children.flatMap((part): PhrasingContent[] => {
        if (part.type !== "text" || !part.value.includes("[")) return [part];
        const result: PhrasingContent[] = [];
        let start = 0;
        for (const match of part.value.matchAll(pattern)) {
          if (start < match.index)
            result.push({
              type: "text",
              value: part.value.slice(start, match.index),
            });
          result.push({
            type: "emphasis",
            children: [{ type: "text", value: match[0] }],
            data: {
              hName: "span",
              hProperties: { "data-reply-citations": match[1] },
            },
          });
          start = match.index + match[0].length;
        }
        if (!start) return [part];
        if (start < part.value.length)
          result.push({ type: "text", value: part.value.slice(start) });
        return result;
      });
    }
  };
}
const replyPlugins = [...markdownPlugins, citationMarkers];

function CitationMarker(
  props: ComponentProps<"span"> & { "data-reply-citations"?: string },
) {
  const citations = useContext(ReplyCitations);
  const marker = props["data-reply-citations"];
  if (!marker) return <span {...props} />;
  const ids = marker.split(/\s*[,，、]\s*/);
  if (!citations || !ids.some((id) => citations.has(id))) return props.children;
  return ids.map((id, i) => (
    <span key={i}>{citations.get(id) ?? `[${id}]`}</span>
  ));
}

// Replace only host-validated top-level nodes, retaining a single Markdown
// document for reference links and footnotes across interactive sections.
function customBlocks(offsets: number[]) {
  const selected = new Set(offsets);
  return (tree: Root) => {
    for (const [index, node] of tree.children.entries()) {
      const offset = node.position?.start.offset;
      if (
        offset === undefined ||
        !selected.has(offset) ||
        (node.type !== "code" && node.type !== "table")
      )
        continue;
      tree.children[index] = {
        type: "paragraph",
        children: [],
        data: { hName: "div", hProperties: { "data-reply-offset": offset } },
      };
    }
  };
}

function ReplyBlock(
  props: ComponentProps<"div"> & { "data-reply-offset"?: number },
) {
  const blocks = useContext(BlockContent);
  const offset = props["data-reply-offset"];
  return offset === undefined ? (
    <div {...props} />
  ) : (
    <div data-not-typeset="">{blocks?.get(offset)}</div>
  );
}

function CodeHeader({ code, language }: CodeHeaderProps) {
  const { status } = useMessagePartText();
  const incomplete = useContext(Incomplete);
  return (
    <div className="mt-3 flex min-h-10 items-center justify-between gap-3 rounded-t-lg border-b bg-muted px-3 text-xs text-muted-foreground [&+pre]:mt-0 [&+pre]:rounded-t-none">
      <Typeset as="span" className="truncate font-mono">
        {language || "代码"}
      </Typeset>
      {!incomplete && status.type === "complete" && (
        <MessageCopy text={code} kind="代码" />
      )}
    </div>
  );
}

const components = memoizeMarkdownComponents({
  div: ReplyBlock,
  span: CitationMarker,
  a: ({ href, children, ...props }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
        {children}
      </a>
    ) : (
      <>{children}</>
    ),
  // Only project media components may fetch and display images.
  img: ({ alt }) => alt || null,
  input: ({ checked }) => (
    <Checkbox
      className="inline-flex align-middle disabled:opacity-100"
      checked={!!checked}
      disabled
      aria-label={checked ? "已完成" : "未完成"}
    />
  ),
  table: (props) => (
    <div
      className={cn(
        styles.viewport,
        "@container my-3 min-w-0 overflow-hidden rounded-lg border focus-within:ring-2 focus-within:ring-ring/50",
      )}
    >
      <Table
        tabIndex={0}
        className={cn(
          styles.table,
          "border-separate border-spacing-0 focus:outline-none",
        )}
        {...props}
      />
    </div>
  ),
  thead: TableHeader,
  tbody: TableBody,
  tr: (props) => (
    <TableRow
      className="bg-card hover:bg-muted [&:not(:last-child)>td]:border-b"
      {...props}
    />
  ),
  th: (props) => (
    <TableHead
      scope="col"
      className="border-b bg-muted px-3 py-2 font-semibold wrap-anywhere whitespace-normal"
      {...props}
    />
  ),
  td: (props) => (
    <TableCell
      className="max-w-96 min-w-24 px-3 py-2.5 align-top leading-relaxed wrap-anywhere whitespace-normal first:min-w-32 first:bg-inherit"
      {...props}
    />
  ),
  CodeHeader,
});

const br = () => ({
  type: "element" as const,
  tagName: "br",
  properties: {},
  children: [],
});

const options = {
  remarkPlugins: markdownPlugins,
  components,
  urlTransform: safeContentLink,
  // Allow the line breaks common in generated tables without interpreting HTML.
  remarkRehypeOptions: {
    handlers: {
      break: br,
      html: (_, node) =>
        lineBreak.test(node.value) ? br() : { type: "text", value: node.value },
    },
  },
} satisfies Options;

export function MarkdownText({
  blocks,
  incomplete = false,
}: { blocks?: Blocks; incomplete?: boolean } = {}) {
  return (
    <Incomplete.Provider value={incomplete}>
      <BlockContent.Provider value={blocks}>
        <MarkdownTextPrimitive
          {...options}
          remarkPlugins={
            blocks?.size
              ? [...replyPlugins, [customBlocks, Array.from(blocks.keys())]]
              : replyPlugins
          }
          defer={false}
          smooth={false}
          className="typeset typeset-chat min-w-0 wrap-anywhere [&>p]:whitespace-pre-line"
        />
      </BlockContent.Provider>
    </Incomplete.Provider>
  );
}

// Uploaded scripts have no active assistant message part.
export function MarkdownDocument({ text }: { text: string }) {
  return <ReactMarkdown {...options}>{text}</ReactMarkdown>;
}
