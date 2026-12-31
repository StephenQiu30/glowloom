import { Typeset } from "@/components/ui/typeset";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { count, duration } from "./presentation";
export const bars = (
  rows: [string, number | undefined, string][],
  max: number,
  ms: boolean | ((n?: number) => string) = false,
) => (
  <dl className="mt-4 space-y-3">
    {rows.map(([title, value, color]) => (
      <div
        key={title}
        className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-3 text-xs"
      >
        <dt className="text-muted-foreground">{title}</dt>
        <dd className="col-span-2 grid grid-cols-subgrid items-center">
          <div
            aria-hidden
            className="h-1.5 overflow-hidden rounded-full bg-muted"
          >
            <div
              className={"h-full rounded-full " + color}
              style={{
                width:
                  (max
                    ? Math.max(0, Math.min(100, ((value ?? 0) * 100) / max))
                    : 0) + "%",
              }}
            />
          </div>
          <span className="text-right">
            {typeof ms === "function"
              ? ms(value)
              : ms
                ? duration(value)
                : count(value)}
          </span>
        </dd>
      </div>
    ))}
  </dl>
);

export function Overview({
  label,
  panels,
}: {
  label: string;
  panels: ReadonlyArray<readonly [LucideIcon, string, ReactNode, ReactNode]>;
}) {
  return (
    <section
      aria-label={label}
      className="grid divide-y rounded-xl border bg-card tabular-nums @3xl:grid-cols-3 @3xl:divide-x @3xl:divide-y-0"
    >
      {panels.map(([Icon, title, value, details]) => (
        <div key={title} className="min-w-0 p-4 @3xl:p-5">
          <Typeset as="h2" variant="muted" className="flex items-center gap-2">
            <Icon className="size-4" />
            {title}
          </Typeset>
          <Typeset className="mt-2 text-xl font-semibold tracking-tight wrap-anywhere @3xl:text-2xl">
            {value}
          </Typeset>
          {details}
        </div>
      ))}
    </section>
  );
}
