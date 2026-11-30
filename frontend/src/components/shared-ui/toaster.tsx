"use client";

import type { ComponentProps, CSSProperties } from "react";
import { useEffect } from "react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Toaster } from "@/components/ui/sonner";

export function AppToaster({
  style,
  toastOptions,
  ...props
}: ComponentProps<typeof Toaster>) {
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    function dismissCurrent(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const focused = document.activeElement;
      if (
        document.querySelector('[role="dialog"], [role="alertdialog"]') &&
        !focused?.closest("[data-sonner-toast]")
      )
        return;
      const current = toast.getToasts().at(-1);
      if (!current || !("title" in current) || current.dismissible === false)
        return;
      event.preventDefault();
      event.stopPropagation();
      current.onDismiss?.(current);
      toast.dismiss(current.id);
    }
    document.addEventListener("keydown", dismissCurrent, true);
    return () => document.removeEventListener("keydown", dismissCurrent, true);
  }, []);

  return (
    <Toaster
      theme={resolvedTheme === "light" ? "light" : "dark"}
      position="top-center"
      offset={{ top: "calc(84px + var(--global-announcement-height, 0px))" }}
      mobileOffset={{
        top: "calc(max(76px, env(safe-area-inset-top)) + var(--global-announcement-height, 0px))",
        left: 16,
        right: 16,
      }}
      duration={5000}
      visibleToasts={2}
      closeButton
      containerAriaLabel="通知"
      style={
        {
          pointerEvents: "auto",
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
          ...style,
        } as CSSProperties
      }
      toastOptions={{
        ...toastOptions,
        classNames: { toast: "cn-toast", ...toastOptions?.classNames },
        closeButtonAriaLabel: "关闭提示",
      }}
      {...props}
    />
  );
}
