import { ChevronDown } from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { LiveItem } from "./conversation-live";

// Only authenticated run.input.queued events enter the list. Keep its rows
// separate from confirmed messages, so collapsing it cannot hide an answer.
export function RunInputQueue({
  items,
}: {
  items: Extract<LiveItem, { kind: "user" }>[];
}) {
  return (
    <Collapsible defaultOpen className="min-w-0 rounded-xl border bg-muted/40">
      <CollapsibleTrigger
        aria-label={`等待处理 · ${items.length}`}
        className="flex min-h-10 w-full items-center justify-between gap-2 rounded-xl px-3 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-11 [&[data-state=open]>svg]:rotate-180"
      >
        <span role="status">等待处理 · {items.length}</span>
        <ChevronDown aria-hidden className="size-4" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol
          aria-label="等待处理的补充"
          className="max-h-44 divide-y overflow-y-auto overscroll-contain border-t"
        >
          {items.map((item, index) => (
            <li
              key={item.id}
              className="flex min-w-0 items-baseline gap-2 px-3 py-2"
            >
              <span
                aria-hidden
                className="text-xs text-muted-foreground tabular-nums"
              >
                {index + 1}
              </span>
              <div className="min-w-0">
                <span className="block text-xs text-muted-foreground">
                  {item.mode === "steer" ? "调整本轮" : "追问"} · 已排队
                </span>
                <p className="mt-0.5 leading-relaxed wrap-anywhere whitespace-pre-wrap">
                  {item.text}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}
