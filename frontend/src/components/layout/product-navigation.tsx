"use client";

import { isPlatformAdmin } from "@/components/auth/platform-role";
import { useEffect, type ComponentProps, type ReactNode } from "react";
import { resolveAdminSection, type Screen } from "./routes";
import { ProductHeader } from "./product-header";
import { ProductSider } from "./product-sider";

/** Ordinary pages share one navigation tree; screen owns only the tool policy. */
export function ProductNavigation({
  screen,
  hideSearch,
  children,
  onMobileCloseAutoFocus,
  ...header
}: Omit<
  ComponentProps<typeof ProductHeader>,
  "inlineNavigation" | "showSearch" | "showUtilities" | "showCanvasHistory"
> & {
  screen: Screen;
  hideSearch?: boolean;
  children: ReactNode;
  onMobileCloseAutoFocus: ComponentProps<
    typeof ProductSider
  >["onMobileCloseAutoFocus"];
}) {
  const adminSection = resolveAdminSection(
    screen,
    isPlatformAdmin(header.actor?.platform_role),
  );
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "b" &&
        (event.metaKey || event.ctrlKey) &&
        event.target instanceof HTMLElement &&
        event.target.closest("input, textarea, select, [contenteditable=true]")
      ) {
        event.stopPropagation();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);
  return (
    <>
      <ProductSider
        screen={screen}
        onMobileCloseAutoFocus={onMobileCloseAutoFocus}
      />
      <div
        data-slot="sidebar-inset"
        className="product-content relative flex w-full flex-1 flex-col bg-background md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2"
        data-product-navigation={screen}
      >
        <ProductHeader
          {...header}
          floating={
            (screen === "home" || screen === "ai-tools") && !header.isMobile
          }
          inlineNavigation={[
            "billing",
            "conversations",
            "explore",
            "ai-tools",
            "subjects",
            "analytics",
          ].includes(screen)}
          showSearch={
            !hideSearch &&
            screen !== "home" &&
            (!adminSection || !header.isMobile || Boolean(header.search))
          }
          showUtilities={!adminSection || screen === "analytics"}
          showCanvasHistory={screen !== "assets" && screen !== "conversations"}
        />
        {children}
      </div>
    </>
  );
}
