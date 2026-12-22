"use client";

import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { Tabs as TabsPrimitive } from "radix-ui";
import {
  getHorizontalNavigationViewport,
  revealHorizontalItem,
} from "@/lib/horizontal-navigation";

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      orientation={orientation}
      className={cn(
        "group/tabs flex min-w-0 gap-2 data-horizontal:flex-col",
        className,
      )}
      {...props}
    />
  );
}

const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground aria-[orientation=horizontal]:h-9 aria-[orientation=vertical]:h-fit aria-[orientation=vertical]:flex-col data-[variant=line]:p-0 max-md:aria-[orientation=horizontal]:h-auto pointer-coarse:aria-[orientation=horizontal]:h-auto",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function TabsList({
  className,
  variant = "default",
  ref,
  onFocusCapture,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> &
  VariantProps<typeof tabsListVariants>) {
  const list = React.useRef<HTMLDivElement>(null);
  const attachList = React.useCallback(
    (node: HTMLDivElement | null) => {
      list.current = node;
      if (typeof ref === "function") return ref(node);
      if (ref) ref.current = node;
    },
    [ref],
  );

  React.useLayoutEffect(() => {
    const viewport = list.current;
    if (
      variant !== "line" ||
      !viewport ||
      getHorizontalNavigationViewport(viewport)
    )
      return;
    const revealSelection = () => {
      if (viewport.getAttribute("aria-orientation") !== "horizontal") return;
      const current = viewport.querySelector(
        '[role="tab"][aria-selected="true"]',
      );
      if (current) revealHorizontalItem(viewport, current);
    };
    revealSelection();
    const resize =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(revealSelection)
        : null;
    resize?.observe(viewport);
    const selection = new MutationObserver(revealSelection);
    selection.observe(viewport, {
      subtree: true,
      childList: true,
      attributeFilter: ["aria-selected", "aria-orientation"],
    });
    return () => {
      resize?.disconnect();
      selection.disconnect();
    };
  }, [variant]);

  return (
    <TabsPrimitive.List
      ref={attachList}
      data-slot="tabs-list"
      data-variant={variant}
      onFocusCapture={(event) => {
        onFocusCapture?.(event);
        if (
          variant === "line" &&
          !getHorizontalNavigationViewport(event.currentTarget) &&
          event.currentTarget.getAttribute("aria-orientation") ===
            "horizontal" &&
          !event.defaultPrevented
        )
          revealHorizontalItem(event.currentTarget, event.target);
      }}
      className={cn(
        tabsListVariants({ variant }),
        variant === "line" &&
          "[scrollbar-width:none] aria-[orientation=horizontal]:max-w-full aria-[orientation=horizontal]:justify-start aria-[orientation=horizontal]:overflow-x-auto",
        className,
      )}
      {...props}
    />
  );
}

function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 group-data-[variant=default]/tabs-list:data-active:shadow-sm group-data-[variant=line]/tabs-list:data-active:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "data-active:bg-background data-active:text-foreground dark:data-active:border-input dark:data-active:bg-input/30 dark:data-active:text-foreground",
        "group-data-[variant=line]/tabs-list:h-full group-data-[variant=line]/tabs-list:rounded-lg group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:px-3.5 group-data-[variant=line]/tabs-list:hover:bg-muted/60 group-data-[variant=line]/tabs-list:data-active:border-transparent group-data-[variant=line]/tabs-list:data-active:bg-secondary group-data-[variant=line]/tabs-list:data-active:text-secondary-foreground dark:group-data-[variant=line]/tabs-list:data-active:border-transparent dark:group-data-[variant=line]/tabs-list:data-active:bg-secondary group-data-[variant=line]/tabs-list:data-horizontal:flex-none",
        "max-md:min-h-(--ui-control-size-touch) max-md:min-w-(--ui-control-size-touch) pointer-coarse:min-h-(--ui-control-size-touch) pointer-coarse:min-w-(--ui-control-size-touch)",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("min-w-0 flex-1 text-sm outline-none", className)}
      {...props}
    />
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants };
