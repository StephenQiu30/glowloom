"use client";

import type { ReactNode, Ref } from "react";
import { Toolbar } from "@/components/ui/toolbar";
import type { ProductAccountActionsProps } from "./product-account-actions";
import { ProductAccountActions } from "./product-account-actions";
import { ProductUtilityNavigation } from "./product-utility-navigation";

export type ProductHeaderActionsProps = ProductAccountActionsProps & {
  showUtilities?: boolean;
  leading?: ReactNode;
  actionsRef?: Ref<HTMLDivElement>;
};

/** Page-specific tools never change the shared account area's composition or identity. */
export function ProductHeaderActions({
  showUtilities = false,
  leading,
  actionsRef,
  ...accountProps
}: ProductHeaderActionsProps) {
  return (
    <Toolbar density="navigation" className="product-header-actions">
      {actionsRef && (
        <div className="product-header-tools-slot" ref={actionsRef} />
      )}
      {leading}
      {showUtilities && <ProductUtilityNavigation />}
      <ProductAccountActions key="account" {...accountProps} />
    </Toolbar>
  );
}
