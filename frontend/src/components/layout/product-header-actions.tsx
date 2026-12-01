"use client";

import type { Ref } from "react";
import { ButtonGroup } from "@/components/ui/button-group";
import { Toolbar } from "@/components/ui/toolbar";
import type { ProductAccountActionsProps } from "./product-account-actions";
import { ProductAccountActions } from "./product-account-actions";
import { ProductUtilityNavigation } from "./product-utility-navigation";
import { ProductSearch, type PageSearch } from "./product-search";

export type ProductHeaderActionsProps = ProductAccountActionsProps & {
  search?: PageSearch;
  showSearch?: boolean;
  showUtilities?: boolean;
  showCanvasHistory?: boolean;
};

/** Page-specific tools never change the shared account area's composition or identity. */
export function ProductHeaderActions({
  search,
  pageActionsRef,
  showSearch = true,
  showUtilities = false,
  showCanvasHistory = true,
  ...accountProps
}: ProductHeaderActionsProps & { pageActionsRef?: Ref<HTMLDivElement> }) {
  const hasCommandSearch = Boolean(
    search && (!search.mode || search.mode === "command"),
  );
  return (
    <Toolbar density="navigation" className="product-header-actions">
      {showSearch && !hasCommandSearch && <ProductSearch search={search} />}
      {(hasCommandSearch || pageActionsRef) && (
        <ButtonGroup
          key={hasCommandSearch ? "command" : "actions"}
          ref={pageActionsRef}
          className="product-header-tool-cluster"
          aria-label="页面工具"
        >
          {hasCommandSearch && (
            <ProductSearch search={search} hidden={!showSearch} />
          )}
        </ButtonGroup>
      )}
      {showUtilities && (
        <ProductUtilityNavigation showCanvasHistory={showCanvasHistory} />
      )}
      <ProductAccountActions key="account" {...accountProps} />
    </Toolbar>
  );
}
