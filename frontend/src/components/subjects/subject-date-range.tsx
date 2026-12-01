"use client";

import type { ComponentProps } from "react";
import { CollectionDateRange } from "@/components/layout/collection-date-range";

export function SubjectDateRange(
  props: Omit<ComponentProps<typeof CollectionDateRange>, "panelLabel">,
) {
  return <CollectionDateRange panelLabel="主体时间范围" {...props} />;
}
