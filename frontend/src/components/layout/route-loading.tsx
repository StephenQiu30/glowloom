"use client";

import { usePathname } from "next/navigation";
import { ApplicationLoading } from "./application-state";
import {
  ExploreNavigationSkeleton,
  PageLoading,
  loadingLayoutForScreen,
} from "./loading-state";

import { PageToolbar } from "./page-toolbar";
import { PageLayout } from "./page-layout";
import { resolveAdminSection, resolveScreen, type Screen } from "./routes";

export function ScreenLoading({
  screen,
  pathname,
  message,
}: {
  screen: Screen;
  pathname?: string;
  message?: string;
}) {
  const layout = loadingLayoutForScreen(screen, pathname);
  return (
    <PageLayout screen={layout === "home" ? "home" : screen}>
      {layout === "explore" && (
        <PageToolbar portal>
          <ExploreNavigationSkeleton />
        </PageToolbar>
      )}
      <PageLoading
        layout={layout}
        heading={
          layout !== "home" &&
          layout !== "explore" &&
          layout !== "canvas" &&
          !resolveAdminSection(screen)
        }
        message={message}
      />
    </PageLayout>
  );
}

/** Keep the ordinary page shell in place while the route payload is pending. */
export function RouteLoading() {
  const pathname = usePathname();
  const screen = resolveScreen(pathname)?.id;
  if (screen === "canvas")
    return <ApplicationLoading layout="canvas" message="正在打开画布…" />;
  if (!screen || screen === "reset-password") return <ApplicationLoading />;
  return <ScreenLoading screen={screen} pathname={pathname} />;
}
