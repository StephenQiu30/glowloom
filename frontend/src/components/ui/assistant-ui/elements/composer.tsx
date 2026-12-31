"use client";

import { Typeset } from "@/components/ui/typeset";
import { type ComponentProps } from "react";
import {
  ArrowUpIcon,
  CheckIcon,
  FileArchiveIcon,
  FileImageIcon,
  FileTextIcon,
  SquareIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  field,
  iconSwap,
  iconSwapIn,
  iconSwapOut,
  inkButton,
  paper,
} from "./surfaces";
import { pct } from "../utils/range";

export interface ComposerAttachment {
  name: string;
  meta: string;
  state: "pending" | "uploading" | "done" | "error";
  progress?: number;
  kind?: "image" | "text" | "archive";
}

const ATTACHMENT_ICONS: Record<
  NonNullable<ComposerAttachment["kind"]>,
  LucideIcon
> = {
  image: FileImageIcon,
  text: FileTextIcon,
  archive: FileArchiveIcon,
};

export function ComposerBar({
  dragActive = false,
  className,
  ...props
}: ComponentProps<"div"> & { dragActive?: boolean }) {
  return (
    <div
      data-slot="composer-bar"
      data-drag-active={dragActive || undefined}
      className={cn(
        paper,
        "flex w-full flex-col gap-2 rounded-[24px] p-2.5 transition-colors",
        dragActive && "bg-primary/[0.04]",
        className,
      )}
      {...props}
    />
  );
}

export function ComposerAttachments({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-attachments"
      className={cn("flex flex-wrap gap-2", className)}
      {...props}
    />
  );
}

export function ComposerAttachmentChip({
  attachment,
  onRemove,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children"> & {
  attachment: ComposerAttachment;
  onRemove?: (name: string) => void;
}) {
  const Icon = ATTACHMENT_ICONS[attachment.kind ?? "text"];
  return (
    <div
      data-slot="composer-attachment"
      data-state={attachment.state}
      className={cn(
        field,
        "relative flex items-center gap-2.5 overflow-hidden rounded-[14px] py-1.5 ps-1.5 pe-2.5",
        className,
      )}
      {...props}
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-background text-muted-foreground dark:bg-foreground/10">
        <Icon className="size-4" />
      </span>
      <span className="flex flex-col">
        <Typeset as="span" className="max-w-36 truncate text-xs font-medium">
          {attachment.name}
        </Typeset>
        <span
          className={cn(
            "text-[11px]",
            attachment.state === "error"
              ? "text-destructive/80"
              : "text-muted-foreground",
          )}
        >
          {attachment.meta}
        </span>
      </span>
      <span className="ms-1 flex w-5 items-center justify-end">
        {attachment.state === "uploading" ? (
          <Spinner
            role="presentation"
            aria-hidden="true"
            className="size-3.5 text-muted-foreground"
          />
        ) : attachment.state === "done" && onRemove ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`移除${attachment.name}`}
            onClick={() => onRemove(attachment.name)}
            className="size-5 rounded-full [&_svg]:size-3"
          >
            <XIcon />
          </Button>
        ) : attachment.state === "done" ? (
          <CheckIcon className="size-3.5 text-primary" />
        ) : null}
      </span>
      {attachment.state === "uploading" &&
        attachment.progress !== undefined && (
          <span
            aria-hidden
            className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-primary/70 transition-transform duration-(--ui-motion-duration-layout) ease-out"
            style={{
              transform: `scaleX(${pct(attachment.progress, 100) / 100})`,
            }}
          />
        )}
    </div>
  );
}

export function ComposerToolbar({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-toolbar"
      className={cn("flex items-center justify-between", className)}
      {...props}
    />
  );
}

export function ComposerActions({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-actions"
      className={cn("flex items-center gap-1.5", className)}
      {...props}
    />
  );
}

export function ComposerSend({
  streaming,
  idle,
  className,
  ...props
}: Omit<ComponentProps<"button">, "children"> & {
  streaming: boolean;
  idle: boolean;
}) {
  const busy = props["aria-busy"] === true || props["aria-busy"] === "true";
  return (
    <button
      type="button"
      aria-label={streaming ? "停止生成" : "发送消息"}
      data-slot="composer-send"
      className={cn(
        "grid size-8 place-items-center rounded-full",
        streaming || !idle
          ? inkButton
          : "bg-foreground/[0.06] text-muted-foreground inset-ring inset-ring-border transition-colors dark:bg-foreground/[0.09] forced-colors:border forced-colors:border-[GrayText] forced-colors:text-[GrayText]",
        className,
      )}
      {...props}
    >
      {busy ? (
        <Spinner aria-hidden="true" className="motion-reduce:animate-none" />
      ) : (
        <>
          <ArrowUpIcon
            className={cn(
              iconSwap,
              "size-4",
              streaming ? iconSwapOut : iconSwapIn,
            )}
          />
          <SquareIcon
            className={cn(
              iconSwap,
              "size-3 fill-current",
              streaming ? iconSwapIn : iconSwapOut,
            )}
          />
        </>
      )}
    </button>
  );
}
