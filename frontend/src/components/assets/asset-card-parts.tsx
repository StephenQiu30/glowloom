import type { ComponentProps } from "react";
import { cva } from "class-variance-authority";
import { cn } from "cn";
import { Scan } from "lucide-react";
import { Button } from "@/components/ui/button";

export function AssetCardButton({
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <Button
      variant="ghost"
      data-size="asset-card"
      className={cn(
        "h-auto w-full min-w-0 flex-col items-stretch justify-start gap-0 p-0 text-left whitespace-normal",
        className,
      )}
      {...props}
    />
  );
}

const coverVariants = cva(
  "relative flex w-full shrink-0 items-center justify-center overflow-hidden text-workspace-muted-foreground transition-colors",
  {
    variants: {
      shape: {
        video: "aspect-video rounded-2xl",
        square: "aspect-square rounded-xl",
      },
      variant: {
        default: "bg-card ring-1 ring-border/70",
        create: "border border-dashed border-border/70 bg-card/90",
      },
    },
    defaultVariants: { variant: "default", shape: "video" },
  },
);

export function AssetCardCover({
  children,
  variant = "default",
  shape,
}: {
  children?: React.ReactNode;
  variant?: "default" | "create";
  shape?: "square" | "video";
}) {
  return (
    <span data-asset-cover className={coverVariants({ variant, shape })}>
      {children ?? <Scan aria-hidden="true" />}
    </span>
  );
}

export function AssetCardTitle({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="resource-card-title mt-2 line-clamp-2 w-full min-w-0 [overflow-wrap:anywhere] whitespace-normal text-workspace-foreground"
      title={typeof children === "string" ? children : undefined}
    >
      {children}
    </span>
  );
}

export function AssetCardActions({ children }: { children: React.ReactNode }) {
  return (
    <div className="absolute top-2 right-2 flex gap-1 rounded-lg bg-popover/90 p-1 text-popover-foreground opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100 motion-reduce:transition-none max-md:opacity-100 pointer-coarse:opacity-100">
      {children}
    </div>
  );
}

export function AssetCardMeta({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      {...props}
      className={cn(
        "resource-card-caption mt-1 line-clamp-2 w-full min-w-0 [overflow-wrap:anywhere] whitespace-normal text-workspace-subtle-foreground",
        className,
      )}
    />
  );
}
