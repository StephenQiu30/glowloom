"use client";

import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  getHorizontalNavigationViewport,
  revealHorizontalItem,
} from "@/lib/horizontal-navigation";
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
      if (current && getHorizontalNavigationViewport(current) === viewport)
        revealHorizontalItem(viewport, current);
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
        data-horizontal-navigation-viewport=""
        ref={setViewport}
        onFocusCapture={(event) => {
          if (
            getHorizontalNavigationViewport(event.target) ===
            event.currentTarget
          )
            revealHorizontalItem(event.currentTarget, event.target);
        }}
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
        <Button
          key={id}
          asChild
          variant={id === active ? "secondary" : "ghost"}
          className="workspace-tab h-auto min-h-(--secondary-tab-height) shrink-0"
        >
          <Link
            href={href}
            scroll={local ? false : undefined}
            aria-label={title}
            aria-current={id === active ? "page" : undefined}
          >
            {Icon ? <Icon aria-hidden="true" data-icon="inline-start" /> : null}
            {label}
          </Link>
        </Button>
      ))}
    </HeaderNavigation>
  );
}
