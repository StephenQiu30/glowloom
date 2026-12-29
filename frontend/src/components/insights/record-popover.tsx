"use client";

import { Fragment, type ReactNode } from "react";
import { Eye } from "lucide-react";
import { IconAction } from "@/components/ui/icon-action";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import { RecordFields } from "./shared";

/** Keep the full, labelled row available when secondary columns cannot fit. */
export function RecordPopover({
  label,
  fields,
}: {
  label: string;
  fields: readonly (readonly [string, ReactNode])[];
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconAction label={label} icon={Eye} />
      </PopoverTrigger>
      <PopoverContent
        aria-label={label}
        align="end"
        collisionPadding={12}
        className="max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) overflow-y-auto"
      >
        <RecordFields>
          {fields.map(([name, value]) => (
            <Fragment key={name}>
              <dt>{name}</dt>
              <dd className="[&_a]:inline-flex [&_a]:min-h-11 [&_a]:min-w-11 [&_a]:items-center">
                {value ?? "—"}
              </dd>
            </Fragment>
          ))}
        </RecordFields>
      </PopoverContent>
    </Popover>
  );
}
