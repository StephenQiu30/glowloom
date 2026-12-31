import type { ReactNode } from "react";
import { cn } from "cn";
import { Typeset } from "@/components/ui/typeset";
import { Spinner } from "@/components/ui/spinner";
import { Skeleton } from "@/components/ui/skeleton";
import { CreationComposerSkeleton } from "@/components/generation/composer-skeleton";
import { CanvasRefreshShell } from "@/components/canvas-editor/editor/canvas-refresh-shell";
import gallery from "@/components/inspiration/explore-gallery.module.css";
import type { Screen } from "./routes";

/** Announce the real pending operation once; the spinner is decorative. */
export function LoadingState({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={cn(
        "flex min-w-0 items-center gap-2 text-sm text-muted-foreground",
        className,
      )}
    >
      <Spinner role="presentation" aria-hidden="true" />
      <Typeset as="span" className="min-w-0 break-words">
        {children}
      </Typeset>
    </div>
  );
}

export type LoadingLayout =
  | "home"
  | "studio"
  | "explore"
  | "grid"
  | "table"
  | "list"
  | "form"
  | "detail"
  | "conversation"
  | "canvas";

export function loadingLayoutForScreen(
  screen: Screen,
  pathname?: string,
): LoadingLayout {
  switch (screen) {
    case "home":
    case "login":
    case "register":
      return "home";
    case "explore":
      return "explore";
    case "assets":
    case "canvas-home":
    case "ai-tools":
    case "billing":
      return "grid";
    case "motion-studio":
    case "marketing-studio":
      return "studio";
    case "short-drama":
      return pathname?.startsWith("/short-drama/") ? "conversation" : "studio";
    case "conversations":
      return "conversation";
    case "canvas":
      return "canvas";
    case "account":
    case "reset-password":
      return "form";
    case "users":
    case "ai-gateway":
    case "models":
    case "providers":
    case "analytics":
    case "platform/analytics":
    case "platform/billing":
    case "platform/logs":
    case "platform/teams":
    case "platform/notifications":
    case "teams":
      return "table";
    default:
      return "list";
  }
}

const placeholderRows = [0, 1, 2, 3] as const;

export function ExploreNavigationSkeleton() {
  return (
    <div
      className="me-auto flex h-9 min-w-0 items-center gap-6 overflow-hidden"
      aria-hidden="true"
    >
      {Array.from({ length: 10 }, (_, index) => (
        <Skeleton key={index} className="h-4 w-14 shrink-0" />
      ))}
    </div>
  );
}

function MediaGrid() {
  return (
    <div className="resource-card-grid">
      {placeholderRows.map((index) => (
        <div key={index} className="flex min-w-0 flex-col gap-2">
          <Skeleton className="aspect-video w-full rounded-2xl" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-3 w-2/5" />
        </div>
      ))}
    </div>
  );
}

export function ConversationHistorySkeleton() {
  return (
    <div
      aria-hidden="true"
      className="flex min-h-0 w-full flex-col gap-6 overflow-hidden pt-4"
    >
      <Skeleton className="ml-auto h-10 w-2/5 max-w-xs rounded-2xl" />
      <div className="flex flex-col gap-2.5">
        <Skeleton className="h-4 w-3/4 max-w-lg" />
        <Skeleton className="h-4 w-2/3 max-w-md" />
        <Skeleton className="h-4 w-1/2 max-w-sm" />
      </div>
    </div>
  );
}

