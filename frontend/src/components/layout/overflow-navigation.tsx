"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { revealHorizontalItem } from "@/lib/horizontal-navigation";
import styles from "./overflow-navigation.module.css";

export function OverflowNavigation({
  label,
  children,
  overlay = false,
}: {
  label: string;
  children: ReactNode;
  overlay?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({
    overflow: false,
    start: true,
    end: true,
  });

  useEffect(() => {
    const outer = container.current;
    const view = viewport.current;
    const inner = content.current;
    if (!outer || !view || !inner) return;
    const measure = () => {
      // Compare with the full row so arrows cannot sustain false overflow.
      const next = {
        overflow: inner.scrollWidth > outer.clientWidth,
        start: view.scrollLeft <= 1,
        end: view.scrollLeft + view.clientWidth >= view.scrollWidth - 1,
      };
      setEdges((previous) =>
        previous.overflow === next.overflow &&
        previous.start === next.start &&
        previous.end === next.end
          ? previous
          : next,
      );
    };
    const revealSelection = () => {
      const selected = inner.querySelector(
        '[role="tab"][aria-selected="true"], [role="radio"][aria-checked="true"]',
      );
      if (selected) revealHorizontalItem(view, selected);
    };
    const onResize = () => {
      revealSelection();
      measure();
    };
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(onResize);
    observer?.observe(outer);
    observer?.observe(view);
    observer?.observe(inner);
    const selection = new MutationObserver(revealSelection);
    selection.observe(inner, {
      subtree: true,
      attributeFilter: ["aria-selected", "aria-checked"],
    });
    view.addEventListener("scroll", measure, { passive: true });
    onResize();
    return () => {
      observer?.disconnect();
      selection.disconnect();
      view.removeEventListener("scroll", measure);
    };
  }, []);

  const scroll = (direction: number) => {
    const view = viewport.current;
    if (!view) return;
    view.scrollBy({
      left: direction * view.clientWidth,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  };

  return (
    <div
      className={styles.navigation}
      ref={container}
      data-overlay={overlay || undefined}
    >
      {edges.overflow && (
        <Button
          variant="ghost"
          size="icon"
          className={styles.arrow}
          aria-label={"向左滚动" + label}
          disabled={edges.start}
          onClick={() => scroll(-1)}
        >
          <ChevronLeft />
        </Button>
      )}
      <div
        className={styles.viewport}
        data-horizontal-navigation-viewport=""
        ref={viewport}
        onFocusCapture={(event) =>
          revealHorizontalItem(event.currentTarget, event.target)
        }
      >
        <div className={styles.navigationContent} ref={content}>
          {children}
        </div>
      </div>
      {edges.overflow && (
        <Button
          variant="ghost"
          size="icon"
          className={styles.arrow}
          aria-label={"向右滚动" + label}
          disabled={edges.end}
          onClick={() => scroll(1)}
        >
          <ChevronRight />
        </Button>
      )}
    </div>
  );
}
