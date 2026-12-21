"use client";

import { useSpace } from "@/components/spaces/space-context";

// The selected team remains the target. Only explicit personal source reads
// carry the authenticated actor's separate personal scope.
export function usePersonalReferenceScope() {
  const { selected, spaces } = useSpace();
  return selected?.kind === "team" && selected.writable
    ? spaces.find((s) => s.kind === "personal")?.id
    : undefined;
}
