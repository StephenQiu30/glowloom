"use client";
import { NewCanvasButton } from "@/components/projects/new-canvas-button";
import { useOptionalSession } from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";
import { SidebarSpaceMenu } from "@/components/spaces/sidebar-space-menu";
import {
  ConversationHistory,
  NewConversationLink,
} from "@/components/conversations/conversation-history";
import { RecentCanvases } from "./recent-canvases";
import { SidebarEmpty } from "./sidebar-empty";
import { studioNavigation } from "./studio-navigation";
import { SidebarNavLink } from "./sidebar-nav-link";
import type { Screen } from "./routes";
import { useNotificationCenter } from "@/components/notifications/notification-center";
import { sidebarPromotionTargets } from "@/components/notifications/contracts";

import Link from "next/link";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { cn } from "cn";
import {
  ChevronDown,
  Compass,
  FolderClosed,
  Frame,
  ArrowUpRight,
  Grid2X2,
  Plus,
  Sparkle,
  SquarePen,
  X,
} from "lucide-react";
import { BrandMark } from "@/components/brand/brand";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuItem,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  ProductSidebar as Sidebar,
  ProductSidebarMenuButton as SidebarMenuButton,
} from "@/components/layout/product-sidebar";

const links = [
  { id: "home", label: "创作", icon: Sparkle, href: "/" },
  { id: "explore", label: "探索", icon: Compass, href: "/explore" },
  { id: "canvas-home", label: "画布", icon: Frame, href: "/canvas-home" },
  { id: "ai-tools", label: "AI工具", icon: Grid2X2, href: "/ai-tools" },
  { id: "assets", label: "资产和主体", icon: FolderClosed, href: "/assets" },
] as const;

function PrimaryNavigation({ screen }: { screen: Screen }) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarGroup
      role="navigation"
      aria-label="主导航"
      className="primary-navigation"
    >
      <SidebarMenu>
        <SidebarSpaceMenu allowTeamDialog={screen === "home"} />
        {links.map(({ id, label, icon, href }) => (
          <SidebarNavLink
            key={id}
            href={href}
            label={label}
            icon={icon}
            active={screen === id}
            variant="workspace"
            size="workspace"
            onNavigate={() => setOpenMobile(false)}
          />
        ))}
      </SidebarMenu>
    </SidebarGroup>
  );
}

function NavigationSection({
  title,
  open,
  onOpenChange,
  actions,
  children,
}: {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  const contentId = useId();
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} asChild>
      <SidebarGroup className="sidebar-section">
        <div className="sidebar-section-header">
          <CollapsibleTrigger asChild aria-controls={contentId}>
            <Button
              variant="ghost"
              size="sm"
              className="sidebar-section-toggle text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-sidebar-accent aria-expanded:hover:text-sidebar-foreground"
            >
              {title}
              <ChevronDown aria-hidden="true" data-icon="inline-end" />
            </Button>
          </CollapsibleTrigger>
          <div className="sidebar-section-actions">{actions}</div>
        </div>
        <CollapsibleContent
          id={contentId}
          forceMount
          aria-hidden={!open}
          className="sidebar-section-content"
        >
          <SidebarGroupContent>{children}</SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  );
}

