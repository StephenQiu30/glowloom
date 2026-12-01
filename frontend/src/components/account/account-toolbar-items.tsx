"use client";

import type { ReactNode } from "react";
import { CreditPopover } from "@/components/billing/credit-popover";
import { ThemeToggle } from "@/components/controls/theme-controls";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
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
  const controlVariant = canvasScopeID ? "ghost" : "outline";

  if (!actor) {
    if (canvasScopeID) {
      return (
        <>
          <ThemeToggle toolbar variant="ghost" />
          {!compact && <NotificationBell onLogin={onLogin} variant="ghost" />}
          <Button size="sm" data-size="toolbar" onClick={onLogin}>
            登录
          </Button>
        </>
      );
    }
    return (
      <>
        <ButtonGroup>
          <ThemeToggle toolbar variant="outline" />
          {!compact && <NotificationBell onLogin={onLogin} variant="outline" />}
        </ButtonGroup>
        <ButtonGroup>
          <Button size="lg" className="max-md:h-11" onClick={onLogin}>
            登录
          </Button>
        </ButtonGroup>
      </>
    );
  }

  return (
    <>
      {!compact && (
        <NotificationBell onLogin={onLogin} variant={controlVariant} />
      )}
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
        variant={controlVariant}
        compact={compact || undefined}
        navigationDisabled={!canNavigate}
        utilityItems={utilityItems}
        onLogout={onLogout}
      />
    </>
  );
}
