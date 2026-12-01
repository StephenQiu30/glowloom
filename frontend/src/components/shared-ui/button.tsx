import type { ComponentProps } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";

const appButtonVariants = {
  "asset-card": "hover:bg-muted hover:text-foreground dark:hover:bg-muted/50",
  filter:
    "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground data-active:bg-secondary dark:hover:bg-muted/50",
  reference: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
  tile: "flex-col bg-secondary text-secondary-foreground hover:bg-secondary/80",
  upload:
    "border-border bg-background hover:bg-muted dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
  navigation:
    "hover:bg-muted hover:text-foreground data-active:bg-secondary dark:hover:bg-muted/50",
} as const;

const appButtonSizes = {
  "asset-card":
    "h-auto w-full min-w-0 flex-col items-stretch justify-start gap-0 rounded-lg border-0 p-0 text-left text-sm leading-5 font-normal [&_svg:not([class*='size-'])]:size-6",
  toolbar:
    "h-(--toolbar-control-size) min-w-(--toolbar-control-size) rounded-md gap-1 px-2 text-xs leading-5 font-medium",
  "toolbar-icon": "size-(--toolbar-control-size) rounded-md p-0",
  "toolbar-adaptive":
    "h-(--toolbar-control-size) min-w-(--toolbar-control-size) rounded-md gap-1 px-2 text-xs leading-5 font-medium max-md:w-(--toolbar-control-size) max-md:p-0",
  workspace:
    "h-8 gap-1.5 px-2.5 max-md:min-h-(--ui-control-size-touch) pointer-coarse:min-h-(--ui-control-size-touch)",
  reference: "h-16 w-12 rounded-md",
  skill: "h-9 gap-1.5 rounded-full px-3 text-sm",
  feedback: "h-8 gap-2 px-3 max-md:min-h-(--ui-control-size-touch)",
  inline: "h-auto gap-1 p-0 text-xs",
  pill: "h-10 gap-2 rounded-full px-5",
  "icon-round": "size-9 rounded-full",
} as const;

type NativeButtonProps = ComponentProps<typeof Button>;
type AppButtonProps = Omit<NativeButtonProps, "size" | "variant"> & {
  size?: NativeButtonProps["size"] | keyof typeof appButtonSizes;
  variant?: NativeButtonProps["variant"] | keyof typeof appButtonVariants;
};

export function AppButton({
  className,
  size = "default",
  variant = "default",
  ...props
}: AppButtonProps) {
  const projectSize =
    size && Object.hasOwn(appButtonSizes, size)
      ? appButtonSizes[size as keyof typeof appButtonSizes]
      : undefined;
  const projectVariant =
    variant && Object.hasOwn(appButtonVariants, variant)
      ? appButtonVariants[variant as keyof typeof appButtonVariants]
      : undefined;

  return (
    <Button
      size={projectSize ? null : (size as NativeButtonProps["size"])}
      variant={
        projectVariant ? null : (variant as NativeButtonProps["variant"])
      }
      data-size={size}
      data-variant={variant}
      className={cn(projectVariant, projectSize, className)}
      {...props}
    />
  );
}
