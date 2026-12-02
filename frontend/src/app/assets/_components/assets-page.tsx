"use client";

import { ReferenceLibrary } from "@/components/media/reference-library";
import type { LibraryFilter } from "@/components/media/library-toolbar";
import { writeReferenceLocation } from "./asset-location";

function syncReferenceFilter(filter: LibraryFilter) {
  const url = new URL(window.location.href);
  url.search = writeReferenceLocation(filter, url.searchParams);
  if (url.href !== window.location.href)
    window.history.replaceState(null, "", url);
}

export function ReferenceAssetsPage({
  onBack,
  initialFilter,
}: {
  onBack?: () => void;
  initialFilter?: LibraryFilter;
}) {
  return (
    <ReferenceLibrary
      onBack={onBack}
      initialFilter={initialFilter}
      syncFilter={syncReferenceFilter}
    />
  );
}
