import { cn } from "cn";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ComposerBar,
  ComposerToolbar,
} from "@/components/ui/assistant-ui/elements/composer";

/** Structured placeholder matching the hero composer footprint and internal rows. */
export function CreationComposerSkeleton({
  className,
  label,
}: {
  className?: string;
  label?: string;
}) {
  return (
    <ComposerBar
      role={label ? "status" : undefined}
      aria-busy={label ? "true" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(
        "min-h-(--home-composer-height) justify-between",
        className,
      )}
    >
      <div
        aria-hidden="true"
        className="flex min-h-[4.75rem] items-start gap-3"
      >
        <div className="relative h-[4.75rem] w-16 shrink-0 pt-1.5 pl-2">
          <Skeleton className="h-16 w-12 -rotate-[8deg] rounded-xl" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2.5 pt-2">
          <Skeleton className="h-4 w-3/5 max-w-md rounded-md" />
          <Skeleton className="h-4 w-2/5 max-w-xs rounded-md" />
        </div>
        <Skeleton className="hidden size-7 shrink-0 rounded-md opacity-60 md:block" />
      </div>
      <ComposerToolbar
        aria-hidden="true"
        className="flex-nowrap overflow-hidden"
      >
        <Skeleton className="h-(--toolbar-control-size) w-24 rounded-lg" />
        <Skeleton className="h-(--toolbar-control-size) w-28 rounded-lg" />
        <Skeleton className="h-(--toolbar-control-size) w-16 rounded-lg" />
        <Skeleton className="size-(--toolbar-control-size) rounded-lg" />
        <Skeleton className="ml-auto size-(--toolbar-control-size) shrink-0 rounded-full" />
      </ComposerToolbar>
    </ComposerBar>
  );
}
