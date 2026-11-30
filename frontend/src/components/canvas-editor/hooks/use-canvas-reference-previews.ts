"use client";
import { useContext } from "react";
import { useErrorNotification } from "@/components/canvas/runtime/components/feedback/error-notification";
import { useCanvasPrivateQuery } from "@/components/canvas/hooks/use-canvas-private-query";
import { sessionCancellation } from "@/lib/request";
import { CanvasMediaContext } from "../lib/canvas-media-context.ts";
import { readCanvasFilePreviewGrant } from "@/components/canvas/lib/canvas-file-preview";
import type { CanvasResourceReference } from "../lib/canvas-resource-references.ts";
import { CANVAS_FILE_PREVIEW_CONCURRENCY } from "../constants/canvas-file-previews.ts";

function previewKey(
  file: CanvasContract.CanvasFileReferenceDTO,
  nodeId: string,
  projectId?: string,
) {
  // The project preview API authorizes an asset within the project.
  return JSON.stringify(
    projectId
      ? [file.fileId, file.version]
      : [
          file.fileId,
          file.version,
          nodeId,
          file.referenceKey,
          file.publicAssetId,
          file.publicRevision,
        ],
  );
}

/** Grants belong to this mounted consumer, never to persisted nodes or another account. */
export function useCanvasReferencePreviews(
  references: CanvasResourceReference[],
) {
  const context = useContext(CanvasMediaContext);
  const bindings = references.flatMap(({ file, nodeId }) =>
    file ? [{ ...file, nodeId }] : [],
  );
  const files = [
    ...new Map(
      bindings.map(
        (file) =>
          [previewKey(file, file.nodeId, context?.projectId), file] as const,
      ),
    ),
  ];
  const key = files.length
    ? [
        "canvas-reference-previews",
        context?.projectId,
        context?.canvasId,
        context?.bindingRevision,
        context?.snapshotId,
        bindings.map((file) => previewKey(file, file.nodeId)),
      ]
    : null;
  const query = useCanvasPrivateQuery(
    key,
    async ({ signal, isCurrent }) => {
      const urls: Record<string, string> = {};
      let error: unknown;
      // Grants are small control requests; do not fan out the entire graph at once.
      for (
        let start = 0;
        start < files.length;
        start += CANVAS_FILE_PREVIEW_CONCURRENCY
      ) {
        if (!isCurrent()) throw sessionCancellation();
        await Promise.all(
          files
            .slice(start, start + CANVAS_FILE_PREVIEW_CONCURRENCY)
            .map(async ([id, file]) => {
              try {
                urls[id] = (
                  await readCanvasFilePreviewGrant(
                    file,
                    context
                      ? {
                          projectId: context.projectId,
                          canvasId: context.canvasId,
                          bindingRevision: context.bindingRevision,
                          snapshotId: context.snapshotId,
                          nodeId: file.nodeId,
                          referenceKey: file.referenceKey,
                        }
                      : undefined,
                    signal,
                  )
                ).url;
              } catch (cause) {
                error ??= cause;
              }
            }),
        );
      }
      return { urls, error };
    },
    { scopeID: context?.scopeId, revalidateOnFocus: false },
  );
  const { mutate } = query;
  useErrorNotification(query.error ?? query.data?.error, "参考素材预览失败");
  return {
    references: references.map((ref) => ({
      ...ref,
      previewUrl: ref.file
        ? query.data?.urls[previewKey(ref.file, ref.nodeId, context?.projectId)]
        : ref.previewUrl,
    })),
    refresh: () => {
      void mutate();
    },
  };
}
