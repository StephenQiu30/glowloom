"use client";

import { isPlatformAdmin } from "@/components/auth/platform-role";
import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Coins,
  KeyRound,
  LayoutGrid,
  LogOut,
  MailPlus,
  Monitor,
  Moon,
  Settings,
  Shield,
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
  utilityItems,
}: {
  actor: API.EmailSessionView["actor"];
  onLogout: () => void;
  variant?: "ghost" | "outline";
  disabled?: boolean;
  navigationDisabled?: boolean;
  compact?: boolean;
  scopeID?: string;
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
  const themeSelection = useThemeMenuSelection();
  const themeLabel =
    themeSelection.theme === "light"
      ? "浅色"
      : themeSelection.theme === "dark"
        ? "深色"
        : themeSelection.theme === "system"
          ? "跟随系统"
          : "";
  const [section, setSection] = useState<MenuSection | null>(null);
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
      <DropdownMenu onOpenChange={() => setSection(null)}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={accountTrigger}
            variant={variant}
            size={variant === "outline" ? "icon-lg" : "icon"}
            data-size={variant === "outline" ? undefined : "toolbar-icon"}
            className={variant === "outline" ? "max-md:size-11" : "rounded-md"}
            aria-label="账号菜单"
            data-notification-trigger={compact && utilityItems ? "" : undefined}
            disabled={disabled}
            title={name}
          >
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
          onCloseAutoFocus={(event) => {
            if (openingTeams.current) {
              event.preventDefault();
              openingTeams.current = false;
            }
          }}
          onKeyDown={(event) => {
            if (inlineSections && section && event.key === "ArrowLeft") {
              event.preventDefault();
              leaveSection();
            }
          }}
          align="end"
          sideOffset={8}
          collisionPadding={16}
          className="w-72 max-w-[calc(100vw-2rem)] rounded-xl p-1"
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
                  className="min-h-16 gap-3 rounded-lg px-3 py-2.5"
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
              <DropdownMenuSeparator />
              <DropdownMenuGroup className="flex flex-col gap-1">
                {utilityItems}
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
