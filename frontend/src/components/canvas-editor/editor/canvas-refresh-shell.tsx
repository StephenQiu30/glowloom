import { cn } from "cn";
import { Spinner } from "@/components/ui/spinner";
import { CANVAS_DOT_SPACING } from "../lib/canvas-viewport.ts";

export function CanvasPending({
  message,
  className,
}: {
  message: string;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={cn("grid min-h-0 place-items-center", className)}
    >
      <span className="canvas-pending-indicator inline-flex items-center gap-2 text-xs text-muted-foreground">
        <Spinner
          role="presentation"
          aria-hidden="true"
          className="motion-reduce:animate-none"
        />
        {message}
      </span>
    </div>
  );
}

export function CanvasRefreshShell({
  message = "正在打开画布…",
  className,
}: {
  message?: string;
  className?: string;
}) {
  return (
    <section
      className={cn(
        "canvas-workspace canvas-refresh-shell h-full min-h-0 w-full",
        className,
      )}
      data-loading-layout="canvas"
      style={{
        backgroundSize: `${CANVAS_DOT_SPACING}px ${CANVAS_DOT_SPACING}px`,
      }}
    >
      <CanvasPending message={message} className="size-full" />
    </section>
  );
}
