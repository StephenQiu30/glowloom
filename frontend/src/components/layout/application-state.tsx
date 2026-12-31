import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import type { ReactNode } from "react";
import { Brand, BrandMark } from "@/components/brand/brand";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ContentState } from "./content-state";
import {
  ExploreNavigationSkeleton,
  PageLoading,
  type LoadingLayout,
} from "./loading-state";
import { PageLayout } from "./page-layout";
import type { Screen } from "./routes";

/** Shared full-page boundary for session, route and editor startup states. */
export function ApplicationState({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <main className="application-state">
      <div className="application-state-content">
        <Brand wordmark />
        <ContentState
          className="min-h-0"
          state="error"
          heading="h1"
          title={title}
          actions={children}
        />
      </div>
    </main>
  );
}

export function PageFailure({
  retry,
  standalone = false,
  title = "页面加载失败",
}: {
  retry: () => void;
  standalone?: boolean;
  title?: string;
}) {
  const actions = (
    <>
      <Button asChild variant="outline" size="sm" data-size="feedback">
        <Link href="/">返回工作台</Link>
      </Button>
      <Button size="sm" data-size="feedback" onClick={retry}>
        重试
      </Button>
    </>
  );
  return standalone ? (
    <ApplicationState title={title}>{actions}</ApplicationState>
  ) : (
    <ContentState state="error" title={title} actions={actions} />
  );
}

export function ApplicationLoading({
  message = "正在加载页面…",
  layout = "form",
  screen,
  sidebarOpen,
}: {
  message?: string;
  layout?: LoadingLayout;
  screen?: Screen;
  sidebarOpen?: boolean;
}) {
  if (sidebarOpen === undefined || !screen)
    return (
      <main className={layout === "canvas" ? undefined : "application-state"}>
        <PageLoading
          message={message}
          layout={layout}
          heading={layout !== "canvas" && layout !== "explore"}
          className={layout === "canvas" ? undefined : "max-w-xl"}
        />
      </main>
    );

  return (
    <main
      className="product-shell application-loading"
      data-sidebar-open={sidebarOpen}
      data-loading-view={screen}
    >
      <div className="application-loading-sidebar" aria-hidden="true">
        <div className="application-loading-brand">
          <BrandMark />
          {sidebarOpen && <Typeset as="span">织光 Glowloom</Typeset>}
        </div>
        <div className="flex flex-col gap-1">
          {[0, 1, 2, 3, 4, 5, 6].map((index) => (
            <div key={index} className="application-loading-nav-item">
              <Skeleton className="size-5 shrink-0" />
              {sidebarOpen && (
                <Skeleton
                  className={index % 2 === 0 ? "h-3 w-20" : "h-3 w-14"}
                />
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="product-content">
        <div className="application-loading-header" aria-hidden="true">
          <div className="application-loading-brand application-loading-mobile-brand">
            <Skeleton className="size-6" />
            <BrandMark />
          </div>
          {layout === "explore" && <ExploreNavigationSkeleton />}
          <div className="flex shrink-0 items-center gap-2">
            <Skeleton className="h-9 w-24 rounded-lg max-xl:hidden" />
            <Skeleton className="h-9 w-28 rounded-lg" />
          </div>
        </div>
        <div className="product-main application-loading-body">
          <PageLayout screen={screen}>
            <PageLoading
              message={message}
              layout={layout}
              heading={layout !== "home" && layout !== "explore"}
            />
          </PageLayout>
        </div>
      </div>
    </main>
  );
}
