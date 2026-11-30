"use client";

import type { ComponentProps, CSSProperties } from "react";
import { cn } from "cn";
import {
  Sidebar,
  SidebarMenuButton,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { AppSheetContent } from "@/components/shared-ui/sheet";

export function ProductSidebarProvider({
  style,
  ...props
}: ComponentProps<typeof SidebarProvider>) {
  return (
    <SidebarProvider
      style={
        {
          "--sidebar-width": "var(--layout-sidebar)",
          "--sidebar-width-icon": "var(--layout-sidebar-collapsed)",
          ...style,
        } as CSSProperties
      }
      {...props}
    />
  );
}

export function ProductSidebar({
  children,
  onMobileCloseAutoFocus,
  ...props
}: ComponentProps<typeof Sidebar> & {
  onMobileCloseAutoFocus?: ComponentProps<
    typeof AppSheetContent
  >["onCloseAutoFocus"];
}) {
  const { isMobile, openMobile, setOpenMobile } = useSidebar();

  if (!isMobile) return <Sidebar {...props}>{children}</Sidebar>;

  return (
    <Sheet open={openMobile} onOpenChange={setOpenMobile}>
      <AppSheetContent
        aria-label={props["aria-label"]}
        side={props.side ?? "left"}
        dir={props.dir}
        data-sidebar="sidebar"
        data-slot="sidebar"
        data-mobile="true"
        className="bg-sidebar p-0 text-sidebar-foreground data-[side=left]:w-(--layout-sidebar-mobile) data-[side=right]:w-(--layout-sidebar-mobile)"
        onCloseAutoFocus={onMobileCloseAutoFocus}
        showCloseButton={false}
      >
        <SheetHeader className="sr-only">
          <SheetTitle>导航</SheetTitle>
          <SheetDescription>
            浏览创作、探索、资产与主体，或打开你的画布。
          </SheetDescription>
        </SheetHeader>
        <div className="flex h-full w-full flex-col">{children}</div>
      </AppSheetContent>
    </Sheet>
  );
}

const menuButtonSizes = {
  workspace:
    "h-(--sidebar-navigation-row) rounded-(--radius-control) gap-(--workspace-navigation-gap) text-[length:var(--workspace-navigation-label-size)] leading-(--workspace-navigation-label-line-height) pointer-coarse:min-h-(--ui-control-size-touch) group-data-[collapsible=icon]:size-(--sidebar-navigation-row)! group-data-[collapsible=icon]:min-h-0 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0! group-data-[collapsible=icon]:[&>span]:hidden",
  history:
    "h-(--control-height) rounded-(--radius-control) gap-(--workspace-navigation-gap) py-0 text-[length:var(--workspace-navigation-label-size)] leading-(--workspace-navigation-history-line-height) pointer-coarse:min-h-(--ui-control-size-touch) [&>svg]:rounded-md [&>svg]:bg-sidebar-accent [&>svg]:p-[3px]",
} as const;

type NativeMenuButtonProps = ComponentProps<typeof SidebarMenuButton>;

export function ProductSidebarMenuButton({
  className,
  variant,
  size,
  ...props
}: Omit<NativeMenuButtonProps, "variant" | "size"> & {
  variant?: NativeMenuButtonProps["variant"] | "workspace" | "history";
  size?: NativeMenuButtonProps["size"] | keyof typeof menuButtonSizes;
}) {
  const productSize =
    size === "workspace" || size === "history" ? size : undefined;

  return (
    <SidebarMenuButton
      variant={
        variant === "workspace" || variant === "history" ? null : variant
      }
      size={productSize ? null : (size as NativeMenuButtonProps["size"])}
      data-size={size ?? "default"}
      data-icon-scale={productSize ? "navigation" : undefined}
      className={cn(
        variant === "workspace" && "font-medium text-sidebar-foreground",
        variant === "history" && "text-muted-foreground",
        productSize && menuButtonSizes[productSize],
        className,
      )}
      {...props}
    />
  );
}
