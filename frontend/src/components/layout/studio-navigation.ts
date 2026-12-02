import { Clapperboard, Spline, ShoppingCart } from "lucide-react";

export const studioNavigation = {
  shortDrama: {
    id: "short-drama",
    label: "短剧工作室",
    href: "/short-drama",
    icon: Clapperboard,
  },
  marketing: {
    id: "marketing-studio",
    label: "营销工作室",
    href: "/marketing-studio",
    icon: ShoppingCart,
  },
  motion: {
    id: "motion-studio",
    label: "动效工作室",
    href: "/motion-studio",
    icon: Spline,
  },
} as const;
