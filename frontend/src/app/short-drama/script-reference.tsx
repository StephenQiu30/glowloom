"use client";

import { AtSign, TextQuote } from "lucide-react";
import { useEffect, useEffectEvent, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";

export type ReferenceText = (text: string) => boolean;

export function ReferenceEpisode({
  number,
  append,
}: {
  number: number;
  append: ReferenceText;
}) {
  const label = "第 " + number + " 集";
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="shrink-0 text-muted-foreground"
      aria-label={"引用" + label}
      onClick={() => append(label)}
    >
      <AtSign data-icon="inline-start" />
      引用本集
    </Button>
  );
}

function selectedPassage(root: HTMLElement) {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const body = (
    node instanceof Element ? node : node.parentElement
  )?.closest<HTMLElement>("[data-reader-body]");
  if (!body?.dataset.readerBody || !root.contains(body)) return;
  const text = selection.toString().trim();
  if (!text) return;
  return { id: body.dataset.readerBody, range, text, selection };
}

// Keep one selection listener for the manuscript, independent of episode count.
// An action must still point at the same visible text when it is activated.
export function ReferencePassage({
  root,
  episodes,
  append,
}: {
  root: RefObject<HTMLElement | null>;
  episodes: API.Episode[];
  append: ReferenceText;
}) {
  const [quote, setQuote] = useState<{
    id: string;
    text: string;
    top: number;
    left: number;
  }>();
  const quoteVisible = useEffectEvent(() => Boolean(quote));
  useEffect(() => {
    const container = root.current;
    if (!container) return;
    const dismiss = () => setQuote(undefined);
    function resize() {
      if (quoteVisible()) change();
    }
    function change() {
      const passage = selectedPassage(container!);
      if (!passage) return dismiss();
      const { id, range, text } = passage;
      const rect = range.getBoundingClientRect?.();
      const bottom = rect?.bottom ?? 0;
      const top = rect?.top ?? 0;
      if (rect && (bottom <= 0 || top >= window.innerHeight)) return dismiss();
      setQuote({
        id,
        text,
        left: Math.max(
          64,
          Math.min(
            window.innerWidth - 64,
            (rect?.left ?? 0) + (rect?.width ?? 0) / 2,
          ),
        ),
        top: Math.max(
          8,
          Math.min(window.innerHeight - 48, top > 52 ? top - 44 : bottom + 8),
        ),
      });
    }
    function scroll({ target }: Event) {
      // A transcript can follow incoming events while the script stays still.
      if (
        target === document ||
        (target instanceof Node &&
          (target.contains(container) || container!.contains(target)))
      )
        dismiss();
    }
    function key(event: KeyboardEvent) {
      if (event.key === "Escape") dismiss();
    }
    document.addEventListener("selectionchange", change);
    document.addEventListener("keydown", key);
    document.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("selectionchange", change);
      document.removeEventListener("keydown", key);
      document.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", resize);
    };
  }, [root]);
  if (!quote) return null;
  const episode = episodes.find((e) => e.id === quote.id);
  if (!episode?.seq_no) return null;
  return createPortal(
    <Button
      type="button"
      size="sm"
      className="fixed z-50 -translate-x-1/2 shadow-md"
      style={{ left: quote.left, top: quote.top }}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        const current = root.current && selectedPassage(root.current);
        setQuote(undefined);
        if (current?.id !== quote.id || current.text !== quote.text) return;
        if (append("第 " + episode.seq_no + " 集原文「" + current.text + "」"))
          current.selection.removeAllRanges();
      }}
    >
      <TextQuote data-icon="inline-start" />
      引用原文
    </Button>,
    document.body,
  );
}
