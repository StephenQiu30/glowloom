import { Skeleton } from "@/components/ui/skeleton";

/** Structured shadcn Skeleton placeholder matching the hero composer footprint and rows. */
export function CreationComposerSkeleton({ label }: { label?: string }) {
  return (
    <div
      data-slot="composer-bar"
      role={label ? "status" : undefined}
      aria-busy={label ? "true" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className="flex min-h-(--home-composer-height) w-full flex-col justify-between gap-2 rounded-[24px] border border-(--creation-border) bg-card p-3"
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
      </div>
      <div
        data-slot="composer-toolbar"
        aria-hidden="true"
        className="flex flex-nowrap items-center gap-2 overflow-hidden"
      >
        <Skeleton className="h-(--toolbar-control-size) w-20 shrink-0 rounded-lg" />
        <Skeleton className="h-(--toolbar-control-size) w-28 shrink-0 rounded-lg" />
        <Skeleton className="h-(--toolbar-control-size) w-24 shrink-0 rounded-lg" />
        <Skeleton className="hidden h-(--toolbar-control-size) w-16 shrink-0 rounded-lg sm:block" />
        <Skeleton className="ml-auto size-(--toolbar-control-size) shrink-0 rounded-full" />
      </div>
    </div>
  );
}
