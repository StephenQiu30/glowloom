"use client";

import type { ReactNode } from "react";
import { CreditPopover } from "@/components/billing/credit-popover";
import { ThemeToggle } from "@/components/controls/theme-controls";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { Button } from "@/components/ui/button";
import { AccountMenu } from "./account-menu";

export function AccountToolbarItems({
  actor,
  onLogin,
  onLogout,
  canvasScopeID,
  compact = false,
  canNavigate = true,
  utilityItems,
}: {
  actor?: API.EmailSessionView["actor"];
  onLogin: () => void;
  onLogout: () => void;
  canvasScopeID?: string;
  compact?: boolean;
  canNavigate?: boolean;
  utilityItems?: ReactNode;
}) {
  if (!actor) {
    return (
      <>
        <ThemeToggle toolbar />
        {!compact && <NotificationBell onLogin={onLogin} variant="ghost" />}
        <Button
          size="sm"
          data-size="toolbar"
          className="max-md:min-h-(--ui-control-size-touch)"
          onClick={onLogin}
        >
          登录
        </Button>
      </>
    );
  }

  return (
    <>
      {!compact && <NotificationBell onLogin={onLogin} variant="ghost" />}
      {!compact && (
        <CreditPopover
          navigation={!canvasScopeID}
          showBalance
          canvasScopeID={canvasScopeID}
          canNavigate={canNavigate}
        />
      )}
      <AccountMenu
        actor={actor}
        variant="ghost"
        compact={compact || undefined}
        navigationDisabled={!canNavigate}
        utilityItems={utilityItems}
        onLogout={onLogout}
      />
    </>
  );
}
