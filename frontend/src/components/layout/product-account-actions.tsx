"use client";

import { AccountToolbarItems } from "@/components/account/account-toolbar-items";
import { ButtonGroup } from "@/components/ui/button-group";

export type ProductAccountActionsProps = {
  actor?: API.EmailSessionView["actor"];
  onLogin: () => void;
  onLogout: () => void;
};

export function ProductAccountActions(props: ProductAccountActionsProps) {
  return (
    <ButtonGroup
      data-account-actions
      data-guest-account={!props.actor || undefined}
      aria-label="通知与账号"
    >
      <AccountToolbarItems {...props} />
    </ButtonGroup>
  );
}