function LoadingBody({ layout }: { layout: Exclude<LoadingLayout, "canvas"> }) {
  switch (layout) {
    case "home":
      return (
        <div className="home-page min-h-full">
          <div className="creation-hero flex flex-col items-center">
            <Skeleton className="mb-4 h-[calc(var(--home-title-size)*var(--ui-leading-display))] w-64 max-w-full rounded-xl md:mb-6 md:w-80" />
            <div
              aria-hidden="true"
              className="creation-toggle flex items-center rounded-full bg-secondary/70 p-0.5"
            >
              <Skeleton className="h-full w-1/2 rounded-full bg-card/90" />
            </div>
            <div className="creation-stage">
              <CreationComposerSkeleton />
            </div>
          </div>
          <div className="home-destinations">
            <div className="workspace-section-heading">
              <Skeleton className="h-6 w-24 rounded-md" />
              <Skeleton className="h-8 w-20 rounded-md max-md:h-11" />
            </div>
            <div className="home-destination-grid">
              <Skeleton className="home-feature rounded-2xl" />
              <div className="home-destination-links">
                {placeholderRows.map((index) => (
                  <div
                    key={index}
                    className="home-destination-link bg-surface-1"
                  >
                    <Skeleton className="home-destination-cover" />
                    <div className="home-destination-copy">
                      <Skeleton className="h-4 w-20 max-w-full rounded-md" />
                      <Skeleton className="h-3 w-28 max-w-full rounded-md" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="inspiration">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-(--product-floating-inset) pb-3">
              <div className="flex min-w-0 flex-[1_1_32rem] gap-3">
                {placeholderRows.map((index) => (
                  <Skeleton key={index} className="h-8 w-16 rounded-md" />
                ))}
              </div>
              <Skeleton className="ml-auto h-(--ui-control-size-default) w-full rounded-xl max-md:h-11 @min-[52rem]/home-page:w-60" />
            </div>
            <div className="inspiration-grid">
              {placeholderRows.map((index) => (
                <div key={index} className="work-card">
                  <Skeleton className="work-cover" />
                  <div className="work-caption">
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-3 w-2/5" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    case "explore":
      return (
        <div className="flex flex-col gap-3">
          <div className={gallery.grid}>
            {Array.from({ length: 8 }, (_, index) => (
              <div key={index} className={gallery.entry}>
                <Skeleton className="aspect-video w-full rounded-xl" />
                <div className={gallery.details}>
                  <Skeleton className="h-4 w-2/3" />
                  <div className="flex items-center gap-1.5">
                    <Skeleton className="size-4 shrink-0 rounded-full" />
                    <Skeleton className="h-3 w-1/3" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      );
    case "studio":
      return (
        <div className="flex min-w-0 flex-col gap-6 pt-4 md:gap-8 md:pt-10">
          <Skeleton className="mx-auto h-9 w-72 max-w-full" />
          <div className="flex flex-col gap-2">
            <Skeleton className="h-9 w-60 max-w-full" />
            <Skeleton className="h-64 w-full rounded-3xl" />
          </div>
          <MediaGrid />
        </div>
      );
    case "grid":
      return <MediaGrid />;
    case "table":
      return (
        <div className="flex flex-col divide-y divide-border/60">
          <div className="grid grid-cols-3 gap-4 py-3 md:grid-cols-4">
            {placeholderRows.map((index) => (
              <Skeleton key={index} className="h-3 w-1/2 last:max-md:hidden" />
            ))}
          </div>
          {[
            ["w-4/5", "w-2/3", "w-1/2", "w-3/5"],
            ["w-3/5", "w-3/4", "w-2/5", "w-1/2"],
            ["w-2/3", "w-1/2", "w-3/5", "w-2/3"],
            ["w-3/4", "w-3/5", "w-1/2", "w-2/5"],
            ["w-1/2", "w-2/3", "w-3/4", "w-3/5"],
          ].map((widths, index) => (
            <div
              key={index}
              className="grid grid-cols-3 gap-4 py-3.5 md:grid-cols-4"
            >
              <Skeleton className={`h-4 ${widths[0]}`} />
              <Skeleton className={`h-4 ${widths[1]}`} />
              <Skeleton className={`h-4 ${widths[2]}`} />
              <Skeleton className={`hidden h-4 md:block ${widths[3]}`} />
            </div>
          ))}
        </div>
      );
    case "form":
      return (
        <div className="flex w-full max-w-xl flex-col gap-6">
          {placeholderRows.slice(0, 3).map((index) => (
            <div key={index} className="flex flex-col gap-2">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-10 w-full max-md:h-11" />
            </div>
          ))}
        </div>
      );
    case "detail":
      return (
        <div className="flex min-h-28 flex-col gap-3 py-2">
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      );
    case "conversation":
      return (
        <div className="mx-auto flex min-h-0 w-full max-w-(--conversation-column) flex-1 flex-col justify-between gap-4">
          <ConversationHistorySkeleton />
          <CreationComposerSkeleton />
        </div>
      );
    case "list":
      return (
        <div className="flex flex-col divide-y divide-border/60">
          {placeholderRows.slice(0, 3).map((index) => (
            <div
              key={index}
              className="flex min-w-0 items-center gap-3 px-2 py-3.5"
            >
              <Skeleton className="size-9 shrink-0 rounded-lg" />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-3/5" />
                <Skeleton className="h-3 w-4/5" />
              </div>
            </div>
          ))}
        </div>
      );
  }
}

/** The visual placeholder is decorative. Announce the pending read once. */
export function PageLoading({
  message = "正在加载…",
  layout = "list",
  heading = false,
  className,
}: {
  message?: string;
  layout?: LoadingLayout;
  heading?: boolean;
  className?: string;
}) {
  if (layout === "canvas")
    return (
      <CanvasRefreshShell
        message={message}
        className={cn("h-dvh", className)}
      />
    );
  return (
    <div
      data-loading-layout={layout}
      className={cn(
        "w-full min-w-0",
        layout === "conversation" && "h-full",
        className,
      )}
    >
      <Typeset as="span" role="status" className="sr-only">
        {message}
      </Typeset>
      <div
        aria-busy="true"
        aria-hidden="true"
        className={cn(
          "flex flex-col gap-6",
          layout === "conversation" && "h-full",
        )}
      >
        {heading && layout !== "studio" && (
          <Skeleton className="h-8 w-40 max-w-full md:h-9" />
        )}
        <LoadingBody layout={layout} />
      </div>
    </div>
  );
}

export function CanvasLoading({
  message = "正在打开画布…",
}: {
  message?: string;
}) {
  return <PageLoading layout="canvas" message={message} />;
}
