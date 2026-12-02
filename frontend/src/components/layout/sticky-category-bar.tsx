"use client";

import { useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "cn";
import { PageToolbarContext } from "./page-toolbar";
import styles from "./sticky-category-bar.module.css";

export function scrollToCategoryStart(group: HTMLElement | null) {
  const main = group?.closest("main");
  if (!main || !group) return;
  const delta =
    group.getBoundingClientRect().top - main.getBoundingClientRect().top;
  if (delta < 0) main.scrollTop += delta;
}

export function StickyCategoryBar({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const toolbar = useContext(PageToolbarContext);

  useLayoutEffect(() => {
    const row = bar.current;
    const main = row?.closest("main");
    const group = row?.parentElement;
    if (
      !group ||
      !row ||
      !main ||
      typeof IntersectionObserver === "undefined" ||
      typeof ResizeObserver === "undefined"
    )
      return;
    const header = toolbar?.parentElement;
    let intersection: IntersectionObserver;
    let previousMargin: string | undefined;

    const measure = () => {
      group.style.setProperty(
        "--category-scrollport-height",
        main.clientHeight + "px",
      );
      const floating = header?.matches(".product-global-actions")
        ? header.getBoundingClientRect()
        : null;
      const top = main.getBoundingClientRect().top;
      const inset = floating ? Math.max(0, floating.bottom - top) : 0;
      const end = floating
        ? Math.max(0, row.getBoundingClientRect().right - floating.left)
        : 0;
      row.style.setProperty("--category-action-space", end + "px");
      if (floating)
        row.style.setProperty(
          "--category-action-height",
          floating.height + "px",
        );
      else row.style.removeProperty("--category-action-height");

      // Observe the tab group at the lower edge of the account controls.
      // A jump directly into the list must dock just like gradual scrolling.
      const margin = `-${inset}px 0px -${Math.max(0, main.clientHeight - inset - 1)}px 0px`;
      if (margin === previousMargin) return;
      previousMargin = margin;
      intersection?.disconnect();
      intersection = new IntersectionObserver(
        ([entry]) => {
          row.toggleAttribute("data-at-header", entry.isIntersecting);
        },
        { root: main, rootMargin: margin },
      );
      intersection.observe(group);
    };
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(main);
    sizes.observe(row);
    if (header) sizes.observe(header);
    return () => {
      sizes.disconnect();
      intersection.disconnect();
    };
  }, [toolbar]);

  return (
    <div ref={bar} className={cn(styles.bar, className)}>
      {children}
    </div>
  );
}
