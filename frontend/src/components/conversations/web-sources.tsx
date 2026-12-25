import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { ChevronDown } from "lucide-react";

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
export function WebSources({ events }: { events?: API.CommittedEvent[] }) {
  const byCitation = new Map<string, ReturnType<typeof source>[number]>();
  for (const event of events ?? []) {
    if (event.event_type !== "web.sources") continue;
    const raw: unknown = event.payload.sources;
    if (!Array.isArray(raw)) continue;
    for (const item of raw.slice(0, 5).flatMap(source)) {
      byCitation.set(item.id, item);
    }
  }
  const sources = [...byCitation.values()];
  if (!sources.length) return null;
  return (
    <Collapsible className="min-w-0 text-xs text-muted-foreground">
      <CollapsibleTrigger className="flex items-center gap-1 [&[data-state=open]>svg]:rotate-180">
        <ChevronDown aria-hidden className="size-3" />
        网页来源 · {sources.length}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="mt-2 space-y-2">
          {sources.map((item) => (
            <li key={item.id}>
              <a
                href={item.url}
                rel="noopener noreferrer"
                target="_blank"
                className="block truncate hover:underline focus-visible:underline"
              >
                [{item.id}] {item.title || item.host}
              </a>
              <span>{item.host}</span>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
