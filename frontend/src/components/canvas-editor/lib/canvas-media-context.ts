"use client";
import { createContext, useContext } from "react";
import type { CanvasFilePreviewContext } from "@/components/canvas/lib/canvas-file-preview";

export const CanvasMediaContext = createContext<
  | (CanvasFilePreviewContext & { scopeId: string; previewOnly?: boolean })
  | undefined
>(undefined);

// A full editor seat or a disconnected session can temporarily freeze a canvas
// without changing the member's permission to read original files.
export function useCanvasPreviewOnly() {
  return useContext(CanvasMediaContext)?.previewOnly === true;
}
