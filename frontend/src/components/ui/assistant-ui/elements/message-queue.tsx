"use client";

import { Typeset } from "@/components/ui/typeset";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Marker, MarkerContent } from "@/components/ui/marker";

// The running turn is already visible above the standalone queue.
export function MessageQueue<T extends { id: string; text: string }>({
  queued,
  label,
  onCancel,
  pendingId,
  disabled,
}: {
  queued: readonly T[];
  label: (message: T) => ReactNode;
  onCancel?: (message: T) => void;
  pendingId?: string;
  disabled?: boolean;
}) {
  if (!queued.length) return null;
  const summary = `等待处理 · ${queued.length}`;
  return (
    <Collapsible
      data-slot="message-queue"
      defaultOpen
      className="min-w-0 rounded-xl border bg-muted/40"
    >
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          aria-label={summary}
          variant="ghost"
          className="w-full justify-between pointer-coarse:min-h-11"
        >
          <span role="status">{summary}</span>
          <ChevronDown
            aria-hidden
            data-icon="inline-end"
            className="group-data-[state=open]/button:rotate-180"
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol
          aria-label="等待处理的补充"
          className="max-h-44 divide-y overflow-y-auto overscroll-contain"
        >
          {queued.map((message, index) => (
            <li
              key={message.id}
              className="flex min-w-0 items-baseline gap-2 px-3 py-2"
            >
              <Typeset
                as="span"
                variant="caption"
                aria-hidden
                className="tabular-nums"
              >
                {index + 1}
              </Typeset>
              <div className="min-w-0 flex-1">
                <Marker>
                  <MarkerContent>{label(message)}</MarkerContent>
                </Marker>
                <Typeset className="mt-0.5 leading-relaxed wrap-anywhere whitespace-pre-wrap">
                  {message.text}
                </Typeset>
              </div>
              {onCancel && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="shrink-0 pointer-coarse:min-h-11"
                  disabled={disabled}
                  onClick={() => onCancel(message)}
                >
                  {pendingId === message.id ? "正在撤回" : "撤回到草稿"}
                </Button>
              )}
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}
