"use client";

import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { cn } from "cn";
import { revealHorizontalItem } from "@/lib/horizontal-navigation";
import { PageToolbar } from "./page-toolbar";

/** Scroll only the page navigation. The account controls and page scroll stay put. */
export function HeaderNavigation({
  label,
  active,
  children,
  className,
  local = false,
}: {
  local?: boolean;
  className?: string;
  label: string;
  active: string;
  children: ReactNode;
}) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!viewport) return;
    const revealCurrent = () => {
      const current = viewport.querySelector(
        '[aria-current="page"], [aria-selected="true"]',
      );
      if (current) revealHorizontalItem(viewport, current);
    };
    revealCurrent();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(revealCurrent);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [active, viewport]);
  return (
    <PageToolbar portal={!local}>
      <nav
        aria-label={label}
        className={cn("header-navigation", className)}
        ref={setViewport}
        onFocusCapture={(event) =>
          revealHorizontalItem(event.currentTarget, event.target)
        }
      >
        {children}
      </nav>
    </PageToolbar>
  );
}

export function HeaderLinks({
  label,
  active,
  links,
  className,
  local = false,
}: {
  local?: boolean;
  className?: string;
  label: string;
  active: string;
  links: readonly {
    id: string;
    href: string;
    label: string;
    title?: string;
    icon?: LucideIcon;
  }[];
}) {
  return (
    <HeaderNavigation
      local={local}
      label={label}
      active={active}
      className={className}
    >
      {links.map(({ id, href, label, title, icon: Icon }) => (
        <Link
          key={id}
          href={href}
          scroll={local ? false : undefined}
          className="workspace-tab inline-flex items-center justify-center gap-2 border border-transparent whitespace-nowrap focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
          aria-label={title}
          aria-current={id === active ? "page" : undefined}
        >
          {Icon ? <Icon aria-hidden="true" className="size-4" /> : null}
          {label}
        </Link>
      ))}
    </HeaderNavigation>
  );
}