export function ProductSider({
  screen,
  onMobileCloseAutoFocus,
}: {
  screen: Screen;
  onMobileCloseAutoFocus: ComponentProps<
    typeof Sidebar
  >["onMobileCloseAutoFocus"];
}) {
  const { open, isMobile, setOpenMobile } = useSidebar();
  const [conversationsOpen, setConversationsOpen] = useState(true);
  const [canvasesOpen, setCanvasesOpen] = useState(true);
  const session = useOptionalSession();
  const { selected: space, pending: scopePending } = useSpace();
  const compact = !open && !isMobile;
  const sidebarNotice = useNotificationCenter()?.sidebar;
  const promotion =
    !compact && sidebarNotice?.placement === "sidebar"
      ? sidebarPromotionTargets.find(
          ([path]) => path === sidebarNotice.action_path,
        )
      : undefined;
  const toggleLabel = isMobile ? "关闭导航" : open ? "收起导航" : "展开导航";
  const closeMobile = () => setOpenMobile(false);
  return (
    <Sidebar
      role="complementary"
      aria-label="侧栏导航"
      collapsible="icon"
      className="product-sidebar border-r-0"
      onMobileCloseAutoFocus={onMobileCloseAutoFocus}
    >
      <SidebarHeader
        className={cn(
          "sidebar-brand",
          compact && "sidebar-brand-compact",
          session && !compact && "sidebar-brand-with-space",
        )}
      >
        <Button asChild variant="ghost" className="sidebar-home">
          <Link
            href="/"
            aria-label="织光首页"
            className="product-brand"
            onClick={closeMobile}
          >
            <BrandMark monochrome />
            {!compact && <span>织光 Glowloom</span>}
          </Link>
        </Button>
        {isMobile ? (
          <Button
            variant="ghost"
            size="icon-lg"
            className="sidebar-toggle"
            aria-label={toggleLabel}
            onClick={closeMobile}
          >
            <X aria-hidden="true" />
          </Button>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <SidebarTrigger
                className="sidebar-toggle"
                aria-label={toggleLabel}
                aria-expanded={open}
                aria-controls="product-sidebar-navigation"
              />
            </TooltipTrigger>
            <TooltipContent side={compact ? "right" : "bottom"}>
              {toggleLabel}
            </TooltipContent>
          </Tooltip>
        )}
      </SidebarHeader>
      <SidebarContent
        id="product-sidebar-navigation"
        className="product-sidebar-content"
      >
        <PrimaryNavigation
          screen={
            screen === "projects" || screen === "subjects" ? "assets" : screen
          }
        />
        <SidebarSeparator className={compact ? "mx-3 my-1" : "mx-5 my-1"} />
        <SidebarGroup
          role="navigation"
          aria-label="工作室"
          className="primary-navigation"
        >
          <SidebarMenu>
            {[
              studioNavigation.shortDrama,
              studioNavigation.motion,
              studioNavigation.marketing,
            ].map((studio) => (
              <SidebarNavLink
                key={studio.id}
                href={studio.href}
                label={studio.label}
                icon={studio.icon}
                badge={
                  !compact &&
                  sidebarNotice?.placement === "sidebar_badge" &&
                  sidebarNotice.action_path === studio.href
                    ? "New"
                    : undefined
                }
                active={screen === studio.id}
                variant="workspace"
                size="workspace"
                onNavigate={closeMobile}
              />
            ))}
          </SidebarMenu>
        </SidebarGroup>
        <SidebarSeparator className={compact ? "mx-3 my-1" : "mx-5 my-1"} />
        {compact ? (
          <SidebarGroup className="sidebar-compact-actions">
            <SidebarMenu>
              <SidebarNavLink
                href="/"
                label="新建创作"
                icon={SquarePen}
                size="workspace"
                onNavigate={closeMobile}
              />
              <SidebarMenuItem>
                <SidebarMenuButton asChild size="workspace" tooltip="新建画布">
                  <NewCanvasButton
                    variant="ghost"
                    size="icon"
                    aria-label="新建画布"
                    onClick={closeMobile}
                  >
                    <Plus aria-hidden="true" />
                  </NewCanvasButton>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>
        ) : (
          <>
            <NavigationSection
              title="对话"
              open={conversationsOpen}
              onOpenChange={setConversationsOpen}
              actions={
                <NewConversationLink
                  className="sidebar-section-create"
                  onNavigate={closeMobile}
                >
                  <SquarePen aria-hidden="true" />
                </NewConversationLink>
              }
            >
              <ConversationHistory onNavigate={closeMobile} />
            </NavigationSection>
            <NavigationSection
              title="画布"
              open={canvasesOpen}
              onOpenChange={setCanvasesOpen}
              actions={
                <>
                  <Button
                    asChild
                    variant="ghost"
                    data-variant="navigation"
                    size="xs"
                    className="sidebar-section-all"
                  >
                    <Link
                      href="/assets?view=canvas"
                      aria-label="查看我的画布"
                      onClick={closeMobile}
                    >
                      全部
                    </Link>
                  </Button>
                  <NewCanvasButton
                    variant="ghost"
                    data-variant="navigation"
                    size="icon-xs"
                    className="sidebar-section-create"
                    aria-label="新建画布"
                    onClick={closeMobile}
                  >
                    <Plus aria-hidden="true" />
                  </NewCanvasButton>
                </>
              }
            >
              {!session ? (
                <SidebarEmpty>登录后查看最近画布</SidebarEmpty>
              ) : space && !scopePending ? (
                <RecentCanvases
                  key={`${session.actor.id}/${space.id}`}
                  onNavigate={closeMobile}
                />
              ) : null}
            </NavigationSection>
          </>
        )}
      </SidebarContent>
      {promotion && sidebarNotice?.title ? (
        <SidebarFooter>
          <SidebarMenu role="list" aria-label="侧栏推广">
            <SidebarNavLink
              href={promotion[0]}
              label={sidebarNotice.title}
              icon={ArrowUpRight}
              size="workspace"
              variant="workspace"
              onNavigate={closeMobile}
            />
          </SidebarMenu>
        </SidebarFooter>
      ) : null}
    </Sidebar>
  );
}
