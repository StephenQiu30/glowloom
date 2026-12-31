"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState, type ReactNode } from "react";
import { Bell } from "lucide-react";
import { AccountToolbarItems } from "@/components/account/account-toolbar-items";
import { AccountLogoutDialog } from "@/components/account/account-logout-dialog";
import { useOptionalSession } from "@/components/auth/session";
import { CreditWalletSummary } from "@/components/billing/credit-popover";
import { useCreditWallet } from "@/components/billing/use-credit-wallet";
import { useNotificationCenter } from "@/components/notifications/notification-center";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

export function WorkspaceAccountControls({
  scopeID,
  compact,
  canNavigate,
  onHome,
  menuItems,
  notificationInMenu = compact,
}: {
  scopeID: string;
  compact: boolean;
  canNavigate: boolean;
  onHome: () => void;
  menuItems?: ReactNode;
  notificationInMenu?: boolean;
}) {
  const session = useOptionalSession();
  const center = useNotificationCenter();
  const [logout, setLogout] = useState(false);

  if (!session) return null;

  return (
    <>
      <AccountToolbarItems
        actor={session.actor}
        canvasScopeID={scopeID}
        onLogin={onHome}
        compact={compact}
        canNavigate={canNavigate}
        menuNotifications={
          notificationInMenu
            ? { unread: center?.summary?.unread_count }
            : undefined
        }
        utilityItems={
          notificationInMenu || compact ? (
            <>
              {notificationInMenu && (
                <DropdownMenuItem
                  className="min-h-9 gap-2 max-md:min-h-11"
                  disabled={!center?.signedIn}
                  onSelect={() => center?.setInboxOpen(true)}
                >
                  <Bell />
                  消息中心
                  {center?.summary?.unread_count ? (
                    <Typeset as="span" variant="caption" className="ml-auto">
                      {center.summary.unread_count} 条未读
                    </Typeset>
                  ) : null}
                </DropdownMenuItem>
              )}
              {compact && <WorkspaceWallet scopeID={scopeID} />}
              {menuItems}
            </>
          ) : (
            menuItems
          )
        }
        onLogout={() => setLogout(true)}
      />
      <AccountLogoutDialog
        open={logout}
        onOpenChange={setLogout}
        disabled={!canNavigate}
      />
    </>
  );
}

function WorkspaceWallet({ scopeID }: { scopeID: string }) {
  const { data, isLoading, error } = useCreditWallet(
    undefined,
    true,
    undefined,
    scopeID,
  );
  return (
    <div className="px-2 py-1.5">
      <CreditWalletSummary wallet={data} isLoading={isLoading} error={error} />
    </div>
  );
}
