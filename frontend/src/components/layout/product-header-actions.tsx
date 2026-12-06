"use client";

import { Toolbar } from "@/components/ui/toolbar";
import type { ProductAccountActionsProps } from "./product-account-actions";
import { ProductAccountActions } from "./product-account-actions";
import { ProductUtilityNavigation } from "./product-utility-navigation";

export type ProductHeaderActionsProps = ProductAccountActionsProps & {
  showUtilities?: boolean;
  showCanvasHistory?: boolean;
};

/** Page-specific tools never change the shared account area's composition or identity. */
export function ProductHeaderActions({
  showUtilities = false,
  showCanvasHistory = true,
  ...accountProps
}: ProductHeaderActionsProps) {
  return (
    <Toolbar density="navigation" className="product-header-actions">
      {showUtilities && (
        <ProductUtilityNavigation showCanvasHistory={showCanvasHistory} />
      )}
      <ProductAccountActions key="account" {...accountProps} />
    </Toolbar>
  );
}
