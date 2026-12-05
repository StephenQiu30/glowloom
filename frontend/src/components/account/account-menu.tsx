"use client";

import { isPlatformAdmin } from "@/components/auth/platform-role";
import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Coins,
  KeyRound,
  LayoutGrid,
  LogOut,
  MailPlus,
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
import {
  TeamWorkspaceDialog,
  type TeamDialogView,
} from "@/components/teams/team-workspace-dialog";
import { BoundAvatar } from "./avatar-editor";
import { getMyAvatar } from "@/api/media";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  ThemeMenuItems,
  useThemeMenuSelection,
} from "@/components/controls/theme-controls";
import { adminDestinations } from "@/components/governance/admin-destinations";
import { Button } from "@/components/ui/button";
import { billingSections } from "@/components/billing/billing-sections";
import { CreditWalletSummary } from "@/components/billing/credit-popover";
import { useCreditWallet } from "@/components/billing/use-credit-wallet";
import { formatCredits } from "@/components/billing/wallet-presentation";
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

import "./account-menu.css";

const itemClassName =
  "min-h-9 gap-2 rounded-lg px-2.5 text-[length:var(--ui-text-control)] leading-(--ui-leading-control) max-md:min-h-(--ui-control-size-touch)";

type MenuLink = { label: string; href: string; icon: LucideIcon };

const accountLinks: readonly MenuLink[] = [
  { label: "我的团队", href: "/teams", icon: Users },
  { label: "邀请与授权", href: "/invitations", icon: MailPlus },
  { label: "修改密码", href: "/reset-password", icon: KeyRound },
];
type MenuSection = "账号设置" | "外观" | "平台管理";
type MenuMode = "hover" | "active" | null;

function BillingMenuBalance({ scopeID }: { scopeID?: string }) {
  const { data } = useCreditWallet(undefined, true, undefined, scopeID);
  if (!data?.enabled || data.general_credits == null) return null;
  return (
    <span className="ml-auto text-xs text-muted-foreground tabular-nums md:hidden">
      {formatCredits(data.general_credits)} 积分
    </span>
  );
}

function AccountDestination({
  href,
  disabled,
  className = itemClassName,
  label,
  onNavigate,
  children,
}: {
  href: string;
  disabled: boolean;
  className?: string;
  label?: string;
  onNavigate?: (event: { preventDefault: () => void }) => void;
  children: ReactNode;
}) {
  return disabled ? (
    <DropdownMenuItem disabled className={className} aria-label={label}>
      {children}
    </DropdownMenuItem>
  ) : (
    <DropdownMenuItem asChild className={className}>
      <Link href={href} aria-label={label} onNavigate={onNavigate}>
        {children}
      </Link>
    </DropdownMenuItem>
  );
}

