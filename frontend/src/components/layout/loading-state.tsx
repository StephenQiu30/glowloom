import type { ReactNode } from "react";
import { cn } from "cn";
import { Spinner } from "@/components/ui/spinner";
import { Skeleton } from "@/components/ui/skeleton";
import { CreationComposerSkeleton } from "@/components/generation/composer-skeleton";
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
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

export type LoadingLayout =
  | "home"
  | "grid"
  | "table"
  | "list"
  | "form"
  | "detail"
  | "conversation"
  | "canvas";

export function loadingLayoutForScreen(screen: Screen): LoadingLayout {
  switch (screen) {
    case "home":
    case "login":
    case "register":
      return "home";
    case "assets":
    case "subjects":
    case "projects":
    case "explore":
    case "canvas-home":
    case "ai-tools":
    case "motion-studio":
    case "marketing-studio":
    case "billing":
      return "grid";
    case "conversations":
    case "short-drama":
      return "conversation";
    case "canvas":
      return "canvas";
    case "platform/settings":
    case "account":
    case "reset-password":
      return "form";
    case "users":
    case "models":
    case "providers":
    case "audit":
    case "health":
    case "analytics":
    case "platform/analytics":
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

function MediaGrid() {
  return (
    <div className="resource-card-grid">
      {placeholderRows.map((index) => (
        <div key={index} className="flex min-w-0 flex-col gap-2">
          <Skeleton className="aspect-video w-full rounded-xl" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ))}
    </div>
  );
}

export function ConversationMessageSkeleton({
  className,
}: {
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn("flex flex-col items-start gap-4", className)}
    >
      <Skeleton className="h-9 w-2/5 self-end rounded-2xl" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-4 w-3/5" />
    </div>
  );
}

function LoadingBody({ layout }: { layout: LoadingLayout }) {
  switch (layout) {
    case "home":
      return (
        <div className="home-page min-h-full px-(--layout-content-x) pt-7 pb-8 md:pt-(--home-hero-top) md:pb-(--layout-content-y)">
          <div className="creation-hero mx-auto flex w-full max-w-(--home-hero-width) flex-col items-center">
            <Skeleton className="mb-4 h-9 w-64 max-w-full rounded-xl md:mb-6 md:h-10 md:w-80" />
            <div
              aria-hidden="true"
              className="creation-toggle mb-4 flex h-12 w-(--home-toggle-width) max-w-full items-center gap-1 rounded-full border border-border/50 bg-secondary/75 p-1 md:mb-9 md:h-10"
            >
              <Skeleton className="h-full flex-1 rounded-full bg-card/90" />
              <Skeleton className="h-full flex-1 rounded-full bg-transparent" />
            </div>
            <CreationComposerSkeleton />
          </div>
          <div className="home-destinations mx-auto mt-11 flex w-full max-w-7xl flex-col gap-4 md:mt-[clamp(2.75rem,6cqi,5rem)]">
            <div className="flex items-center justify-between gap-4">
              <Skeleton className="h-6 w-24 rounded-md" />
              <Skeleton className="h-5 w-20 rounded-md" />
            </div>
            <div className="home-destination-grid grid grid-cols-1 gap-2 md:gap-3 lg:grid-cols-[minmax(0,min(29%,var(--home-feature-width)))_minmax(0,1fr)]">
              <div className="home-feature flex min-h-(--home-tool-row) flex-col justify-end rounded-2xl border border-border/50 bg-card/60 p-6">
                <Skeleton className="h-5 w-32 rounded-md" />
              </div>
              <div className="home-destination-links grid grid-cols-2 gap-2 md:gap-3">
                {placeholderRows.map((index) => (
                  <div
                    key={index}
                    className="flex min-h-(--home-tool-row) min-w-0 items-stretch gap-3 rounded-2xl bg-surface-1 p-1 max-md:flex-col"
                  >
                    <Skeleton className="w-2/5 shrink-0 rounded-xl max-md:aspect-2/1 max-md:w-full" />
                    <div className="flex min-w-0 flex-1 flex-col justify-center gap-2">
                      <Skeleton className="h-4 w-20 max-w-full rounded-md" />
                      <Skeleton className="h-3 w-28 max-w-full rounded-md" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="inspiration mx-auto mt-11 flex w-full max-w-7xl flex-col gap-4 md:mt-[clamp(2.75rem,6cqi,5rem)]">
            <div className="flex items-center justify-between gap-4">
              <Skeleton className="h-6 w-24 rounded-md" />
              <Skeleton className="h-4 w-20 rounded-md" />
            </div>
            <MediaGrid />
          </div>
        </div>
      );
    case "grid":
      return <MediaGrid />;
    case "table":
      return (
        <div className="flex flex-col divide-y">
          <div className="grid grid-cols-3 gap-4 bg-muted/40 px-4 py-4 md:grid-cols-4">
            {placeholderRows.map((index) => (
              <Skeleton key={index} className="h-3 w-2/3 last:max-md:hidden" />
            ))}
          </div>
          {placeholderRows.map((index) => (
            <div
              key={index}
              className="grid grid-cols-3 gap-4 px-4 py-4 md:grid-cols-4"
            >
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="hidden h-4 w-1/2 md:block" />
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
        <div className="mx-auto flex min-h-[min(60dvh,32rem)] w-full max-w-3xl flex-col justify-between gap-10">
          <ConversationMessageSkeleton />
          <Skeleton className="h-36 w-full rounded-3xl" />
        </div>
      );
    case "canvas":
      return (
        <div className="flex min-h-dvh w-full flex-col justify-between gap-4 p-3 md:p-4">
          <div className="flex items-center justify-between gap-3">
            <Skeleton className="h-10 w-32 md:w-52" />
            <Skeleton className="h-10 w-22 md:w-36" />
          </div>
          <Skeleton className="hidden h-56 w-11 rounded-xl md:block" />
          <div className="flex justify-between gap-3">
            <Skeleton className="h-10 w-28 md:w-44" />
            <Skeleton className="h-10 w-24 md:w-32" />
          </div>
        </div>
      );
    case "list":
      return (
        <div className="flex flex-col divide-y">
          {placeholderRows.slice(0, 3).map((index) => (
            <div
              key={index}
              className="flex min-w-0 items-center gap-3 px-2 py-3.5"
            >
              <Skeleton className="size-9 shrink-0" />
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
  return (
    <div
      data-loading-layout={layout}
      className={cn("w-full min-w-0", className)}
    >
      <span role="status" className="sr-only">
        {message}
      </span>
      <div aria-busy="true" aria-hidden="true" className="flex flex-col gap-6">
        {heading && <Skeleton className="h-8 w-40 max-w-full md:h-9" />}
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
