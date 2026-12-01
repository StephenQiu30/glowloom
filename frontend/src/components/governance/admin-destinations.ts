import {
  Activity,
  ChartNoAxesCombined,
  Bell,
  Building2,
  ClipboardList,
  Cpu,
  Coins,
  SlidersHorizontal,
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
  adminDestination("models", Cpu),
  adminDestination("platform/billing", Coins),
  adminDestination("platform/settings", SlidersHorizontal),
  adminDestination("platform/notifications", Bell),
  adminDestination("platform/analytics", ChartNoAxesCombined),
  adminDestination("platform/logs", Activity),
  adminDestination("health", Activity),
  adminDestination("audit", ClipboardList),
] as const;
