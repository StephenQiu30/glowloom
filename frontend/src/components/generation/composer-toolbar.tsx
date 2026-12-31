"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  useEffect,
  useEffectEvent,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useHoverDropdown } from "@/hooks/use-hover-dropdown";
import styles from "./composer.module.css";

export function ComposerToolbarButton({
  className,
  type = "button",
  variant = "ghost",
  size = "sm",
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button
      type={type}
      variant={variant}
      size={size}
      data-size={size === "icon" ? "toolbar-icon" : "toolbar"}
      className={cn(styles.control, className)}
      {...props}
    />
  );
}

export function ComposerChoiceMenu({
  trigger,
  label,
  hideLabel = false,
  value,
  disabled,
  className,
  align,
  alignOffset,
  children,
  footer,
  onChange,
  onOpen,
}: {
  trigger: ReactElement;
  label: string;
  hideLabel?: boolean;
  value: string;
  disabled?: boolean;
  className?: string;
  alignOffset?: number;
  align?: ComponentProps<typeof DropdownMenuContent>["align"];
  children: ReactNode;
  footer?: ReactNode;
  onChange: (value: string) => void;
  onOpen?: () => void;
}) {
  const menu = useHoverDropdown(!disabled);
  const opened = useEffectEvent(() => onOpen?.());
  useEffect(() => {
    if (menu.open) opened();
  }, [menu.open]);
  return (
    <DropdownMenu
      modal={false}
      open={menu.open}
      onOpenChange={menu.onOpenChange}
    >
      <DropdownMenuTrigger asChild disabled={disabled} {...menu.triggerProps}>
        {trigger}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        {...menu.contentProps}
        onInteractOutside={menu.keepTriggerInteractive}
        align={align}
        alignOffset={alignOffset}
        side="bottom"
        sideOffset={8}
        collisionPadding={16}
        className={cn(
          styles.choice,
          "w-52 rounded-2xl border border-border/70 p-1.5 shadow-lg ring-0",
          className,
        )}
      >
        {!hideLabel && (
          <DropdownMenuLabel className="px-2.5 py-1.5 text-xs font-normal text-muted-foreground">
            {label}
          </DropdownMenuLabel>
        )}
        <DropdownMenuRadioGroup
          className="flex flex-col gap-0.5"
          value={value}
          onValueChange={onChange}
        >
          {children}
        </DropdownMenuRadioGroup>
        {footer ? (
          <>
            <DropdownMenuSeparator className="my-1.5" />
            {footer}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ComposerPopoverContent({
  className,
  width = "parameters",
  ...props
}: ComponentProps<typeof PopoverContent> & {
  width?: "parameters" | "compact" | "quantity";
}) {
  return (
    <PopoverContent
      side="top"
      align="start"
      sideOffset={8}
      collisionPadding={16}
      data-composer-popover={width}
      data-canvas-no-zoom=""
      data-canvas-shortcuts-ignore=""
      className={cn(styles.popover, "ring-0", className)}
      {...props}
    />
  );
}

export function ComposerHoverPopover({
  trigger,
  disabled,
  hover = true,
  children,
  ...content
}: ComponentProps<typeof ComposerPopoverContent> & {
  trigger: ReactElement;
  disabled?: boolean;
  hover?: boolean;
}) {
  const interaction = useHoverDropdown(hover && !disabled);
  return (
    <Popover open={interaction.open} onOpenChange={interaction.onOpenChange}>
      <PopoverTrigger
        asChild
        disabled={disabled}
        {...interaction.popoverTriggerProps}
      >
        {trigger}
      </PopoverTrigger>
      <ComposerPopoverContent
        {...interaction.contentProps}
        onPointerDownCapture={interaction.activateOnInteraction}
        onFocusCapture={interaction.activateOnInteraction}
        {...content}
      >
        {children}
      </ComposerPopoverContent>
    </Popover>
  );
}

export function ComposerToolbarPopover({
  label,
  triggerId,
  value,
  icon,
  children,
  disabled,
  width,
  chevron = true,
}: {
  label: string;
  triggerId?: string;
  value: ReactNode;
  icon?: ReactNode;
  children: ReactNode;
  disabled?: boolean;
  width?: ComponentProps<typeof ComposerPopoverContent>["width"];
  chevron?: boolean;
}) {
  return (
    <ComposerHoverPopover
      trigger={
        <ComposerToolbarButton
          id={triggerId}
          aria-label={label}
          disabled={disabled}
        >
          {icon}
          <Typeset
            as="span"
            className="inline-flex min-w-0 items-center truncate"
          >
            {value}
          </Typeset>
          {chevron && <ChevronDown data-icon="inline-end" />}
        </ComposerToolbarButton>
      }
      disabled={disabled}
      side="bottom"
      width={width}
      aria-label={label}
    >
      <PopoverTitle className="sr-only">{label}</PopoverTitle>
      {children}
    </ComposerHoverPopover>
  );
}
