"use client";

import { isPlatformAdmin } from "@/components/auth/platform-role";
import type { ComponentProps, ReactNode } from "react";
import { SidebarInset } from "@/components/ui/sidebar";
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
  return (
    <>
      <ProductSider
        screen={screen}
        onMobileCloseAutoFocus={onMobileCloseAutoFocus}
      />
      <SidebarInset asChild>
        <div className="product-content" data-product-navigation={screen}>
          <ProductHeader
            {...header}
            floating={screen === "home" && !header.isMobile}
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
            showCanvasHistory={
              screen !== "assets" && screen !== "conversations"
            }
          />
          {children}
        </div>
      </SidebarInset>
    </>
  );
}
