"use client";

import { Typeset } from "@/components/ui/typeset";
import { isPlatformAdmin } from "@/components/auth/platform-role";
import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Coins,
  LogOut,
  Monitor,
  Moon,
  RefreshCw,
  Settings,
  Shield,
  Sparkle,
  Sun,
  Users,
  type LucideIcon,
} from "lucide-react";
import { BoundAvatar } from "./avatar-editor";
import { getMyAvatar } from "@/api/media";
import { useIsMobile } from "@/hooks/use-mobile";
import { useHoverDropdown } from "@/hooks/use-hover-dropdown";
import {
  ThemeMenuItems,
  useThemeMenuSelection,
} from "@/components/controls/theme-controls";
import { adminDestinations } from "@/components/governance/admin-destinations";
import { Button } from "@/components/ui/button";
import { billingSections } from "@/components/billing/billing-sections";
import { CreditWalletSummary } from "@/components/billing/credit-popover";
import { useCreditWallet } from "@/components/billing/use-credit-wallet";
import {
  formatCredits,
  spendableCredits,
} from "@/components/billing/wallet-presentation";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";

const itemClassName =
  "min-h-8 gap-2 rounded-lg px-2.5 text-[length:var(--ui-text-control)] leading-(--ui-leading-control)";

type MenuLink = { label: string; href: string; icon: LucideIcon };

type MenuSection = "外观" | "平台管理";

function BillingMenuBalance({ scopeID }: { scopeID?: string }) {
  const { data } = useCreditWallet(undefined, true, undefined, scopeID);
  if (!data?.enabled || data.general_credits == null) return null;
  return (
    <Typeset
      as="span"
      variant="caption"
      className="ml-auto tabular-nums md:hidden"
    >
      {formatCredits(spendableCredits(data))} 积分
    </Typeset>
  );
}

function AccountDestination({
  href,
  disabled,
  className = itemClassName,
  label,
  children,
}: {
  href: string;
  disabled: boolean;
  className?: string;
  label?: string;
  children: ReactNode;
}) {
  return disabled ? (
    <DropdownMenuItem disabled className={className} aria-label={label}>
      {children}
    </DropdownMenuItem>
  ) : (
    <DropdownMenuItem asChild className={className}>
      <Link href={href} aria-label={label}>
        {children}
      </Link>
    </DropdownMenuItem>
  );
}

function MenuLinks({
  links,
  disabled,
}: {
  links: readonly MenuLink[];
  disabled: boolean;
}) {
  return (
    <DropdownMenuGroup>
      {links.map(({ label, href, icon: Icon }) => (
        <AccountDestination key={href} href={href} disabled={disabled}>
          <Icon aria-hidden="true" className="text-muted-foreground" />
          {label}
        </AccountDestination>
      ))}
    </DropdownMenuGroup>
  );
}

