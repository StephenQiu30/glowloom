import Magnet from "@/components/ui/react-bits/Magnet";
import type { ComponentProps, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { SidebarMenuItem } from "@/components/ui/sidebar";
import { ProductSidebarMenuButton as SidebarMenuButton } from "@/components/layout/product-sidebar";
import { Badge } from "@/components/ui/badge";

type MenuButtonProps = ComponentProps<typeof SidebarMenuButton>;

export function SidebarNavLink({
  href,
  label,
  icon: Icon,
  active = false,
  variant,
  size,
  onNavigate,
  actions,
  badge,
}: {
  href: ComponentProps<typeof Link>["href"];
  label: string;
  icon?: LucideIcon;
  active?: boolean;
  variant?: MenuButtonProps["variant"];
  size?: MenuButtonProps["size"];
  onNavigate?: () => void;
  actions?: ReactNode;
  badge?: string;
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        asChild
        variant={variant}
        size={size}
        isActive={active}
        tooltip={label}
        className={actions ? "pr-8" : undefined}
      >
        <Link
          href={href}
          aria-label={badge ? `${label}，新功能` : label}
          title={variant === "history" ? label : undefined}
          aria-current={active ? "page" : undefined}
          onClick={onNavigate}
        >
          {Icon && (
            <Magnet
              wrapperClassName="rb-nav-icon shrink-0"
              padding={16}
              magnetStrength={3}
              maxOffset={4}
              scale={1.16}
              exclusive
            >
              <Icon aria-hidden="true" />
            </Magnet>
          )}
          <span className="min-w-0 truncate">{label}</span>
          {badge && (
            <Badge variant="secondary" aria-hidden="true">
              {badge}
            </Badge>
          )}
        </Link>
      </SidebarMenuButton>
      {actions}
    </SidebarMenuItem>
  );
}
