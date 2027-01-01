import { Typeset } from "@/components/ui/typeset";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  inlineSourceLabel,
  sourceLabel,
  type ProjectSource,
} from "./project-citation";

function source(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("url" in value) ||
    typeof value.url !== "string" ||
    !("citation" in value) ||
    typeof value.citation !== "string" ||
    !/^W[0-9a-f]{8}$/.test(value.citation)
  )
    return [];
  try {
    const url = new URL(value.url);
    if (url.protocol !== "https:" || url.username || url.password) return [];
    return [
      {
        id: value.citation,
        url: url.href,
        host: url.hostname,
        title:
          "title" in value && typeof value.title === "string"
            ? value.title.trim()
            : "",
      },
    ];
  } catch {
    return [];
  }
}
export function webSources(events?: API.CommittedEvent[]) {
  const byCitation = new Map<string, ReturnType<typeof source>[number]>();
  for (const event of events ?? []) {
    if (event.event_type !== "web.sources") continue;
    const raw: unknown = event.payload.sources;
    if (!Array.isArray(raw)) continue;
    for (const item of raw.slice(0, 5).flatMap(source)) {
      byCitation.set(item.id, item);
    }
  }
  return [...byCitation.values()];
}

export function replyCitations(
  web: ReturnType<typeof webSources>,
  project: ProjectSource[],
  onOpenSource?: (source: ProjectSource) => void,
) {
  if (!web.length && (!onOpenSource || !project.length)) return;
  const citations = new Map<string, ReactNode>();
  const pill =
    "mx-0.5 h-6 max-w-40 rounded-full px-2 align-baseline text-xs font-medium";
  for (const item of web) {
    const title = item.title || item.host;
    citations.set(
      item.id,
      <Button asChild size="xs" variant="secondary" className={pill}>
        <a
          href={item.url}
          rel="noopener noreferrer"
          target="_blank"
          title={title}
          aria-label={`查看网页来源 · ${title}`}
        >
          <Typeset as="span" className="truncate">
            {item.host}
          </Typeset>
        </a>
      </Button>,
    );
  }
  if (onOpenSource)
    for (const source of project) {
      if (!source.key) continue;
      citations.set(
        source.key,
        <Button
          type="button"
          size="xs"
          variant="secondary"
          className={pill}
          onClick={() => onOpenSource(source)}
          title={sourceLabel(source)}
          aria-label={`查看原文 ${source.key} · ${sourceLabel(source)}`}
        >
          {inlineSourceLabel(source)}
        </Button>,
      );
    }
  return citations;
}
