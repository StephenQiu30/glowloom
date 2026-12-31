import type { ReactNode } from "react";
import { Typeset } from "@/components/ui/typeset";
import { Skeleton } from "@/components/ui/skeleton";

/** Structured shadcn Skeleton placeholder matching the hero composer footprint and rows. */
export function CreationComposerSkeleton({
  label,
  headerActions,
}: {
  label?: string;
  headerActions?: ReactNode;
}) {
  return (
    <div
      data-slot="composer-bar"
      className="flex min-h-(--home-composer-height) w-full flex-col justify-between gap-2 rounded-[24px] border border-(--creation-border) bg-card p-3"
    >
      {label && (
        <Typeset
          as="span"
          role="status"
          aria-label={label}
          aria-busy="true"
          className="sr-only"
        >
          {label}
        </Typeset>
      )}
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
        className="@container flex flex-nowrap items-center gap-2"
      >
        {headerActions ?? (
          <Skeleton
            aria-hidden
            className="h-(--toolbar-control-size) w-20 rounded-lg"
          />
        )}
        <Skeleton
          aria-hidden
          className="h-(--toolbar-control-size) w-28 min-w-0 rounded-lg"
        />
        <Skeleton
          aria-hidden
          className="hidden h-(--toolbar-control-size) w-24 rounded-lg @sm:block"
        />
        <Skeleton
          aria-hidden
          className="ml-auto size-(--toolbar-control-size) shrink-0 rounded-full"
        />
      </div>
    </div>
  );
}