function MenuLinks({
  links,
  disabled,
  onTeams,
}: {
  onTeams?: () => void;
  links: readonly MenuLink[];
  disabled: boolean;
}) {
  return (
    <DropdownMenuGroup>
      {links.map(({ label, href, icon: Icon }) => (
        <AccountDestination
          key={href}
          href={href}
          disabled={disabled}
          onNavigate={
            href === "/teams" && onTeams
              ? (e) => {
                  e.preventDefault();
                  onTeams();
                }
              : undefined
          }
        >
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
}) {
  const isMobile = useIsMobile();
  const [teamView, setTeamView] = useState<TeamDialogView | null>(null);
  const accountTrigger = useRef<HTMLButtonElement>(null);
  const openingTeams = useRef(false);
  const openTeams = () => {
    openingTeams.current = true;
    setTeamView("list");
  };
  const inlineSections = compact ?? isMobile;
  const [section, setSection] = useState<MenuSection | null>(null);
  const wallet = useCreditWallet(undefined, withWallet, undefined, scopeID);
  const balance = wallet.data?.enabled
    ? wallet.data.general_credits
    : undefined;
  const [menuMode, setMenuMode] = useState<MenuMode>(null);
  const menuContent = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const openedByHover = useRef(false);
  const hoverEnabled = withWallet && !inlineSections && !disabled;
  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  function clearHoverTimer() {
    clearTimeout(hoverTimer.current);
  }

  function startHover(event: PointerEvent<HTMLButtonElement>) {
    if (!hoverEnabled || event.pointerType !== "mouse") return;
    clearHoverTimer();
    if (menuMode) return;
    hoverTimer.current = setTimeout(() => {
      openedByHover.current = true;
      setSection(null);
      setMenuMode("hover");
    }, 180);
  }

  function endHover(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    clearHoverTimer();
    if (menuMode !== "hover") return;
    hoverTimer.current = setTimeout(() => setMenuMode(null), 200);
  }

  function activateHoverMenu() {
    clearHoverTimer();
    openedByHover.current = false;
    setMenuMode("active");
    menuContent.current?.focus();
  }

  // Radix forwards this lifecycle hook to its focus scope. Hover previews keep
  // focus where it is until the user activates the trigger.
  const hoverFocus = {
    onOpenAutoFocus(event: Event) {
      if (openedByHover.current) event.preventDefault();
    },
  };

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
        <span className="flex-1">{label}</span>
        {label === "外观" ? (
          <span className="text-xs text-muted-foreground">{themeLabel}</span>
        ) : null}
        <ChevronRight aria-hidden="true" className="ml-auto" />
      </DropdownMenuItem>
    ) : (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger aria-label={label} className={itemClassName}>
          {icon}
          <span className="flex-1">{label}</span>
          {label === "外观" ? (
            <span className="text-xs text-muted-foreground">{themeLabel}</span>
          ) : null}
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent
            collisionPadding={16}
            sideOffset={8}
            onPointerEnter={clearHoverTimer}
            onPointerLeave={endHover}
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
        open={menuMode !== null}
        onOpenChange={(open) => {
          clearHoverTimer();
          if (open) openedByHover.current = false;
          setMenuMode(open ? "active" : null);
          setSection(null);
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            ref={accountTrigger}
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
            data-notification-trigger={compact && utilityItems ? "" : undefined}
            disabled={disabled}
            title={withWallet ? undefined : name}
            onPointerEnter={startHover}
            onPointerLeave={endHover}
            onPointerDown={(event) => {
              if (menuMode !== "hover" || event.button !== 0 || event.ctrlKey)
                return;
              event.preventDefault();
              activateHoverMenu();
            }}
            onKeyDown={(event) => {
              if (
                menuMode !== "hover" ||
                !["Enter", " ", "ArrowDown"].includes(event.key)
              )
                return;
              event.preventDefault();
              activateHoverMenu();
            }}
          >
            {withWallet && (
              <span
                className="account-trigger-credits"
                title={
                  balance === undefined ? undefined : formatCredits(balance)
                }
              >
                <Sparkle aria-hidden="true" />
                <span className="min-w-0 truncate tabular-nums">
                  {formatCredits(balance)}
                </span>
              </span>
            )}
            <BoundAvatar
              size="toolbar"
              assetID={actor.avatar_asset_id}
              cacheKey={`me:${actor.id}`}
              label={name}
              load={(signal) => getMyAvatar({ signal })}
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          {...hoverFocus}
          ref={menuContent}
          onInteractOutside={(event) => {
            if (
              withWallet &&
              event.target instanceof Node &&
              accountTrigger.current?.contains(event.target)
            ) {
              event.preventDefault();
            }
          }}
          onCloseAutoFocus={(event) => {
            if (openedByHover.current) event.preventDefault();
            if (openingTeams.current) {
              event.preventDefault();
              openingTeams.current = false;
            }
          }}
          onPointerEnter={clearHoverTimer}
          onPointerLeave={endHover}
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
              {section === "账号设置" ? (
                <MenuLinks
                  onTeams={openTeams}
                  links={accountLinks}
                  disabled={navigationDisabled}
                />
              ) : null}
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
                    <span className="truncate font-medium" title={name}>
                      {name}
                    </span>
                    <span
                      className="truncate text-xs text-muted-foreground"
                      title={accountName || undefined}
                    >
                      {accountName || "账号信息暂不可用"}
                    </span>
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
                <AccountDestination
                  href="/analytics"
                  disabled={navigationDisabled}
                >
                  <LayoutGrid aria-hidden="true" />
                  我的分析
                </AccountDestination>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup className="flex flex-col gap-1">
                {submenu(
                  "账号设置",
                  <Settings aria-hidden="true" />,
                  <MenuLinks
                    onTeams={openTeams}
                    links={accountLinks}
                    disabled={navigationDisabled}
                  />,
                )}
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
      {teamView && (
        <TeamWorkspaceDialog
          view={teamView}
          onViewChange={setTeamView}
          onNavigateAway={() => setTeamView(null)}
          returnFocusRef={accountTrigger}
          onClose={() => setTeamView(null)}
        />
      )}
    </>
  );
}
