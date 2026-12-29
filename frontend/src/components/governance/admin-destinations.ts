import {
  Activity,
  ChartNoAxesCombined,
  Bell,
  Building2,
  Cpu,
  Coins,
  ShieldCheck,
  Users,
  type LucideIcon,
} from "lucide-react";
import {
  resolveAdminSection,
  screenHref,
  screens,
  type AdminNavigationScreen,
} from "@/components/layout/routes";

function adminDestination(screen: AdminNavigationScreen, icon: LucideIcon) {
  const route = screens.find((route) => route.id === screen);
  const id = resolveAdminSection(screen);
  if (!route || !id) throw new Error(`Missing admin route: ${screen}`);
  return { id, href: screenHref(route.id), label: route.name, icon };
}

export const adminDestinations = [
  adminDestination("users", Users),
  adminDestination("platform/teams", Building2),
  adminDestination("ai-gateway", Cpu),
  adminDestination("platform/billing", Coins),
  adminDestination("platform/notifications", Bell),
  adminDestination("platform/analytics", ChartNoAxesCombined),
  adminDestination("platform/agent-governance", ShieldCheck),
  adminDestination("platform/logs", Activity),
] as const;
