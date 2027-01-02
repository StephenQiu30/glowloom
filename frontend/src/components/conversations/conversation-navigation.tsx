"use client";

import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  useMessageScroller,
  useMessageScrollerScrollable,
  useMessageScrollerVisibility,
} from "@/components/ui/message-scroller";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Typeset } from "@/components/ui/typeset";
import { cn } from "cn";

type Turn = { id: string; label: string; preview: string };

export function ConversationNavigation({
  turns,
  showEarlier,
}: {
  turns: Turn[];
  showEarlier: boolean;
}) {
  const list = useRef<HTMLElement>(null);
  const { scrollToMessage, scrollToStart } = useMessageScroller();
  const { visibleMessageIds } = useMessageScrollerVisibility();
  const { end } = useMessageScrollerScrollable();
  // Both the question and the answer belong to the same turn.
  const visible = new Set(visibleMessageIds);
  const active =
    (end &&
      turns.find((t) => visible.has(t.id) || visible.has(t.id + "/reply"))) ||
    turns.at(-1);
  useEffect(() => {
    const nav = list.current;
    const button = nav?.querySelector<HTMLButtonElement>(
      '[aria-current="step"]',
    );
    if (!nav || !button || nav.contains(document.activeElement)) return;
    if (button.offsetTop < nav.scrollTop) nav.scrollTop = button.offsetTop;
    else if (
      button.offsetTop + button.offsetHeight >
      nav.scrollTop + nav.clientHeight
    )
      nav.scrollTop = button.offsetTop + button.offsetHeight - nav.clientHeight;
  }, [active?.id, turns.length]);

  return (
    <TooltipProvider delayDuration={160}>
      <nav
        ref={list}
        aria-label="对话导航"
        className="relative my-2 flex w-6 shrink-0 [scrollbar-width:none] flex-col items-center justify-center-safe overflow-y-auto overscroll-contain pointer-coarse:w-11"
      >
        {turns.map((turn, i) => (
          <Tooltip key={turn.id}>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="group/turn size-6 shrink-0 rounded-sm focus-visible:ring-inset pointer-coarse:size-11"
                tabIndex={turn === active ? 0 : -1}
                aria-label={`跳到${turn.label}对话`}
                aria-description={turn.preview}
                aria-current={turn === active ? "step" : undefined}
                onKeyDown={(e) => {
                  const target = {
                    ArrowUp: i - 1,
                    ArrowDown: i + 1,
                    Home: 0,
                    End: turns.length - 1,
                  }[e.key];
                  if (typeof target !== "number") return;
                  e.preventDefault();
                  const items =
                    list.current?.querySelectorAll<HTMLButtonElement>("button");
                  items?.[
                    Math.max(0, Math.min(target, turns.length - 1))
                  ]?.focus();
                }}
                onClick={() => {
                  // Reveal the page boundary with the first question. Loading
                  // more history still requires an explicit request.
                  if (i === 0 && showEarlier) {
                    scrollToStart({ behavior: "instant" });
                    return;
                  }
                  scrollToMessage(turn.id, {
                    align: "start",
                    behavior: "instant",
                    scrollMargin: 8,
                  });
                }}
              >
                <span
                  aria-hidden
                  className={cn(
                    "rounded-full group-hover/turn:bg-foreground group-focus-visible/turn:bg-foreground",
                    turn === active
                      ? "h-0.5 w-3.5 bg-foreground"
                      : "h-px w-2 bg-muted-foreground/75",
                  )}
                />
              </Button>
            </TooltipTrigger>
            <TooltipContent
              side="right"
              sideOffset={4}
              className="max-w-[min(18rem,75vw)] items-start"
            >
              <Typeset
                as="span"
                className="line-clamp-3 leading-5 wrap-anywhere"
              >
                {turn.label} · {turn.preview}
              </Typeset>
            </TooltipContent>
          </Tooltip>
        ))}
      </nav>
    </TooltipProvider>
  );
}
