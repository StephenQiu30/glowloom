"use client";

import type { Ref } from "react";
import { Menu } from "lucide-react";
import { Brand } from "@/components/brand/brand";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { ToolbarGroup } from "@/components/ui/toolbar";
import { ProductSearch } from "./product-search";
import {
  ProductHeaderActions,
  type ProductHeaderActionsProps,
} from "./product-header-actions";

/** Figma ProductHeader 620:24416; shared by ordinary product pages. */
export function ProductHeader({
  floating = false,
  inlineNavigation = false,
  inlineActions = false,
  toolbarRef,
  pageActionsRef,
  replaceBase = false,
  search,
  showSearch = true,
  showUtilities,
  showCanvasHistory,
  actor,
  isMobile,
  navigationOpen,
  navigationTriggerRef,
  onOpenNavigation,
  onLogin,
  onLogout,
}: {
  floating?: boolean;
  inlineNavigation?: boolean;
  inlineActions?: boolean;
  toolbarRef?: Ref<HTMLDivElement>;
  pageActionsRef?: Ref<HTMLDivElement>;
  replaceBase?: boolean;
  isMobile: boolean;
  navigationOpen: boolean;
  navigationTriggerRef?: Ref<HTMLButtonElement>;
  onOpenNavigation: () => void;
} & ProductHeaderActionsProps) {
  const commandSearch = search && (!search.mode || search.mode === "command");
  const navigation = (
    <div key="navigation" className="product-header-toolbar" ref={toolbarRef} />
  );
  const PageActionGroup = inlineActions ? ToolbarGroup : ButtonGroup;
  const pageActions = (
    <PageActionGroup
      key="page-actions"
      className="product-header-page-actions"
      aria-label="页面工具"
      {...(inlineActions ? { separated: true } : { orientation: null })}
    >
      {commandSearch && (
        <ProductSearch search={search} hidden={!showSearch || replaceBase} />
      )}
      <div className="product-header-page-action-slot" ref={pageActionsRef} />
    </PageActionGroup>
  );
  const common = (
    <ProductHeaderActions
      key="common"
      search={commandSearch ? undefined : search}
      showSearch={!commandSearch && showSearch && !replaceBase}
      showUtilities={showUtilities}
      showCanvasHistory={showCanvasHistory}
      actor={actor}
      onLogin={onLogin}
      onLogout={onLogout}
    />
  );
  return (
    <div
      data-toolbar-density={inlineActions ? "navigation" : undefined}
      data-inline-navigation={inlineNavigation || undefined}
      data-inline-actions={inlineActions || undefined}
      data-replace-base={replaceBase || undefined}
      className={floating ? "product-global-actions" : "product-header"}
      role={floating ? "group" : "banner"}
      aria-label={floating ? "全局操作" : "页面顶栏"}
    >
      <div className="product-header-location">
        {isMobile ? (
          <>
            <Button
              variant="ghost"
              size="icon"
              data-size="toolbar-icon"
              ref={navigationTriggerRef}
              className="mobile-navigation-trigger"
              aria-label="打开导航"
              aria-expanded={navigationOpen}
              onClick={onOpenNavigation}
            >
              <Menu />
            </Button>
            <Brand />
          </>
        ) : null}
      </div>
      {isMobile && !inlineNavigation
        ? inlineActions
          ? [pageActions, common, navigation]
          : [common, navigation, pageActions]
        : [navigation, pageActions, common]}
    </div>
  );
}
