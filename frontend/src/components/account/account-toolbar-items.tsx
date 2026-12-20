"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { useOptionalSessionStatus } from "@/components/auth/session";
import { hasReadableCSRFCookie } from "@/components/auth/session-renewal";
import { CreditPopover } from "@/components/billing/credit-popover";
import { ThemeToggle } from "@/components/controls/theme-controls";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { Button } from "@/components/ui/button";
import { ButtonGroupSeparator } from "@/components/ui/button-group";
import { Skeleton } from "@/components/ui/skeleton";
import { AccountMenu } from "./account-menu";

const subscribeNoop = () => () => {};
const serverFalse = () => false;

export function AccountToolbarItems({
  actor,
  onLogin,
  onLogout,
  canvasScopeID,
  compact = false,
  canNavigate = true,
  utilityItems,
  menuNotifications,
}: {
  actor?: API.EmailSessionView["actor"];
  onLogin: () => void;
  onLogout: () => void;
  canvasScopeID?: string;
  compact?: boolean;
  canNavigate?: boolean;
  utilityItems?: ReactNode;
  menuNotifications?: { unread?: number };
}) {
  const sessionStatus = useOptionalSessionStatus();
  const hasSessionCookie = useSyncExternalStore(
    subscribeNoop,
    hasReadableCSRFCookie,
    serverFalse,
  );
  if (!actor) {
    const restoringSession = Boolean(
      sessionStatus?.resolving && hasSessionCookie,
    );
    return (
      <>
        <ThemeToggle toolbar />
        {!compact && <NotificationBell onLogin={onLogin} variant="ghost" />}
        {restoringSession ? (
          <div
            className="flex size-8 items-center justify-center max-md:size-11"
            role="status"
            aria-label="正在恢复登录状态"
          >
            <Skeleton className="size-6 rounded-full" />
          </div>
        ) : (
          <Button
            size="sm"
            data-size="toolbar"
            className="max-md:min-h-(--ui-control-size-touch)"
            onClick={onLogin}
          >
            登录
          </Button>
        )}
      </>
    );
  }

  return (
    <>
      {!compact && (
        <>
          {!menuNotifications && (
            <NotificationBell onLogin={onLogin} variant="ghost" />
          )}
          {canvasScopeID ? (
            <CreditPopover
              canvasScopeID={canvasScopeID}
              canNavigate={canNavigate}
            />
          ) : (
            <ButtonGroupSeparator className="mx-0.5 data-vertical:h-4 data-vertical:self-center" />
          )}
        </>
      )}
      <AccountMenu
        actor={actor}
        variant="ghost"
        compact={compact || undefined}
        scopeID={canvasScopeID}
        withWallet={!canvasScopeID}
        navigationDisabled={!canNavigate}
        utilityItems={utilityItems}
        menuNotifications={menuNotifications}
        onLogout={onLogout}
      />
    </>
  );
}