export function AccountMenu({
  actor,
  onLogout,
  variant = "outline",
  disabled = false,
  navigationDisabled = false,
  compact,
  scopeID,
  withWallet = false,
  utilityItems,
  menuNotifications,
}: {
  actor: API.EmailSessionView["actor"];
  onLogout: () => void;
  variant?: "ghost" | "outline";
  disabled?: boolean;
  navigationDisabled?: boolean;
  compact?: boolean;
  scopeID?: string;
  withWallet?: boolean;
  utilityItems?: ReactNode;
  menuNotifications?: { unread?: number };
}) {
  const isMobile = useIsMobile();
  const inlineSections = compact ?? isMobile;
  const [section, setSection] = useState<MenuSection | null>(null);
  const wallet = useCreditWallet(undefined, withWallet, undefined, scopeID);
  const balance = wallet.data?.enabled
    ? spendableCredits(wallet.data)
    : undefined;
  const menu = useHoverDropdown(
    withWallet && !inlineSections && !disabled,
    () => setSection(null),
  );

  const themeSelection = useThemeMenuSelection();
  const themeLabel =
    themeSelection.theme === "light"
      ? "浅色"
      : themeSelection.theme === "dark"
        ? "深色"
        : themeSelection.theme === "system"
          ? "跟随系统"
          : "";
  const sectionTriggers = useRef<Partial<Record<MenuSection, HTMLElement>>>({});
  const backButton = useRef<HTMLDivElement>(null);
  function enterSection(value: MenuSection) {
    setSection(value);
    requestAnimationFrame(() => backButton.current?.focus());
  }
  function leaveSection() {
    const previous = section;
    setSection(null);
    requestAnimationFrame(() => {
      if (previous) sectionTriggers.current[previous]?.focus();
    });
  }
  function submenu(label: MenuSection, icon: ReactNode, children: ReactNode) {
    return inlineSections ? (
      <DropdownMenuItem
        aria-label={label}
        ref={(node) => {
          sectionTriggers.current[label] = node ?? undefined;
        }}
        className={itemClassName}
        onSelect={(event) => {
          event.preventDefault();
          enterSection(label);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") {
            event.preventDefault();
            enterSection(label);
          }
        }}
      >
        {icon}
        <Typeset as="span" className="flex-1">
          {label}
        </Typeset>
        {label === "外观" ? (
          <Typeset as="span" variant="caption">
            {themeLabel}
          </Typeset>
        ) : null}
        <ChevronRight aria-hidden="true" className="ml-auto" />
      </DropdownMenuItem>
    ) : (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger aria-label={label} className={itemClassName}>
          {icon}
          <Typeset as="span" className="flex-1">
            {label}
          </Typeset>
          {label === "外观" ? (
            <Typeset as="span" variant="caption">
              {themeLabel}
            </Typeset>
          ) : null}
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent
            collisionPadding={16}
            sideOffset={8}
            onPointerEnter={menu.contentProps.onPointerEnter}
            onPointerLeave={menu.contentProps.onPointerLeave}
            className="max-h-(--radix-dropdown-menu-content-available-height) w-52 overflow-y-auto rounded-xl duration-(--ui-motion-duration-standard)"
          >
            {children}
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
    );
  }
  const name = actor.display_name.trim() || "创作者";
  const accountName = actor.email.trim();
  const isAdmin = isPlatformAdmin(actor.platform_role);

  return (
    <>
      <DropdownMenu
        modal={!withWallet}
        open={menu.open}
        onOpenChange={menu.onOpenChange}
      >
        <DropdownMenuTrigger asChild>
          <Button
            {...menu.triggerProps}
            variant={variant}
            size={
              withWallet
                ? "default"
                : variant === "outline"
                  ? "icon-lg"
                  : "icon"
            }
            data-size={
              withWallet
                ? "toolbar"
                : variant === "outline"
                  ? undefined
                  : "toolbar-icon"
            }
            className={
              withWallet
                ? "account-wallet-trigger"
                : variant === "outline"
                  ? "max-md:size-11"
                  : "rounded-md"
            }
            aria-label="账号菜单"
            data-notification-trigger={menuNotifications ? "" : undefined}
            aria-description={
              menuNotifications?.unread
                ? menuNotifications.unread + " 条未读消息"
                : undefined
            }
            disabled={disabled}
            title={withWallet ? undefined : name}
          >
            {withWallet && (
              <span
                className="account-trigger-credits"
                title={
                  balance === undefined ? undefined : formatCredits(balance)
                }
              >
                <Sparkle aria-hidden="true" />
                <Typeset as="span" className="min-w-0 truncate tabular-nums">
                  {formatCredits(balance)}
                </Typeset>
              </span>
            )}
            <BoundAvatar
              size="toolbar"
              showBadge={!!menuNotifications?.unread}
              assetID={actor.avatar_asset_id}
              cacheKey={`me:${actor.id}`}
              label={name}
              load={(signal) => getMyAvatar({ signal })}
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          {...menu.contentProps}
          onInteractOutside={
            withWallet ? menu.keepTriggerInteractive : undefined
          }
          onKeyDown={(event) => {
            if (inlineSections && section && event.key === "ArrowLeft") {
              event.preventDefault();
              leaveSection();
            }
          }}
          align="end"
          sideOffset={8}
          collisionPadding={16}
          className={
            withWallet
              ? "account-menu-content w-72 max-w-[calc(100vw-2rem)] rounded-xl p-2"
              : "account-menu-content w-72 max-w-[calc(100vw-2rem)] rounded-xl p-1"
          }
        >
          {inlineSections && section ? (
            <>
              <DropdownMenuGroup>
                <DropdownMenuItem
                  ref={backButton}
                  aria-label="返回"
                  className={itemClassName}
                  onSelect={(event) => {
                    event.preventDefault();
                    leaveSection();
                  }}
                >
                  <ChevronLeft aria-hidden="true" />
                  {section}
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              {section === "平台管理" && isAdmin ? (
                <MenuLinks
                  links={adminDestinations}
                  disabled={navigationDisabled}
                />
              ) : null}
              {section === "外观" ? (
                <div className="account-menu-theme">
                  <ThemeMenuItems selection={themeSelection} />
                </div>
              ) : null}
            </>
          ) : (
            <>
              <DropdownMenuGroup>
                <DropdownMenuLabel className="sr-only">
                  当前账号
                </DropdownMenuLabel>
                <AccountDestination
                  href="/account"
                  disabled={navigationDisabled}
                  label="个人空间"
                  className="account-menu-profile min-h-16 gap-3 rounded-lg px-3 py-2.5"
                >
                  <BoundAvatar
                    size="menu"
                    assetID={actor.avatar_asset_id}
                    cacheKey={`me:${actor.id}`}
                    label={name}
                    load={(signal) => getMyAvatar({ signal })}
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <Typeset
                      as="span"
                      className="truncate font-medium"
                      title={name}
                    >
                      {name}
                    </Typeset>
                    <Typeset
                      as="span"
                      variant="caption"
                      className="truncate"
                      title={accountName || undefined}
                    >
                      {accountName || "账号信息暂不可用"}
                    </Typeset>
                  </span>
                  <ChevronRight aria-hidden="true" data-icon="inline-end" />
                </AccountDestination>
              </DropdownMenuGroup>
              {withWallet ? (
                <DropdownMenuGroup
                  aria-label="积分账户"
                  className="account-menu-wallet"
                >
                  <CreditWalletSummary
                    wallet={wallet.data}
                    isLoading={wallet.isLoading}
                    error={wallet.error}
                  />
                  <div className="flex flex-wrap justify-end gap-1">
                    {wallet.error && !wallet.data?.enabled && (
                      <DropdownMenuItem
                        className={itemClassName}
                        onSelect={(event) => {
                          event.preventDefault();
                          void wallet.mutate();
                        }}
                      >
                        <RefreshCw aria-hidden="true" />
                        重新加载
                      </DropdownMenuItem>
                    )}
                    <AccountDestination
                      href={billingSections.overview.href}
                      disabled={navigationDisabled}
                    >
                      积分与账单
                      <ArrowRight aria-hidden="true" />
                    </AccountDestination>
                  </div>
                </DropdownMenuGroup>
              ) : (
                <DropdownMenuSeparator />
              )}
              {(!withWallet || utilityItems) && (
                <DropdownMenuGroup className="flex flex-col gap-1">
                  {utilityItems}
                  {!withWallet && (
                    <AccountDestination
                      href={billingSections.overview.href}
                      disabled={navigationDisabled}
                    >
                      <Coins aria-hidden="true" />
                      积分与账单
                      {!compact && isMobile && (
                        <BillingMenuBalance scopeID={scopeID} />
                      )}
                    </AccountDestination>
                  )}
                </DropdownMenuGroup>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuGroup className="flex flex-col gap-1">
                <AccountDestination
                  href="/account/settings"
                  disabled={navigationDisabled}
                >
                  <Settings aria-hidden="true" />
                  <Typeset as="span" className="flex-1">
                    账号设置
                  </Typeset>
                  <ChevronRight aria-hidden="true" />
                </AccountDestination>
                <AccountDestination href="/teams" disabled={navigationDisabled}>
                  <Users aria-hidden="true" />
                  我的团队
                </AccountDestination>
                {submenu(
                  "外观",
                  themeSelection.theme === "light" ? (
                    <Sun aria-hidden="true" />
                  ) : themeSelection.theme === "dark" ? (
                    <Moon aria-hidden="true" />
                  ) : (
                    <Monitor aria-hidden="true" />
                  ),
                  <div className="account-menu-theme">
                    <ThemeMenuItems selection={themeSelection} />
                  </div>,
                )}
                {isAdmin
                  ? submenu(
                      "平台管理",
                      <Shield aria-hidden="true" />,
                      <MenuLinks
                        links={adminDestinations}
                        disabled={navigationDisabled}
                      />,
                    )
                  : null}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem
                  variant="destructive"
                  disabled={navigationDisabled}
                  onSelect={onLogout}
                  className={itemClassName}
                >
                  <LogOut aria-hidden="true" />
                  退出登录
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
