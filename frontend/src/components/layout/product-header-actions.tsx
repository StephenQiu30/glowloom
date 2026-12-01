"use client";

import type { ReactNode } from "react";
import { Toolbar } from "@/components/ui/toolbar";
import type { ProductAccountActionsProps } from "./product-account-actions";
import { ProductAccountActions } from "./product-account-actions";
import { ProductUtilityNavigation } from "./product-utility-navigation";
import { ProductSearch, type PageSearch } from "./product-search";

export type ProductHeaderActionsProps = ProductAccountActionsProps & {
  search?: PageSearch;
  pageActions?: ReactNode;
  showSearch?: boolean;
  showUtilities?: boolean;
  showCanvasHistory?: boolean;
};

/** Page-specific tools never change the shared account area's composition or identity. */
export function ProductHeaderActions({
  search,
  pageActions,
  showSearch = true,
  showUtilities = false,
  showCanvasHistory = true,
  ...accountProps
}: ProductHeaderActionsProps) {
  return (
    <Toolbar density="navigation" className="product-header-actions">
      {(showSearch || pageActions) && (
        <div className="product-header-tool-cluster">
          {showSearch && <ProductSearch search={search} />}
          {pageActions}
        </div>
      )}
      {showUtilities && (
        <ProductUtilityNavigation showCanvasHistory={showCanvasHistory} />
      )}
      <ProductAccountActions key="account" {...accountProps} />
    </Toolbar>
  );
}
